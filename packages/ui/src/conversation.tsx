import { steps } from './steps';
export { steps };
import { tr, message } from './i18n';
import { DecisionForm, type ProjectMemoryUI } from './project-memory';
import { Bot, ChevronDown, BookmarkPlus, ChevronRight, Pencil, Check, Minus, X, RotateCcw } from 'lucide-react';
import { useState, useRef, useContext, useLayoutEffect } from 'react';
import type { Interaction } from '../../core-runtime/src/pool';
import { isAdmin, api, names, statuses, type Turn, type State } from './index';
import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';
import { PickerIcon } from './picker-icon';
import { Prose, CopyText, TablePreviewCover } from './results';
type Act = (action: string, value?: unknown) => void;
export function ReviewReply({ turn }: { turn: Turn }) {
  const { verdict } = JSON.parse(turn.detail || '{}');
  if (!verdict || (verdict === 'PASS' && !['done', 'passed', 'waiting_approval'].includes(turn.status)))
    return <Prose text={turn.reply} />;
  const basis = turn.reply.trim().replace(/^(?:PASS|REJECT|CHANGES_REQUESTED|PLAN_INVALID|BLOCKED)[ \t]*(?:\r?\n|$)/, '');
  return (
    <>
      <strong>{tr(verdict)}</strong>
      {basis && <Prose text={basis} />}
    </>
  );
}

export function Decision({ item, act }: { item: Interaction; act: Act }) {
  const [answers, set] = useState<Record<string, string[]>>({});
  const send = (value: unknown) => act('decide', { id: item.id, value });
  if (item.kind === 'approval')
    return (
      <section className="decision">
        <strong>{tr('toolRequest')}</strong>
        <pre>{item.detail}</pre>
        <button onClick={() => send(false)}>{tr('deny')}</button>
        <button className="primary" onClick={() => send(true)}>
          {tr('allowOnce')}
        </button>
      </section>
    );
  return (
    <section className="decision">
      {item.questions.map((q) => {
        const chosen = answers[q.id] ?? [];
        const enter = (values: string[]) => set({ ...answers, [q.id]: values });
        return (
          <fieldset key={q.id}>
            <legend>{q.question}</legend>
            {q.options.map((o) => (
              <button
                title={o.description}
                aria-pressed={chosen.includes(o.label)}
                key={o.label}
                onClick={() =>
                  enter(
                    !q.multiSelect
                      ? [o.label]
                      : chosen.includes(o.label)
                        ? chosen.filter((v) => v !== o.label)
                        : [...chosen, o.label],
                  )
                }
              >
                {o.label}
              </button>
            ))}
            {(q.isOther || !q.options.length) && (
              <input
                aria-label={q.header}
                placeholder={tr('yourAnswer')}
                onChange={(e) => enter([e.target.value])}
              />
            )}
          </fieldset>
        );
      })}
      <button onClick={() => send(null)}>{tr('skip')}</button>
      <button
        className="primary"
        disabled={item.questions.some((q) => !answers[q.id]?.length)}
        onClick={() => send(Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { answers: v }])))}
      >
        {tr('submitAnswers')}
      </button>
    </section>
  );
}
export function shortSession(id: Turn['sessionId']) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(id) || containsCredentialMarker(id))
    return '';
  return id.slice(0, 8);
}
export function userPrompt(turn: Turn) {
  const d = JSON.parse(turn.detail || '{}');
  return (
    d.batch === turn.id &&
    !d.mail &&
    !d.wake &&
    !d.race &&
    (!d.kind || d.kind === 'plan') &&
    (!turn.slot || turn.slot === 'lead')
  );
}

export function cancelledPrompt(turns: Turn[], graph: string, batch: string) {
  const own = turns.filter((t) => t.graphId === graph);
  const first = own.find((t) => t.id === batch);
  if (!first || !userPrompt(first) || JSON.parse(own.at(-1)!.detail || '{}').batch !== batch) return;
  const rows = own.filter((t) => JSON.parse(t.detail || '{}').batch === batch);
  if (rows.some((t) => t.status === 'cancelled') && !rows.some((t) => t.reply.trim())) return first.prompt;
}

type MessageActions = {
  editing?: string;
  edit: (id?: string) => void;
  resend: (turn: Turn, text: string, mode: 'keep-files' | 'rollback-files', version: number) => Promise<void>;
  retry: (text: string) => void;
  disabled: boolean;
};
type EditImpact = { hasFileChanges: boolean; canRollback: boolean; targetTurns: number; version: number };

