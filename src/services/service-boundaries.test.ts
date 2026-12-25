// @vitest-environment node

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { AgentState, Material, Project } from '../domain/project/types';
import { emptyState } from '../server/stateStore';
import { createAgentState } from './projectServiceHelpers';
import { ProjectMaterialService } from './project-material-service';
import { ProjectRuntimeService } from './project-runtime-service';
import { ProjectResourceTransferService, type ProjectResourceTransferServiceState } from './project-resource-transfer-service';
import { ProjectTaskService, type ProjectTaskServicePorts } from './project-task-service';

const serviceFiles = readdirSync(resolve('src/services')).filter(name => /^(?:project-|provider-).*\.ts$/.test(name) && !name.endsWith('.test.ts'));
const sourceOf = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

function runtimeImports(source: ts.SourceFile) {
  return source.statements.filter((statement): statement is ts.ImportDeclaration | ts.ExportDeclaration => {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) return false;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      return !clause?.isTypeOnly && !(clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.name && clause.namedBindings.elements.every(item => item.isTypeOnly));
    }
    return !statement.isTypeOnly && !(statement.exportClause && ts.isNamedExports(statement.exportClause) && statement.exportClause.elements.every(item => item.isTypeOnly));
  });
}

describe('service dependency boundaries', () => {
  it('keeps extracted capabilities independent of the compatibility facades', () => {
    for (const name of serviceFiles) {
      const source = sourceOf(resolve('src/services', name));
      for (const statement of source.statements) {
        if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue;
        expect((statement.moduleSpecifier as ts.StringLiteral).text, name).not.toMatch(/(?:projectService|providerRuntime)(?:\.js)?$/);
      }
    }
  });

  it('keeps the Provider facade declarative and business methods as project delegates', () => {
    const provider = sourceOf(resolve('src/services/providerRuntime.ts'));
    expect(provider.statements.every(ts.isExportDeclaration)).toBe(true);
    const project = sourceOf(resolve('src/services/projectService.ts'));
    const facade = project.statements.find(ts.isClassDeclaration)!;
    const lifecycleMethods = new Set(['isCurrentRuntime', 'persist', 'persistGlobals', 'storageHealth', 'prototypeGenerationJobs', 'savePrototypeGenerationJobs', 'list', 'get', 'backupContext', 'backupProject', 'importProjectBackup', 'renameProject', 'removeProject', 'registerProjectRemovalCleanup', 'getDeliverables', 'agentProcessRoot', 'acquirePrototypeOperation', 'releasePrototypeOperation']);
    for (const member of facade.members) {
      if (!ts.isMethodDeclaration(member) || lifecycleMethods.has(member.name.getText(project))) continue;
      const statements = member.body!.statements;
      expect(statements.length, member.name.getText(project)).toBe(1);
      expect(ts.isReturnStatement(statements[0]), member.name.getText(project)).toBe(true);
      expect(statements[0].getText(project)).toMatch(/^return this\.project\w+Service\./);
    }
  });

  it('has no runtime import cycle, including paths through existing utilities', () => {
    const config = ts.readConfigFile(resolve('tsconfig.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
    const graph = new Map<string, string[]>();
    for (const file of parsed.fileNames.filter(name => !name.includes('.test.'))) {
      graph.set(resolve(file), runtimeImports(sourceOf(file)).flatMap(statement => {
        const target = ts.resolveModuleName((statement.moduleSpecifier as ts.StringLiteral).text, file, parsed.options, ts.sys).resolvedModule;
        return target && !target.isExternalLibraryImport ? [resolve(target.resolvedFileName)] : [];
      }));
    }
    const done = new Set<string>();
    const active = new Set<string>();
    function visit(file: string, path: string[]) {
      if (active.has(file)) throw new Error(`Runtime cycle: ${[...path, file].join(' -> ')}`);
      if (done.has(file)) return;
      active.add(file);
      for (const next of graph.get(file) || []) visit(next, [...path, file]);
      active.delete(file);
      done.add(file);
    }
    for (const file of graph.keys()) visit(file, []);
  });
});

function project(id: string, materials: Material[] = []): Project {
  return {
    id, name: id, type: '工具', summary: '边界验证', scope: [], missing: [], materials,
    createdAt: '2026-01-01T00:00:00.000Z',
    analysis: { projectKind: 'web-app', projectType: '工具', summary: '边界验证', coreLoop: [], users: [], scope: [], missing: [], questions: [], confidence: 1, source: { providerId: 'test', providerName: 'Test', createdAt: '2026-01-01T00:00:00.000Z' } }
  };
}

describe('independent project business services', () => {
  it('commits an updated shared material with exactly its linked projects and preserves their history', () => {
    const original: Material = { id: 'shared', type: 'document', label: '规范', name: 'rules.md', content: 'v1', version: 1 };
    const projects = [project('a', [{ ...original, id: 'a-link', workspaceMaterialId: 'shared' }]), project('b', [{ ...original, id: 'b-link', workspaceMaterialId: 'shared' }]), project('unrelated')];
    const state = { workspaceMaterials: [original], workspaceMaterialHistory: {}, projects, agents: {}, materialHistory: {} };
    const persistGlobals = vi.fn();
    const service = new ProjectMaterialService(state, { get: id => projects.find(item => item.id === id), persist: vi.fn(), persistGlobals, agentStatus: () => undefined });
    const updated = service.addWorkspaceMaterial({ type: 'document', label: '规范', name: 'rules.md', content: 'v2' });
    expect(persistGlobals).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
    expect(updated.version).toBe(2);
    for (const item of projects.slice(0, 2)) {
      expect(item.materials[0].content).toBe('v2');
      expect(item.materials[0].id).toBe(`${item.id}-link`);
      expect(service.projectMaterialVersions(item.id, `${item.id}-link`)!.map(version => version.content)).toEqual(['v2', 'v1']);
    }
    expect(projects[2].updatedAt).toBeUndefined();
    expect(original.content).toBe('v1');
  });

  it('preserves secrets behind masked settings and isolates project runtime defaults from global commands', () => {
    const settings = { ...emptyState().settings, modelApiKey: 'model-secret', testCommand: 'platform-test', buildCommand: 'platform-build' };
    settings.agentProfiles[0] = { ...settings.agentProfiles[0], apiKey: 'agent-secret' };
    const current = project('a');
    const state = { settings, agents: {} };
    const persistGlobals = vi.fn();
    const service = new ProjectRuntimeService(state, { get: () => current, persist: vi.fn(), persistGlobals });
    const masked = service.settings();
    expect(JSON.stringify(masked)).not.toContain('model-secret');
    expect(JSON.stringify(masked)).not.toContain('agent-secret');
    service.updateSettings({ modelApiKey: masked.modelApiKey, agentProfiles: masked.agentProfiles });
    expect(service.rawSettings().modelApiKey).toBe('model-secret');
    expect(service.rawSettings().agentProfiles[0].apiKey).toBe('agent-secret');
    expect(persistGlobals).toHaveBeenCalledOnce();
    expect(service.projectRuntime('a')).toMatchObject({ testCommand: '', buildCommand: '' });
  });

  it('imports only reusable resources and leaves live state untouched if its commit fails', () => {
    const state = { workspaceMaterials: [], workspaceMaterialHistory: {}, designSystems: [], projectTemplates: [], prototypeStarters: [], companyTemplates: [] };
    const before = structuredClone(state);
    const commitResources = vi.fn((_next: ProjectResourceTransferServiceState) => { throw new Error('disk full'); });
    const service = new ProjectResourceTransferService(state, { commitResources });
    const bundle = { format: 'specpilot-workspace-resources', version: 1, exportedAt: '2026-01-01', ...state, workspaceMaterials: [{ id: 'imported', type: 'document', label: '规则', content: 'rules' }], files: {} };
    expect(() => service.importWorkspaceResources(bundle)).toThrow('disk full');
    expect(state).toEqual(before);
    const candidate = commitResources.mock.calls[0][0];
    expect(Object.keys(candidate).sort()).toEqual(Object.keys(state).sort());
    expect(candidate.workspaceMaterials[0].id).not.toBe('imported');
  });

  function taskService(options: { owner?: boolean; exists?: boolean } = {}) {
    const current = project('a');
    const state = { agents: {} as Record<string, AgentState>, settings: emptyState().settings, deliverables: {}, agentCheckpoints: {} };
    const ports: ProjectTaskServicePorts = {
      get: () => options.exists === false ? undefined : current, persist: vi.fn(), getDeliverables: () => undefined,
      isCurrentRuntime: () => options.owner !== false, projectRuntime: () => undefined, review: () => undefined,
      assertTaskAcceptancePlan: vi.fn(), writeProgress: vi.fn()
    };
    return { state, ports, service: new ProjectTaskService(state, ports) };
  }

  it.each([{ owner: false, code: 'AGENT_OWNER_CHANGED' }, { exists: false, code: 'PROJECT_NOT_FOUND' }])('rejects stale or removed-project progress before mutation ($code)', options => {
    const { state, ports, service } = taskService(options);
    expect(() => service.updateAgentProgress('a', createAgentState('a'))).toThrow(expect.objectContaining({ code: options.code }));
    expect(state.agents).toEqual({});
    expect(ports.writeProgress).not.toHaveBeenCalled();
    expect(ports.persist).not.toHaveBeenCalled();
  });

  it('writes heartbeat observations through its dedicated port without a business-state commit', () => {
    const { state, ports, service } = taskService();
    const progress = createAgentState('a');
    progress.logs.push('heartbeat');
    expect(service.updateAgentProgress('a', progress)).toBe(progress);
    expect(state.agents.a).toBe(progress);
    expect(ports.writeProgress).toHaveBeenCalledExactlyOnceWith('a', progress);
    expect(ports.persist).not.toHaveBeenCalled();
  });
});
