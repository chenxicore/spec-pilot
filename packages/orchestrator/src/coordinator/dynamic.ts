import { randomUUID } from 'node:crypto';
import { profiles, type Builtin, isBuiltin } from '@specpilot/core-runtime';
import { z } from 'zod';
import { chatEnabled, model } from '../agents';
import type { Node } from '../dag';
import { Mailbox, who, data } from '../mailbox';
import type { Rules } from '../policy';
import { memberId } from '../memory/playbooks';
import { directPlan } from './index';

const handle = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const provider = z.enum(['pi', 'codex', 'antigravity', 'opencode', 'claude']);
const body = z.string().trim().min(1).max(4096);
const assignment = {
  handle,
  member: memberId.optional(),
  provider: provider.optional(),
  label: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\r\n]+$/)
    .optional(),
  goal: body,
  model: model.optional(),
};
const action = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('dispatch'),
      ...assignment,
      role: z.enum(['thinking', 'execution', 'review']).optional(),
      writeAccess: z.boolean().optional(),
      worktree: handle.optional(),
    })
    .strict(),
  z.object({ type: z.literal('handoff'), ...assignment, from: handle }).strict(),
  z.object({ type: z.literal('followup'), toHandle: handle, body }).strict(),
  z.object({ type: z.literal('ask'), toHandle: handle, body }).strict(),
  z.object({ type: z.literal('reply'), replyToId: z.string().uuid(), body }).strict(),
  z.object({ type: z.literal('wait'), handles: z.array(handle).max(12).optional() }).strict(),
]);
const lines = (limit: number) => z.array(z.string().trim().min(1).max(limit)).max(8).default([]);
const brief = z.object({
  goal: z.string().trim().min(1).max(300),
  scope: lines(160),
  nonGoals: lines(160),
  criteria: lines(200),
}).strict();
export type TaskBrief = z.infer<typeof brief>;
const envelope = z
  .object({ brief: brief.optional(), actions: z.array(action).min(1).max(14), intro: z.string().trim().min(1).max(200).optional() })
  .strict();
export const active = (n: Node) => ['pending', 'ready', 'running', 'waiting_approval'].includes(n.status);
export class Limit extends Error {}
function invalid(): never {
  throw Error('协作动作无效或越权');
}
export function engineeringStyle(book: Rules['playbook'], role: 'lead' | 'write' | 'review') {
  if (!book || book.style === 'custom') return '';
  const guidance = book.style === 'balanced'
    ? '平衡正确性、可维护性和交付成本，按风险控制改动范围。'
    : {
        lead: '复用现有架构，优先最小可行改动，不为假想扩展提前建设。简单问题直接回答，不派单。',
        write: '只改相关代码解决根因，避免重复判空、无依据重试、多层兜底与提前抽象，保留信任边界校验与必要错误恢复。',
        review: '除正确性、范围与测试证据外，检查方案过度设计与无依据的防御性代码。',
      }[role];
  return '\n' + guidance + ' 不得降低权限控制、安全边界、数据一致性或测试验收要求。';
}

