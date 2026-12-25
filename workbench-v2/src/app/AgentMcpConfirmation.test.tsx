import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentMcpConfirmation } from './AgentMcpConfirmation';
import { decideAgentMcpRequest, getAgentMcpRequests } from './api';

vi.mock('./api', () => ({ decideAgentMcpRequest: vi.fn(), getAgentMcpRequests: vi.fn() }));
const request = { id: 'approval-1', projectId: 'a', taskId: 'task-1', serverId: 'fixture', toolName: 'delete_record', arguments: { id: 'record-1' }, requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120000).toISOString() };
const servers = [{ id: 'fixture', label: 'Fixture', transport: 'stdio' as const, enabled: true, test: { status: 'passed' as const, tools: [{ name: 'delete_record', risk: 'destructive' as const }] } }];
beforeEach(() => { vi.mocked(getAgentMcpRequests).mockReset().mockResolvedValue({ requests: [request] }); vi.mocked(decideAgentMcpRequest).mockReset().mockResolvedValue({ accepted: true }); });

describe('Agent MCP request confirmation', () => {
  it('shows the exact arguments and requires a second confirmation for destructive tools', async () => {
    render(<AgentMcpConfirmation projectId="a" servers={servers} />);
    expect(await screen.findByText(/record-1/)).toBeInTheDocument();
    expect(decideAgentMcpRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认 Agent 调用' }));
    expect(decideAgentMcpRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '再次确认 Agent 调用' }));
    await waitFor(() => expect(decideAgentMcpRequest).toHaveBeenCalledExactlyOnceWith('a', 'approval-1', true));
    expect(await screen.findByRole('status')).toHaveTextContent('执行结果将记入任务日志');
  });

  it('sends a rejection without executing or changing arguments', async () => {
    render(<AgentMcpConfirmation projectId="a" servers={servers} />);
    fireEvent.click(await screen.findByRole('button', { name: '拒绝本次调用' }));
    await waitFor(() => expect(decideAgentMcpRequest).toHaveBeenCalledExactlyOnceWith('a', 'approval-1', false));
  });
});