function InlineEdit({ turn, actions }: { turn: Turn; actions: MessageActions }) {
  const [text, setText] = useState(turn.prompt);
  const [impact, confirm] = useState<EditImpact>();
  const [rollback, setRollback] = useState(false);
  const [error, warn] = useState('');
  const [busy, lock] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cover = useContext(TablePreviewCover);
  const check = useRef<AbortController>(null);
  useLayoutEffect(() => {
    const el = field.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.parentElement!.scrollIntoView({ block: 'nearest' });
    return () => check.current?.abort();
  }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    cover?.(true);
    el.showModal();
    return () => {
      el.close();
      cover?.(false);
      field.current?.focus();
    };
  }, [impact, cover]);

  async function submit(mode: 'keep-files' | 'rollback-files' = 'keep-files') {
    if (busy || actions.disabled || !text.trim()) return;
    lock(true);
    warn('');
    try {
      let plan = impact;
      if (!plan) {
        check.current = new AbortController();
        const { signal } = check.current;
        plan = await api<EditImpact>(`tasks/${turn.graphId}/edit-impact/${turn.id}`, undefined, 'GET', signal);
        if (signal.aborted) return;
        if (plan.hasFileChanges) {
          setRollback(false);
          return confirm(plan);
        }
      }
      await actions.resend(turn, text.trim(), mode, plan.version);
    } catch (e) {
      confirm(undefined);
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }

  return (
    <div className="userMessage">
      <div className="inlineEdit">
        <textarea
          ref={field} value={text} aria-label={tr('edit')} maxLength={32000} readOnly={busy}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || busy) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              actions.edit();
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {error && <p role="alert">{error}</p>}
        <div>
          <button disabled={busy} onClick={() => actions.edit()}>{tr('cancel')}</button>
          <button className="primary" disabled={busy || actions.disabled || !text.trim()} onClick={() => submit()}>
            {tr('saveResend')}
          </button>
        </div>
      </div>
      {impact && (
        <dialog ref={dialog} className="removeDialog editDialog" aria-labelledby="editTitle"
          onKeyDown={e => e.stopPropagation()}
          onCancel={e => { e.preventDefault(); if (!busy) confirm(undefined); }}
          onClick={e => { if (e.target === e.currentTarget && !busy) confirm(undefined); }}>
          <div>
            <h2 id="editTitle">{tr('editFiles')}</h2>
            <p>{tr('editImpact').replace('{n}', String(impact.targetTurns))}</p>
            {impact.canRollback ? (
              <label className="editCheck">
                <input
                  type="checkbox"
                  checked={rollback}
                  disabled={busy}
                  onChange={e => setRollback(e.target.checked)}
                />
                <span>{tr('editRollback')}</span>
              </label>
            ) : (
              <small>{tr('editDrift')}</small>
            )}
            <div className="confirmRow">
              <button autoFocus disabled={busy} onClick={() => confirm(undefined)}>{tr('cancel')}</button>
              <button
                className={rollback ? 'danger' : 'primary'}
                disabled={busy}
                onClick={() => submit(rollback ? 'rollback-files' : 'keep-files')}
              >
                {tr('editKeep')}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}

function UserMessage({
  turn,
  memory,
  actions,
}: {
  turn: Turn;
  memory?: ProjectMemoryUI;
  actions?: MessageActions;
}) {
  const [open, show] = useState(false);
  const eligible = userPrompt(turn);
  if (eligible && isAdmin() && actions?.editing === turn.id)
    return <InlineEdit turn={turn} actions={actions} />;
  return (
    <>
      <div className="userMessage">
        <div className="user">{turn.prompt}</div>
        {eligible && (
          <div className="messageTools" data-open={open}>
            {actions && isAdmin() && (
              <button disabled={actions.disabled} onClick={() => actions.edit(turn.id)}>
                <Pencil />
                {tr('edit')}
              </button>
            )}
            <CopyText text={turn.prompt} />
            {memory && (
              <button
                className="bookmark"
                aria-label={tr('bookmark')}
                aria-expanded={open}
                onClick={() => show(!open)}
              >
                <BookmarkPlus />
                {tr('bookmark')}
              </button>
            )}
          </div>
        )}
      </div>
      {memory && eligible && open && <DecisionForm source={turn} memory={memory} close={() => show(false)} />}
    </>
  );
}

function Timeline({ tools, running }: { tools: string[]; running: boolean }) {
  const [expanded, expand] = useState(false);
  const rows = steps(tools);
  if (!rows.length) return null;
  const body = (
    <div className="stepRows">
      {(running && !expanded ? rows.slice(-5) : rows).map(({ text, status }, i) => (
        <div key={i}>
          {status === 'done' ? <Check /> : status === 'failed' ? <X /> : <Minus />}
          <span>
            {(text === 'commandExecution' || text === 'fileChange' ? tr(text) : text)
              .split(/(`[^`\n]+`|[\w./-]+\.[a-zA-Z0-9]{1,9}\b)/g)
              .map((part, j) => (j % 2 ? <code key={j}>{part.replace(/^`|`$/g, '')}</code> : part))}
          </span>
        </div>
      ))}
    </div>
  );
  return running ? (
    <div className="liveSteps">
      {rows.length > 5 && (
        <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {tr(expanded ? 'latestSteps' : 'allSteps').replace('{n}', String(rows.length))}
        </button>
      )}
      {body}
    </div>
  ) : (
    <details className="stepLog">
      <summary>
        <ChevronRight />
        {tr('stepCount').replace('{n}', String(rows.length))}
      </summary>
      {body}
    </details>
  );
}

export function Conversation({
  turn,
  memory,
  act,
  actions,
  worker = false,
}: {
  memory?: ProjectMemoryUI;
  turn: Turn;
  act: Act;
  actions?: MessageActions;
  worker?: boolean;
}) {
  const session = shortSession(turn.sessionId);
  const detail = JSON.parse(turn.detail || '{}');
  const tools: string[] = JSON.parse(turn.tools),
    usage = turn.usage && JSON.parse(turn.usage);
  const pending = turn.pending && JSON.parse(turn.pending);
  const running = turn.status === 'running';
  const final = ['done', 'passed', 'failed', 'rejected', 'cancelled', 'interrupted'].includes(turn.status);
  const successful = turn.status === 'done' || turn.status === 'passed';
  const showEvidence = detail.race === 'candidate'
    ? ['done', 'passed'].includes(turn.status) && detail.files > 0
    : detail.files !== 0;
  const stopped = turn.status === 'cancelled' && !turn.reply.trim();
  const retry = actions && userPrompt(turn) && !detail.mandatory && (
    <button disabled={actions.disabled} onClick={() => actions.retry(turn.prompt)}>
      <RotateCcw />
      {tr('retry')}
    </button>
  );
  const name = detail.agentName ?? names[turn.provider] ?? turn.provider;
  const ratio =
    usage?.cachedInputTokens != null && usage.inputTokens > 0
      ? Math.round((100 * usage.cachedInputTokens) / usage.inputTokens)
      : undefined;
  return (
    <article className="turn">
      {detail.mail ? null : worker ? (
        <div className="brief">
          <small>
            {tr('assignment')} · {names[detail.lead]}
          </small>
          {detail.goal || turn.prompt}
        </div>
      ) : (
        <UserMessage turn={turn} memory={memory} actions={actions} />
      )}
      <div className="meta liveAgent">
        <PickerIcon id={turn.provider} />
        <strong>{name}</strong>
        {detail.model && <small>· {detail.model}</small>}
      </div>
      {!final && (
        <div className="turnProgress" role="status">
          {running && !pending && <i />}
          {statuses[pending ? 'pending' : turn.status]}
        </div>
      )}
      <Timeline tools={tools} running={running} />
      {stopped ? (
        <div className="stoppedTurn">
          {tr('stoppedTurn')}
          {retry}
        </div>
      ) : (
        <ReviewReply turn={turn} />
      )}
      {pending && <Decision key={pending.id} item={pending} act={act} />}
      {turn.error && !detail.reason && <p role="alert">{message(turn.error)}</p>}
      {detail.tokenWarning && <small>{tr('tokenWarningThresholdExceeded')}</small>}
      {detail.evidence && showEvidence && <small>{tr(detail.evidence)}</small>}
      {final && !stopped && (
        <div className="replyFooter" data-attention={!successful || !!turn.error || undefined}>
          {turn.reply.trim() && <CopyText text={turn.reply} />}
          {retry}
          <div
            className="meta"
            title={
              usage ? tr('input') + usage.inputTokens + ' · ' + tr('output') + usage.outputTokens : undefined
            }
          >
            <small>
              {[
                !successful && statuses[turn.status],
                ratio !== undefined ? tr('cacheRatio') + ' ' + ratio + '%' : !usage && tr('noUsage'),
                detail.ended && detail.started && ((detail.ended - detail.started) / 1000).toFixed(1) + 's',
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {session && (
              <small className="sessionTag" title={tr('nativeSession')}>
                {session}
              </small>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
export function workerLabel(t: Turn) {
  const d = JSON.parse(t.detail || '{}');
  return (
    d.label ?? tr(t.roleId === 'review' ? 'review' : t.roleId === 'thinking' ? 'plan' : 'implementation')
  );
}
export function Delegation({
  actions,
  turn: t,
  memory,
  open,
  opened,
  count,
  act,
}: {
  memory?: ProjectMemoryUI;
  turn: Turn;
  actions?: MessageActions;
  opened?: boolean;
  open: () => void;
  count: number;
  act: Act;
}) {
  const d = JSON.parse(t.detail!);
  const pending = t.pending && JSON.parse(t.pending);
  const status = pending ? 'waiting_approval' : t.status;
  const info = [
    t.writeAccess ? 'Worktree' : tr(d.approvalMode && d.approvalMode !== 'read-only' ? 'checkCopy' : 'readOnly'),
    count ? count + ' ' + tr('fileCount') : '',
    d.started && d.ended ? Math.max(1, Math.round((d.ended - d.started) / 1000)) + 's' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      {d.kind === 'worker' ? (
        <button
          className="delegation"
          onClick={open}
          title={statuses[status] + ' · ' + workerLabel(t) + ' · ' + info}
        >
          <Bot size={15} strokeWidth={1.5} />
          <strong>{names[t.provider]}</strong>
          <span>{workerLabel(t)}</span>
          {d.evidence === 'unreviewed' && d.files !== 0 && <small>{tr('unreviewed')}</small>}
          <i className={'taskDot ' + status} />
          {d.verdict && !['failed', 'cancelled'].includes(status) ? (
            <small className="reviewVerdict">{tr(d.verdict)}</small>
          ) : (
            <small className="workerFacts">
              {statuses[status]}
              {['done', 'passed'].includes(status) && ' · ' + count + ' ' + tr('fileCount')}
            </small>
          )}
          <small>{tr(opened ? 'workerOpened' : 'workerOpen')} ›</small>
        </button>
      ) : (
        <article className={'leadText ' + d.kind}>
          {d.kind === 'plan' && (
            <>
              <UserMessage turn={t} memory={memory} actions={actions} />
              <div className="meta">
                <PickerIcon id={t.provider} />
                <strong>{names[t.provider]}</strong>
                <small>{statuses[status]}</small>
              </div>
            </>
          )}
          {t.reply ? (
            <Prose text={t.reply} />
          ) : (
            status === 'running' && <small>{tr(d.kind === 'plan' ? 'planningTasks' : 'closingTasks')}</small>
          )}
        </article>
      )}
      {pending && <Decision key={pending.id} item={pending} act={act} />}
      {t.error && !d.reason && <p role="alert">{message(t.error)}</p>}
    </>
  );
}

import type { Mail, Participant } from './index';
export function MailRows({
  turn,
  messages,
  participants,
  child,
  last,
}: {
  turn: Turn;
  messages: Mail[];
  participants: Participant[];
  child: boolean;
  last: boolean;
}) {
  const handle = JSON.parse(turn.detail || '{}').handle || turn.slot || 'direct';
  const title = (h: string) =>
    h === 'lead'
      ? tr('leadLabel')
      : (participants.find((p) => p.graphId === turn.graphId && p.handle === h)?.label ?? h);
  return (
    <>
      {messages.map((m) => {
        if (m.graphId !== turn.graphId) return null;
        if (
          m.kind === 'user_steer' &&
          (child ? m.toHandle === handle : true) &&
          (m.nodeId ? m.nodeId === turn.id : last)
        ) {
          const state = (
            {
              queued: tr('queued'),
              delivered: tr('delivered'),
              handled: tr('handled'),
              expired: tr('expired'),
              failed: tr('failed'),
            } as Record<string, string>
          )[m.status];
          return (
            <div key={m.id} className="mailReceipt" data-state={m.status}>
              <span>{m.body}</span>
              <small>{state}</small>
            </div>
          );
        }
        if (child || m.kind !== 'ask' || (m.nodeId ? m.nodeId !== turn.id : !last)) return null;
        const reply = messages.find((r) => r.replyToId === m.id && r.kind === 'reply');
        return (
          <details key={m.id} className="mailQuestion">
            <summary className="delegation">
              <strong>
                {title(m.fromHandle)} → {title(m.toHandle)}
              </strong>
              <span>
                {tr('askLabel')}：{m.body}
              </span>
              <small>
                {reply ? tr('answered') : tr('blocked')} · {tr('viewWorker')} →
              </small>
            </summary>
            <p>{m.body}</p>
            {reply && <p>{reply.body}</p>}
          </details>
        );
      })}
    </>
  );
}

export function WorkerSession({
  turns,
  state,
  act,
  diff,
}: {
  turns: Turn[];
  state: State;
  act: Act;
  diff: (t: Turn, path: string) => void;
}) {
  const last = turns.at(-1);
  const [text, edit] = useState('');
  const [busy, lock] = useState(false);
  const [error, warn] = useState('');
  const retry = useRef<{ body: string; key: string } | null>(null);
  if (!last) return null;
  const mode = JSON.parse(last.detail || '{}').approvalMode;
  const scope = mode && mode !== 'read-only' ? 'checkCopy' : 'sandboxRead';
  const usage = last.usage && JSON.parse(last.usage);
  const branch = state.trees?.find((t) => t.id === last.worktreeId)?.branch;
  async function send(t: Turn) {
    if (!text.trim() || busy) return;
    const key = retry.current?.body === text ? retry.current.key : crypto.randomUUID();
    retry.current = { body: text, key };
    lock(true);
    warn('');
    try {
      await api('tasks/' + t.graphId + '/steer', { node: t.id, text, idempotencyKey: key });
      retry.current = null;
      edit('');
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <div className="workerStatus">
        <strong>
          {tr(last.roleId === 'review' ? 'review' : last.roleId === 'thinking' ? 'plan' : 'implementation')}
        </strong>
        <span title={branch}>
          {last.writeAccess ? 'Worktree' + (branch ? ' · ' + branch : '') : tr(scope)}
        </span>
        <small>{shortSession(last.sessionId)}</small>
        {usage?.cachedInputTokens != null && usage.inputTokens > 0 && (
          <small>
            {tr('cacheRatio')} {Math.round((100 * usage.cachedInputTokens) / usage.inputTokens)}%
          </small>
        )}
      </div>
      <div className="workerLog">
        {turns.map((t) => (
          <div key={t.id}>
            <Conversation worker turn={t} act={(a, v) => act(a, { ...(v as object), node: t.id })} />
            <div className="workerFiles">
              {state.artifacts
                .filter((a) => a.nodeId === t.id)
                .map((a) => (
                  <button key={a.id} onClick={() => diff(t, a.path)}>
                    {a.path}
                  </button>
                ))}
            </div>
            <MailRows
              turn={t}
              messages={state.messages ?? []}
              participants={state.participants ?? []}
              child
              last={t.id === last.id}
            />
          </div>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
      {isAdmin() && last.writeAccess && last.roleId !== 'review' ? (
        <form
          className="workerSend"
          onSubmit={(e) => {
            e.preventDefault();
            void send(last);
          }}
        >
          <input
            aria-label={tr('workerNote')}
            placeholder={tr('workerNote') + ' ' + names[last.provider]}
            value={text}
            disabled={busy}
            onChange={(e) => edit(e.target.value)}
          />
          <button className="primary" disabled={!text.trim() || busy}>
            {tr('send')}
          </button>
        </form>
      ) : (
        <small>{tr(last.roleId === 'review' ? 'reviewOnce' : scope)}</small>
      )}
    </>
  );
}

// Only routine delegation rows fold. Questions, approvals and errors stay in the stream.
export function TeamProgress({ rows, render }: {
  rows: Turn[];
  render: (t: Turn) => React.ReactNode;
}) {
  const [collapsed, collapse] = useState(false);
  const done = rows.filter((t) => !['pending', 'ready', 'running', 'waiting_approval'].includes(t.status)).length;
  const running = rows.find((t) => t.status === 'running');
  return (
    <section className="teamProgress">
      <button aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
        <Bot size={16} /><strong>{tr('teamProgress')}</strong>
        <small>{done}/{rows.length}</small>
        <span>{running && workerLabel(running) + ' · ' + statuses.running}</span>
        <ChevronDown size={14} />
      </button>
      {rows.map((t) => !collapsed || t.pending || t.error ||
        !['passed', 'done', 'running', 'ready', 'pending'].includes(t.status)
        ? <div className="dispatchRow" key={t.id}>{render(t)}</div> : null)}
    </section>
  );
}
