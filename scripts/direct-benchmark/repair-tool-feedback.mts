import { constants, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { StateStore, emptyState } from '../../src/server/stateStore.ts';
import { ProjectService } from '../../src/services/projectService.ts';
import { runNextAgentTask, requestAgentCancellation } from '../../src/server/agentRunner.ts';
import type { AppSettings, Project, AgentState } from '../../src/domain/project/types.ts';
import { save, treeHash } from './runtime.mts';

// Exercise the production maintenance service, not a replacement prompt/CLI loop.
const root = resolve(process.env.SPECPILOT_TOOL_REPAIR_EVIDENCE ?? '.specpilot/evidence/tool-feedback-repair-20261119');
if (existsSync(join(root, 'started.json'))) throw new Error('Repair already started; preserve its result');
mkdirSync(root, { recursive: true, mode: 0o700 });
const workspace = join(root, 'candidate');
const source = resolve('.specpilot/workspaces/project_1788337930636_ds49zx');
const baseUrl = 'http://127.0.0.1:4317';
async function get<T>(path: string): Promise<T> {
  const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Read ${path}: HTTP ${response.status}`);
  return response.json() as Promise<T>;
}
const originalProjectId = 'project_1788337930636_ds49zx';
const [project, settings, originalAgent] = await Promise.all([
  get<Project>(`/api/projects/${originalProjectId}`), get<AppSettings>('/api/settings'),
  get<AgentState>(`/api/projects/${originalProjectId}/agent`),
]);
if (originalAgent.tasks.some(t => ['running', 'queued'].includes(t.status))) throw new Error('Original project has active/pending tasks');
const historical = originalAgent.tasks.find(t => t.id === 'task_1788491637030');
if (!historical?.title.includes('支持修改优先级并持久化')) throw new Error('Historical priority-edit requirement missing');
const sourceBefore = treeHash(source);
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const frozenPaths = ['scripts/direct-benchmark/tool-acceptance.mts', 'scripts/direct-benchmark/browser-check-runner.mts',
  '.specpilot/evidence/verifier-tool-app-20261119/behavior-spec.md'];
const frozen = Object.fromEntries(frozenPaths.map(file => [file, hash(file)]));
save(join(root, 'historical-requirement.json'), { id: historical.id, title: historical.title, status: historical.status, verificationStatus: historical.verificationStatus });
save(join(root, 'original-project.json'), project);
save(join(root, 'original-agent.json'), originalAgent);
mkdirSync(workspace, { recursive: true });
const sourceEntries = ['src', 'public', 'test', 'scripts', 'docs', 'README.md', 'progress.md', 'package.json', 'package-lock.json'];
for (const file of sourceEntries) if (existsSync(join(source, file))) cpSync(join(source, file), join(workspace, file), { recursive: true });
cpSync(join(source, 'node_modules'), join(workspace, 'node_modules'), { recursive: true, mode: constants.COPYFILE_FICLONE });
process.env.SPECPILOT_CHECKPOINT_DIR = join(root, 'checkpoints');
const state = emptyState();
// CLI credentials stay in native stores. No masked HTTP secrets or project MCP are used.
state.settings = { ...settings, modelApiKey: '', mcpServers: [], workspacePath: workspace,
  agentProfiles: settings.agentProfiles.map(profile => ({ ...profile, apiKey: '' })) };
const isolatedProject: Project = { ...structuredClone(project), id: 'project_tool_feedback_20261119',
  name: `${project.name} · 独立验收反馈修复`, workspacePath: workspace, materials: [],
  runtimeConfig: { ...project.runtimeConfig!, workspacePath: workspace } };
state.projects = [isolatedProject];
const store = new StateStore(join(root, 'state', 'app-state.json'));
store.write(state);
const service = new ProjectService(store);
const feedback = [
  '修复独立浏览器验收发现的两处缺陷，保留现有任务台功能和风格。',
  '问题一：创建请求等待响应时点“全部”筛选，再点添加，桌面与手机均发出2次POST、SQLite写入2条同名任务。503失败应保留输入，重试和期间切换筛选都应防重。',
  '问题二：历史任务task_1788491637030明确要求“支持修改优先级并持久化到SQLite”，docs/usage.md也承诺；当前列表只有标签，PATCH仅接受completed，需求被遗漏。补齐已有任务优先级修改、失败回退、请求防重、刷新及重启持久化。保留原有completed校验和接口兼容。',
  '上下文：读取public/app.js、src/server.js、src/db.js、docs/usage.md及相关test；工作区内已提供全部源码。仅使用本地文件与终端，不调用MCP或读取其他项目。',
  '验证：使用当前Node22运行npm test和npm run build，新增真实回归覆盖两缺陷，保留既有测试。宿主会用冻结的双视口浏览器检查独立复测。',
  '本轮上限12分钟；权限或环境错误如实报告。不要改需求、隐藏问题、删除测试、伪造证据或扩大功能。失败保留候选及日志；原失败版本在隔离工作区外保持。',
].join('\n');
const criteria = [
  '创建请求等待期间切换筛选并再次点击添加，桌面和手机均只产生一次POST及一条SQLite记录；503失败保留输入并允许重试。',
  '已有任务可修改高/中/低优先级，失败恢复旧值，请求期间防重复更新，刷新及数据库重启后保留修改；完成状态更新保持兼容。',
  '新增、筛选计数、完成进度、删除、错误恢复及移动端长标题布局均保持可用，相关回归与构建通过。',
];
const task = service.startAgentTask(isolatedProject.id, feedback, [], criteria,
  ['src', 'public', 'test', 'scripts', 'docs', 'README.md', 'progress.md', 'package.json'])!.tasks[0];
save(join(root, 'started.json'), { at: new Date().toISOString(), source, sourceBefore, workspace, projectId: isolatedProject.id, taskId: task.id,
  routing: settings.agentRouting, defaultProviderId: settings.defaultProviderId, timeoutMs: 720000, frozen,
  invocation: 'ProjectService.startAgentTask -> runNextAgentTask -> executeWithProvider -> supervisor',
  isolation: 'Separate persisted state/checkpoints/source/dependencies and empty test DB; original project unchanged; native CLI filesystem confinement not claimed',
  mainUiTask: false, repairAttempts: 1, initialHash: treeHash(workspace) });
let cancelled = false;
const cancel = () => {
  if (cancelled) return; cancelled = true;
  service.cancelAgentTask(isolatedProject.id, task.id); requestAgentCancellation(isolatedProject.id, task.id);
};
process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
const timer = setTimeout(cancel, 720000);
let last = '';
const monitor = setInterval(() => {
  const current = service.agentStatus(isolatedProject.id)?.tasks.find(t => t.id === task.id);
  const status = { status: current?.status, stage: current?.executionStage, progress: current?.progress,
    detail: current?.detail, provider: current?.providerId, model: current?.model, process: current?.process?.status };
  if (JSON.stringify(status) !== last) { last = JSON.stringify(status); console.log(last); save(join(root, 'live-status.json'), status); }
}, 1000);
const started = Date.now();
try {
  await runNextAgentTask(service, isolatedProject.id);
  const result = service.agentStatus(isolatedProject.id)!;
  save(join(root, 'agent-result.json'), result);
  const terminal = result.tasks.find(t => t.id === task.id)!;
  save(join(root, 'terminal.json'), { status: terminal.status, verificationStatus: terminal.verificationStatus,
    failure: terminal.failure, detail: terminal.detail, elapsedMs: Date.now() - started, provider: terminal.providerId,
    model: terminal.model, sessionId: terminal.providerSessionId, process: terminal.process,
    changes: terminal.changes?.map(c => c.path), validations: terminal.validations });
  console.log(JSON.stringify({ terminal: terminal.status, verificationStatus: terminal.verificationStatus, detail: terminal.detail }));
} finally {
  clearTimeout(timer); clearInterval(monitor);
  const after = treeHash(source); const frozenAfter = Object.fromEntries(frozenPaths.map(file => [file, hash(file)]));
  save(join(root, 'repair-audit.json'), { originalUnchanged: sourceBefore === after, sourceBefore, sourceAfter: after,
    frozenBefore: frozen, frozenAfter, elapsedMs: Date.now() - started, candidateHash: treeHash(workspace), cancelled });
  if (sourceBefore !== after || JSON.stringify(frozen) !== JSON.stringify(frozenAfter)) throw new Error('Original or frozen evaluator drifted');
}
