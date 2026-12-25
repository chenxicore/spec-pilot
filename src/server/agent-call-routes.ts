import type { Express } from 'express';
import type { ProjectService } from '../services/projectService';
import { readAgentCallRecord } from './process/agent-call-records.mjs';
export function registerAgentCallRoutes(app: Express, service: Pick<ProjectService, 'agentTaskView' | 'agentProcessRoot'>) {
  app.get('/api/projects/:id/agent/tasks/:taskId/calls', (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const projectId = String(request.params.id), taskId = String(request.params.taskId);
    const task = service.agentTaskView(projectId, taskId);
    if (!task) return response.status(404).json({ code: 'AGENT_TASK_NOT_FOUND', message: 'Agent 任务不存在' });
    const ids = [...new Set([...(task.callRecordIds || []), ...(task.callRecordId ? [task.callRecordId] : [])])].slice(-5);
    const records = ids.map(id => readAgentCallRecord(service.agentProcessRoot(), id)).filter(record => record?.projectId === projectId && record.taskId === taskId);
    const latest = records.at(-1);
    if (!latest) return response.json({ record: null });
    for (const record of records) for (const call of record!.calls) if (call.status === 'running' && (record!.id !== task.callRecordId || task.status !== 'running')) {
      call.status = task.status === 'cancelled' ? 'cancelled' : 'interrupted'; call.detail = '调用连接已结束，以下为保留的回复';
    }
    const calls = records.flatMap(record => record!.calls);
    const record = { ...latest, calls: calls.slice(-8), omittedCalls: records.reduce((total,item) => total + (item!.omittedCalls || 0),0) + Math.max(0,calls.length-8) };
    return response.json({ record });
  });
}