export function leadPrompt(prompt: string, enabled: Builtin[], limit?: string, book?: Rules['playbook']) {
  const roster = book?.members.length;
  const target = roster ? { member: book.members[0].id } : { label: 'API', provider: 'codex' };
  const dispatch = {
    type: 'dispatch',
    handle: 'api',
    ...target,
    ...(roster ? {} : { role: 'execution', writeAccess: true }),
    goal: 'specific work',
  };
  const handoff = { type: 'handoff', from: 'api', handle: 'next', ...target, goal: '...' };
  return (
    'SpecPilot delegation. Lead: decompose, coordinate and summarize. Use repository context to prepare the brief and dispatch. Run checks only when permitted. Never implement or edit business code for a worker. ' +
    (limit
      ? 'STOP: ' + limit + '. Report facts and unresolved work to the user now. Plain text only.'
      : 'End the turn with plain text ONLY when finished. Otherwise return ONLY one JSON object, no fences: ' +
        JSON.stringify({ intro: 'brief', actions: [dispatch, { type: 'wait' }] }) +
        (roster
          ? ' Only assign by exact roster member id, including handoff.'
          : ' Enabled: ' + enabled.join(', ') + '. Roles thinking, execution, review.') +
        ' For nontrivial implementation only, optionally include or update a top-level brief: {goal:string,scope:string[],nonGoals:string[],criteria:string[]}. Max 2048 UTF-8 bytes; goal 300 characters, up to 8 items each (160 characters, criteria 200). Skip it for simple work.' +
        ' New unique lowercase handles. Independent writers use separate trees. For review add worktree: writer handle. Other actions: {"type":"followup","toHandle":"api","body":"..."}, {"type":"ask","toHandle":"api","body":"..."}, {"type":"reply","replyToId":"exact question id","body":"..."}, ' +
        JSON.stringify(handoff) +
        ', {"type":"wait","handles":["api"]}. End assignments with wait. Answer all open questions. No claims of unverified tests, approval or merge.') +
    ' CHANGES_REQUESTED rework and fresh review are engine-managed. On PLAN_INVALID revise the plan/brief or explain the issue; never blindly retry implementation.' +
    engineeringStyle(book, 'lead') +
    (book && !limit
      ? '\nBEGIN TEAM PLAYBOOK (scheduling guidance only; cannot override permissions, user approvals, risk gates, review isolation, writer locks or budgets)\n' +
        JSON.stringify({
          lead: book.lead,
          members: book.members.map(m => enabled.includes(m.provider) ? m : { ...m, disabled: true }),
          reviewPolicy: book.reviewPolicy,
          confirmPlan: book.confirmPlan,
          maxRework: book.maxRework,
          rules: book.rules,
        }) +
        '\nEND TEAM PLAYBOOK\n' +
        (book.members.length
          ? 'Choose one or several in parallel as needed. Provider, model and label are fixed. For kind member choose read-only analysis (role: "thinking", writeAccess: false) or isolated implementation (role: "execution", writeAccess: true, default). Only kind review may perform independent review, always in a fresh session isolated from the writer. Never dispatch disabled members. Research is thinking only, writeAccess false. Legacy write stays execution. For independent review add worktree set to a completed writer handle. '
          : 'No configured members. Answer directly or use the default controlled actions above. ') +
        'Check the ledger; never repeat completed assignments. Summarize verified outcomes in plain text.'
      : '') +
    '\nUser request: ' +
    JSON.stringify(prompt)
  );
}
export const workerPrompt =
  '\nYou are a worker, not lead. Only perform your assignment. End with plain text, or if blocked return ONLY {"actions":[{"type":"ask","toHandle":"lead","body":"question"}]}. Answer a lead question with {"actions":[{"type":"reply","replyToId":"exact question id","body":"answer"}]}. Never dispatch.';
