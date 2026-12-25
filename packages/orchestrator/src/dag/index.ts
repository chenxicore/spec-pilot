import type { Role } from '../threads';
import { risky, type Rules } from '../policy';
export type Status =
  | 'pending'
  | 'ready'
  | 'running'
  | 'waiting_approval'
  | 'passed'
  | 'rejected'
  | 'failed'
  | 'skipped'
  | 'cancelled'
  | 'done';
export type Detail = {
  requestedPermission?: 'read-only' | 'workspace-write' | 'managed';
  permission?: 'read-only' | 'workspace-write' | 'managed';
  tokenWarning?: boolean;
  tokenGate?: 'pending' | 'confirmed';
  discuss?: 'participant' | 'summary';
  synthesizer?: import('../discuss').Seat;
  discussContext?: string;
  race?: 'candidate' | 'judge' | 'audit';
  raceResult?: 'adopted' | 'discarded';
  raceBase?: string;
  brief?: import('../coordinator/dynamic').TaskBrief;
  briefVersion?: number;
  raceContext?: string;
  autoClosed?: boolean;
  raceCleanupPending?: boolean;
  queuePaused?: boolean;
  files?: number;
  reviewedTree?: string;
  playbookId?: string;
  memberId?: string;
  presetHint?: string;
  handle?: string;
  dynamic?: boolean;
  wake?: boolean;
  final?: boolean;
  limit?: string;
  waits?: string[];
  cursor?: number;
  baseHead?: string;
  restore?: import('../git-delivery').Baseline;
  mail?: boolean;
  kind?: 'plan' | 'worker' | 'summary';
  lead?: string;
  label?: string;
  started?: number;
  ended?: number;
  evidence?: 'unreviewed' | 'reviewed';
  stepModels?: (string | null)[];
  batch: string;
  feature: boolean;
  high: boolean;
  round: number;
  mandatory?: boolean;
  parallel?: boolean;
  reason?: string;
  paths?: string[];
  references?: string[];
  isolation?: 'auto' | 'direct' | 'worktree';
  orchestrationMode?: 'direct' | 'coordinated';
  model?: string;
  explicitModel?: string;
  agentName?: string;
  binding?: string;
  skills?: string[];
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  images?: string[];
  before?: string;
  verdict?: 'PASS' | 'CHANGES_REQUESTED' | 'PLAN_INVALID' | 'BLOCKED';
  verified?: boolean;
  approved?: boolean;
  goal?: string;
};
export type Node = {
  id: string;
  slot?: string;
  writeAccess?: number;
  workingDir?: string;
  planVersion?: number;
  graphId: string;
  roleId: Role;
  provider: import('@specpilot/core-runtime').Provider;
  status: Status;
  prompt: string;
  reply: string;
  worktreeId?: string;
  checkpoint?: string;
  attempt?: string;
  usage?: string;
  sessionId?: string;
  dependencies: string[];
  detail: Detail;
};
export const passed = (n: Node) => ['done', 'passed', 'skipped'].includes(n.status);
export class DeterministicDagEngine {
  constructor(readonly rules: Rules) {}
  concurrency(n?: Node) {
    return n?.detail?.race === 'candidate' || n?.detail?.discuss === 'participant' ? 3 : 2;
  }
  ready(nodes: Node[]) {
    if (nodes.length > this.rules.maxNodes) throw Error('节点上限');
    if (
      !nodes[0]?.detail?.race && !nodes[0]?.detail?.discuss &&
      nodes.some((n) => n.status === 'waiting_approval' || n.status === 'failed')
    )
      return [];
    return nodes
      .filter(
        (n) =>
          ['pending', 'ready'].includes(n.status) &&
          n.dependencies.every((id) => nodes.some((p) => p.id === id && passed(p))),
      )
      .slice(0, this.concurrency(nodes[0]));
  }
  gate(paths: string[], high: boolean) {
    return high || paths.some((p) => risky(p, this.rules));
  }
  budget(nodes: Node[], add: number, round = 0) {
    if (round > this.rules.maxReworkRounds || nodes.length + add > this.rules.maxNodes)
      throw Error('已熔断：超过返工或节点上限');
  }
  tokens(nodes: Node[]) {
    return nodes.reduce((n, v) => {
      const u = JSON.parse(v.usage || 'null');
      const cached = Math.max(0, u?.cachedInputTokens ?? 0);
      return n + Math.max(0, (u?.inputTokens ?? 0) - cached) + (u?.outputTokens ?? 0);
    }, 0);
  }
}
