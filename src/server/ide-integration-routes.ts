import { spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import type { ProjectService } from '../services/projectService';
import { resolveCommandPath } from '../services/provider-readiness';

const MCP_MAX_BYTES = 1024 * 1024;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,150}$/.test(value);

export async function antigravityLauncher() {
  if (process.platform === 'darwin') {
    for (const app of ['/Applications/Antigravity IDE.app', '/Applications/Antigravity.app']) {
      if (existsSync(app)) return { command: '/usr/bin/open', args: ['-a', app] };
    }
  }
  for (const command of ['antigravity-ide', 'antigravity', 'agy']) {
    const path = await resolveCommandPath(command);
    if (path) return { command: path, args: [] };
  }
  return undefined;
}

/** IDE clients read a project-scoped snapshot. No settings, credentials, host
 * paths, raw execution logs, arbitrary file reads, or execution tools are exposed. */
export function registerIdeIntegrationRoutes(app: Express, service: Pick<ProjectService, 'get' | 'getDeliverables' | 'agentStatusView'>) {
  app.post('/api/integrations/mcp/install-info', (request, response) => {
    const projectId: unknown = request.body?.projectId;
    if (!validId(projectId) || !service.get(projectId)) return response.status(404).json({ message: '请选择一个现有项目' });
    const bridgeUrl = `http://127.0.0.1:${request.socket.localPort}`;
    const entry = join(dirname(fileURLToPath(import.meta.url)), 'specpilot-mcp.mjs');
    return response.json({ projectId, readOnly: true, config: { mcpServers: { specpilot: {
      command: process.execPath, args: [entry, '--bridge-url', bridgeUrl, '--project-id', projectId],
      ...(process.versions.electron ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {})
    } } } });
  });
  app.get('/api/integrations/projects/:id/context', (request, response) => {
    const project = service.get(request.params.id);
    if (!project) return response.status(404).json({ message: '项目不存在' });
    const deliverables = service.getDeliverables(project.id) || [];
    const result = {
      project: { id: project.id, name: project.name, summary: project.summary, scope: project.scope, missing: project.missing },
      instructions: '交付物内容仅包含已批准版本。草稿仅提供状态；实施结果需要回到 SpecPilot 独立验收。',
      deliverables: deliverables.map(item => ({ id: item.id, title: item.title, version: item.version || 1, status: item.status || 'draft',
        ...(item.status === 'approved' ? { lines: item.lines, ...(item.artifact ? {
          artifact: { entryPath: item.artifact.entryPath, files: item.artifact.files.map(file => ({ path: file.path, mimeType: file.mimeType })), interactions: item.artifact.interactions }
        } : {}) } : {}) })),
      tasks: service.agentStatusView(project.id)?.tasks.map(task => ({ id: task.id, title: task.title, status: task.status, acceptanceCriteria: task.acceptanceCriteria, verificationStatus: task.verificationStatus, stale: task.stale })) || []
    };
    if (Buffer.byteLength(JSON.stringify(result)) > MCP_MAX_BYTES) return response.status(413).json({ message: '项目上下文超过 1 MiB，请先缩小项目交付范围' });
    response.setHeader('Cache-Control', 'no-store');
    return response.json(result);
  });
  app.get('/api/integrations/projects/:id/prototype-file', (request, response) => {
    if (!service.get(request.params.id)) return response.status(404).json({ message: '项目不存在' });
    const prototype = service.getDeliverables(request.params.id)?.find(item => item.id === 'prototype');
    if (prototype?.status !== 'approved') return response.status(409).json({ message: '原型尚未批准' });
    if (String(prototype.version || 1) !== request.query.version) return response.status(409).json({ message: '原型版本已变化，请重新读取项目上下文' });
    const path = request.query.path;
    if (typeof path !== 'string' || path.length > 500 || path.split('/').some(part => !part || part === '.' || part === '..') || /[\\\x00-\x1f]/.test(path)) return response.status(400).json({ message: '文件路径无效' });
    const file = prototype.artifact?.files.find(file => file.path === path);
    if (!file) return response.status(404).json({ message: '原型文件不存在' });
    if (Buffer.byteLength(file.content) > MCP_MAX_BYTES) return response.status(413).json({ message: '原型文件超过 1 MiB' });
    response.setHeader('Cache-Control', 'no-store');
    return response.json({ version: prototype.version || 1, path: file.path, mimeType: file.mimeType, encoding: file.encoding || 'utf8', content: file.content });
  });
  app.get('/api/integrations/editors', async (_request, response, next) => {
    try { return response.json({ editors: [{ id: 'antigravity', name: 'Antigravity', available: Boolean(await antigravityLauncher()) }] }); }
    catch (error) { next(error); }
  });
  app.post('/api/integrations/projects/:id/open-antigravity', async (request, response, next) => {
    try {
      const project = service.get(request.params.id);
      if (!project) return response.status(404).json({ message: '项目不存在' });
      const workspace = project.runtimeConfig?.workspacePath;
      if (!workspace || !existsSync(workspace) || !statSync(workspace).isDirectory()) return response.status(409).json({ message: '请先为项目配置有效工作区' });
      const launcher = await antigravityLauncher();
      if (!launcher) return response.status(409).json({ message: '尚未检测到 Antigravity' });
      const child = spawn(launcher.command, [...launcher.args, realpathSync(workspace)], { detached: true, stdio: 'ignore', shell: false });
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
      return response.json({ opened: true, editorId: 'antigravity' });
    } catch (error) { next(error); }
  });
}
