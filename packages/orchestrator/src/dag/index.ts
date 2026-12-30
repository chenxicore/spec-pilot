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
  // permission is the source-tree grant. approvalMode also covers tools on a disposable copy.
  approvalMode?: 'read-only' | 'workspace-write' | 'managed';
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
  verification?: {
    command: Rules['verify'];
    ok: boolean;
    exitCode: number | null;
    summary: string;
    checkpoint: string;
  };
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
  // Global gates still stop the graph. A branch-local gate owns its tree, not its siblings.
  static blocker(n: Node, nodes: Node[]) {
    if (n.detail?.race || n.detail?.discuss) return;
    const ancestors = new Set(n.dependencies);
    for (const id of ancestors)
      for (const dep of nodes.find((p) => p.id === id)?.dependencies ?? []) ancestors.add(dep);
    const tree = n.worktreeId ?? nodes.find((p) => ancestors.has(p.id) && p.worktreeId)?.worktreeId;
    return nodes.find((p) => p.id !== n.id &&
      (p.status === 'waiting_approval' || p.status === 'failed') &&
      (ancestors.has(p.id) || !p.worktreeId || p.detail.reason === 'tokens' ||
        tree === p.worktreeId || (!tree && n.detail.isolation !== 'worktree')));
  }
  ready(nodes: Node[]) {
    if (nodes.length > this.rules.maxNodes) throw Error('节点上限');
    return nodes
      .filter(
        (n) =>
          ['pending', 'ready'].includes(n.status) && !DeterministicDagEngine.blocker(n, nodes) &&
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
