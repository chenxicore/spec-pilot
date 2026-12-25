import { randomUUID } from 'node:crypto';
import type { AgentProfile, AgentTask, AppSettings, Project } from '../domain/project/types';
import { createAgentCallRecorder } from '../server/process/agent-call-records.mjs';
export function providerCallSecrets(settings: AppSettings) {
  const values = [settings.modelApiKey, ...(settings.agentProfiles || []).map(p => p.apiKey),
    ...(settings.mcpServers || []).flatMap(s => [...Object.values(s.headers || {}), ...Object.values(s.env || {})]),
    ...Object.entries(process.env).filter(([key]) => /token|secret|password|api_?key|credential/i.test(key)).map(([,value]) => value)];
  const selected: string[] = []; let bytes = 0;
  for (const value of new Set(values)) if (typeof value === 'string' && value.length >= 4 && value.length <= 4096 && bytes + value.length <= 16000) { selected.push(value); bytes += value.length; }
  return selected;
}
export function startTaskCallRecord(root: string, project: Project, task: AgentTask, provider: AgentProfile, settings: AppSettings) {
  const id = randomUUID(), secrets = providerCallSecrets(settings);
  task.callRecordIds = [...new Set([...(task.callRecordIds || []), ...(task.callRecordId ? [task.callRecordId] : []), id])].slice(-5);
  task.callRecordId = id;
  return { id, secrets, recorder: createAgentCallRecorder({ root, id, projectId: project.id, taskId: task.id, providerId: provider.id, providerName: provider.name, model: provider.model || (provider.kind === 'model' ? settings.modelName : undefined), secrets }) };
}