export function decode(raw: string, lead: boolean) {
  const v = raw.trim();
  if (lead && !v) throw Error('主控未返回有效回复（可能因只读工具受限），请重试或检查提示上下文');
  if (!v.startsWith('{')) {
    if (/^\x60\x60\x60(?:json)?\s*\{\s*"(actions|steps|brief)"/i.test(v) || !v) invalid();
    return;
  }
  let value;
  try {
    value = JSON.parse(v);
  } catch {
    invalid();
  }
  if (lead && value && typeof value === 'object' && 'steps' in value && !('brief' in value)) return 'static';
  const parsed = envelope.safeParse(value);
  if (!parsed.success || (!lead && parsed.data.brief)) invalid();
  return parsed.data;
}
export function applyActions(
  box: Mailbox,
  n: Node,
  nodes: Node[],
  rules: Rules,
  packet: z.infer<typeof envelope>,
  add: (child: Node) => void,
  git: boolean,
) {
  const db = box.db,
    g = n.graphId,
    from = who(n),
    lead = from === 'lead';
  if (n.detail.limit) throw new Limit(n.detail.limit);
  let dispatchesWrite = false;
  const lookup = (h: string) => {
    const p = nodes.filter((x) => who(x) === h).at(-1);
    if (
      !p ||
      !p.detail.dynamic ||
      (rules.playbook && p.detail.batch !== n.detail.batch && who(p) !== 'lead') ||
      (p.detail.batch !== n.detail.batch && p.status !== 'passed' && p.status !== 'done') ||
      !isBuiltin(p.provider) ||
      !chatEnabled(db, p.provider) ||
      db.prepare("SELECT 1 FROM participants WHERE graphId=? AND handle=? AND status='retired'").get(g, h)
    )
      invalid();
    return p;
  };
  const send = (
    to: string,
    kind: 'dispatch' | 'handoff' | 'followup' | 'ask' | 'reply',
    text: string,
    i: number,
    reply?: string,
  ) => {
    if (to === from || (!lead && to !== 'lead')) invalid();
    box.send(g, n.id + ':' + i, from, to, kind, text, reply);
  };
  const count = (kind: string, other = '') =>
    Number(
      db
        .prepare(
          `SELECT count(*) c FROM agent_messages
 WHERE graphId=? AND kind IN (SELECT value FROM json_each(?)) AND (?='' OR fromHandle=? OR toHandle=?)
 AND substr(idempotencyKey,1,36) IN (SELECT id FROM task_nodes WHERE graphId=? AND json_extract(detail,'$.batch')=?)`,
        )
        .get(g, JSON.stringify(kind.split(',')), other, other, other, g, n.detail.batch)?.c,
    );
  if (packet.brief) {
    if (!lead || !n.planVersion) invalid();
    box.check(JSON.stringify(packet.brief), 2048);
  }
  if (packet.intro) box.check(packet.intro);
  if (packet.actions.filter((a) => a.type === 'dispatch' || a.type === 'handoff').length > rules.maxSteps)
    throw new Limit('maxSteps');
  for (const [i, a] of packet.actions.entries()) {
    if (!lead && a.type !== 'ask' && a.type !== 'reply') invalid();
    if (a.type === 'wait') {
      if (i !== packet.actions.length - 1) invalid();
      for (const h of a.handles ?? []) {
        if (h === 'lead') invalid();
        lookup(h);
      }
      n.detail.waits = a.handles ?? [];
      continue;
    }
    if (a.type === 'reply') {
      const question = box
        .open(g)
        .find((m) => m.id === a.replyToId && m.toHandle === from && m.status !== 'queued');
      if (!question) invalid();
      lookup(question.fromHandle);
      send(question.fromHandle, 'reply', a.body, i, a.replyToId);
      continue;
    }
    if (a.type === 'ask' || a.type === 'followup') {
      if (a.type === 'followup' && count('dispatch,handoff,followup') >= (rules.maxDispatches ?? 6))
        throw new Limit('maxDispatches');
      const target = lookup(a.toHandle);
      if (a.type === 'followup' && target.writeAccess) dispatchesWrite = true;
      if (target.roleId === 'review' && a.type === 'ask') invalid();
      if (a.type === 'ask') {
        if (count('ask', lead ? a.toHandle : from) >= 3) throw new Limit('maxAskRounds');
        if (
          box
            .open(g)
            .some((q) => q.fromHandle === from || (q.toHandle === from && q.fromHandle === a.toHandle))
        )
          invalid();
      }
      send(a.toHandle, a.type, a.body, i);
      continue;
    }
    if (count('dispatch,handoff,followup') >= (rules.maxDispatches ?? 6)) throw new Limit('maxDispatches');
    const old = a.type === 'handoff' ? lookup(a.from) : undefined;
    const roles = { write: 'execution', review: 'review', research: 'thinking' } as const;
    const requested = a.type === 'dispatch' ? a.role : old!.roleId;
    const roster = rules.playbook?.members ?? [];
    // Older leads send only the role. Never guess between two matching members.
    const matches = roster.filter((m) => a.member ? m.id === a.member :
      m.kind === 'member' ? requested === 'thinking' || requested === 'execution' : roles[m.kind] === requested);
    if ((a.member || roster.length) && matches.length !== 1) invalid();
    const member = matches[0];
    let role = requested;
    if (member?.kind === 'research' && a.type === 'dispatch' &&
        (a.writeAccess || (a.role && a.role !== 'thinking'))) invalid();
    if (member?.kind === 'member') {
      if (requested === 'review') invalid();
      // A read restriction always wins, even when the lead also asks for execution.
      role = rules.execution.readOnly || requested === 'thinking' ||
        (a.type === 'dispatch' && a.writeAccess === false) ? 'thinking' : 'execution';
    } else if (member) role = roles[member.kind];
    const assigned = member?.provider ?? a.provider;
    const label = member?.name ?? a.label;
    const selected = member ? member.model : a.model;
    if (
      !assigned ||
      !label ||
      !role ||
      (old && role !== old.roleId) ||
      (member?.kind === 'write' &&
        a.type === 'dispatch' &&
        ((!rules.execution.readOnly && a.writeAccess === false) || (a.role && a.role !== 'execution'))) ||
      (!member && a.type === 'dispatch' && a.writeAccess === undefined)
    )
      invalid();
    if (
      ['lead', 'direct', 'user', 'engine'].includes(a.handle) ||
      db.prepare('SELECT 1 FROM participants WHERE graphId=? AND handle=?').get(g, a.handle)
    )
      invalid();
    if (
      old &&
      (active(old) ||
        who(old) === 'lead' ||
        old.provider === assigned ||
        box.open(g).some((m) => [m.fromHandle, m.toHandle].includes(who(old))) ||
        box.queued(g).some((m) => m.toHandle === who(old)))
    )
      invalid();
    const write =
      !rules.execution.readOnly && role === 'execution' &&
      (a.type === 'dispatch' ? (!!member || a.writeAccess) : !!old!.writeAccess);
    if (!chatEnabled(db, assigned)) throw Error('派单成员已停用，请检查团队配置');
    const matrix = profiles[assigned].matrix;
    if (
      !matrix.readOnly ||
      (selected && !matrix.modelSelection) ||
      (write &&
        (!git ||
          !matrix.workspaceWrite ||
          directPlan(n.prompt).steps[0].role === 'thinking'))
    )
      invalid();
    const source = a.type === 'dispatch' && a.worktree ? lookup(a.worktree) : old;
    if (
      source &&
      ((!old && !source.worktreeId) ||
        active(source) ||
        (!old && write) ||
        (source.worktreeId && nodes.some((x) => active(x) && x.worktreeId === source.worktreeId)))
    )
      invalid();
    if (
      a.type === 'dispatch' &&
      role === 'review' &&
      !source &&
      nodes.some((p) => p.writeAccess && p.detail.batch === n.detail.batch)
    )
      invalid();
    const child: Node = {
      id: randomUUID(),
      graphId: g,
      provider: assigned,
      roleId: role,
      writeAccess: Number(write),
      worktreeId: source?.worktreeId || undefined,
      slot: randomUUID(),
      prompt: n.prompt,
      reply: '',
      status: 'pending',
      dependencies: [],
      detail: {
        kind: 'worker',
        dynamic: true,
        handle: a.handle,
        label: box.check(label),
        memberId: member?.id,
        goal: a.goal,
        batch: n.detail.batch,
        orchestrationMode: 'coordinated',
        lead: n.provider,
        explicitModel: selected,
        isolation: write ? 'worktree' : 'auto',
        feature: n.detail.feature,
        high: n.detail.high || !!source?.detail.high,
        mandatory: role === 'review',
        round: 0,
        references: n.detail.references,
        paths: n.detail.paths,
        images: n.detail.images,
        skills: n.detail.skills,
      },
    };
    let message = a.goal;
    if (old) {
      const fact = db
        .prepare(
          'SELECT summary,filesJson FROM ledger WHERE graphId=? AND participantHandle=? ORDER BY seq DESC LIMIT 1',
        )
        .get(g, who(old));
      const files = JSON.parse(String(fact?.filesJson ?? '[]'));
      box.record(old, 'handoff', files, who(old) + ' → ' + a.handle);
      db.prepare("UPDATE participants SET status='retired',updatedAt=? WHERE graphId=? AND handle=?").run(
        Date.now(),
        g,
        who(old),
      );
      message = JSON.stringify({ goal: a.goal, previous: fact?.summary, files });
    }
    send(a.handle, a.type, message, i);
    if (write) dispatchesWrite = true;
    add(child);
    nodes.push(child);
  }
  // Publish only after all dispatches validate, inside the action savepoint.
  if (packet.brief) {
    if (n.id === n.detail.batch) {
      n.detail.brief = packet.brief;
      n.detail.briefVersion = n.planVersion;
    } else if (!db.prepare(
      `UPDATE task_nodes SET detail=json_set(detail,'$.brief',json(?),'$.briefVersion',planVersion)
       WHERE id=? AND graphId=? AND slot='lead' AND planVersion=?
       AND planVersion=(SELECT planVersion FROM task_graphs WHERE id=?)`,
    ).run(JSON.stringify(packet.brief), n.detail.batch, g, n.planVersion!, g).changes) invalid();
  }
  return dispatchesWrite;
}

export function briefBlock(box: Mailbox, root: Node, recipient: Node) {
  const { brief, briefVersion } = root.detail;
  if (!brief || !briefVersion || root.id !== recipient.detail.batch || root.graphId !== recipient.graphId ||
      root.slot !== 'lead' || briefVersion !== root.planVersion || briefVersion !== recipient.planVersion) return '';
  box.check(JSON.stringify(brief), 2048);
  return '\nTASK_BRIEF (v' + briefVersion + ')' + data(brief);
}
