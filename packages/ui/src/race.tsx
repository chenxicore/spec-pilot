import { preferredJudge } from '../../orchestrator/src/judge';
import { builtins } from '../../core-runtime/src/profiles';
import { ModelChoice, preloadModels } from './model-choice';
import { useEffect, useState } from 'react';
import { Plus, X, GitFork, Users } from 'lucide-react';
import { isAdmin, native, names, statuses, type Turn, type State } from './index';
import { message, tr } from './i18n';
import { Choice } from './choice';
import { PickerIcon } from './picker-icon';
import { ConfirmRemoval } from './capabilities';
import { Conversation, Decision, ReviewReply } from './conversation';
import { Decisions, details } from './flow';
import { Preview, artifactUrl, Prose } from './results';
import { useLive, resource, type Changes } from './live';
import type { ProviderInfo } from './agents';

export type Entry = { provider: string; model?: string };
export { details };
const letter = (t: Turn) => t.slot!.slice(-1).toUpperCase();
export const title = (t: Turn) => tr('raceOption') + ' ' + letter(t) + ' · ' + names[t.provider];
export const entrants = (batch: Turn[]) =>
  batch.filter((t) => details(t).race === 'candidate').sort((a, b) => a.slot!.localeCompare(b.slot!));
// Only a hint for the composer. The host rechecks every checkout under the write lock.
export function canFollowRace(batch: Turn[], entries: Turn[]) {
  return entries.length > 0 &&
    entries.every((n) => !!n.worktreeId && details(n).files === 0) &&
    batch.every((n) => !n.pending && !['ready', 'pending', 'running', 'waiting_approval'].includes(n.status));
}
export function RacePicker({
  agents,
  value,
  change,
  menu,
  discussion = false,
}: {
  agents: ProviderInfo[];
  value: Entry[];
  discussion?: boolean;
  change: (entries?: Entry[]) => void;
  menu: (open: boolean) => void;
}) {
  return (
    <div className="racePicker">
      <div className="raceToolbar">
        {discussion ? <Users size={14} /> : <GitFork size={14} />}
        <b>{tr(discussion ? 'discussTitle' : 'raceTitle')}</b>
        <small>{value.length}/3</small>
        {value.length < 3 && (
          <button
            disabled={!agents.length}
            onClick={() => {
              const next = agents.find((p) => !value.some((entry) => entry.provider === p.id)) ?? agents[0];
              change([...value, { provider: next.id }]);
            }}
          >
            <Plus size={14} />
            {tr(discussion ? 'discussAdd' : 'raceThird')}
          </button>
        )}
        <button onClick={() => change()}>{tr(discussion ? 'discussExit' : 'raceExit')}</button>
      </div>
      {value.map(({ provider, model }, i) => {
        const update = (entry: Entry) => change(value.map((old, j) => (j === i ? entry : old)));
        const mark = 'ABC'[i];
        return (
          <div key={mark} className="raceSeat">
            <b>{mark}</b>
            <SeatFields agents={agents} value={{provider, model}} menu={menu} update={update}
              label={tr(discussion ? 'discussPick' : 'racePick') + ' ' + mark}
              modelLabel={tr(discussion ? 'discussModel' : 'raceModel') + ' ' + mark} />
            {i === 2 && (
              <button aria-label={tr('delete') + ' C'} onClick={() => change(value.slice(0, 2))}>
                <X />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function SeatFields({ agents, value: { provider, model }, label, modelLabel, update, menu }: {
  agents: ProviderInfo[];
  value: Entry;
  label: string;
  modelLabel: string;
  update: (seat: Entry) => void;
  menu: (open: boolean) => void;
}) {
  return (
    <>
      <Choice
        label={label}
        value={provider}
        onOpenChange={menu}
        optionIcon={(id) => <PickerIcon id={id} />}
        options={agents.map((p) => [p.id, p.name])}
        change={(id) => {
          if (id === provider) return;
          update({ provider: id });
          if (agents.find((p) => p.id === id)?.matrix.modelSelection) preloadModels(id);
        }}
      />
      {agents.find((p) => p.id === provider)?.matrix.modelSelection && (
        <ModelChoice
          provider={provider}
          model={model}
          label={modelLabel}
          change={(model) => update({ provider, model })}
          onOpen={menu}
        />
      )}
    </>
  );
}
type Action = (name: string, body: object) => void | Promise<'needsConfirmation' | undefined>;
type Controls = { act: Action; disabled: boolean };
function Adopt({ turn: t, act, disabled, panel = false }: Controls & { turn: Turn; panel?: boolean }) {
  const d = details(t);
  if (d.raceResult) return <small>{tr(d.raceResult === 'adopted' ? 'raceWinner' : 'raceLost')}</small>;
  if (!isAdmin() || !['done', 'passed'].includes(t.status) || !d.files) return null;
  const value = { nodeId: t.id, worktreeId: t.worktreeId, approved: t.checkpoint };
  const label = panel ? tr('raceSelected') + letter(t) + tr('raceMerge') : tr('raceAdopt');
  const adopt = () => act('adopt', { ...value, confirmed: true });
  if (d.high)
    return d.evidence === 'reviewed' ? (
      <ConfirmRemoval disabled={disabled} label={label} confirm={tr('raceRiskConfirm')} remove={adopt} />
    ) : (
      <button title={tr('raceRisk')} disabled={disabled} onClick={() => act('raceReview', value)}>
        {tr('raceAudit')}
      </button>
    );
  return (
    <button className="adopt" disabled={disabled} onClick={adopt}>
      {label}
    </button>
  );
}
export function RaceCard({
  batch,
  state,
  act,
  disabled,
  open,
  agents,
  selected,
  menu,
}: Controls & {
  batch: Turn[];
  state: State;
  open: (t: Turn) => void;
  agents: ProviderInfo[];
  selected?: string;
  menu: (v: boolean) => void;
}) {
  const entries = entrants(batch),
    first = entries[0],
    id = details(first).batch;
  const done = !!details(first).raceResult;
  const [judge, choose] = useState('');
  const judges = agents.filter((a) => a.matrix.readOnly);
  const eligible = builtins.filter((id) => judges.some((a) => a.id === id));
  const policy = state.graphs.find((g) => g.id === first.graphId)?.policy;
  const fallback = policy && JSON.parse(policy).review?.provider;
  const preferred = preferredJudge(eligible, entries, fallback);
  const available = (id: string) => judges.some((a) => a.id === id && a.selectable);
  const selectedJudge = available(judge) ? judge : undefined;
  const currentJudge = selectedJudge ?? preferred;
  const running = batch.some((t) => ['running', 'ready', 'pending'].includes(t.status));
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const waiting = batch.some((t) => t.status === 'waiting_approval');
  const locked = disabled || running || waiting;
  const successes = entries.filter((t) => ['passed', 'done'].includes(t.status));
  const settled = entries.every((t) => !['pending', 'ready', 'running', 'waiting_approval'].includes(t.status));
  const discardOnly = settled && !successes.length;
  const textOnly = settled && successes.length > 0 && successes.every((t) => details(t).files === 0);
  const ended = done && (textOnly || discardOnly);
  const [dirty, requireDiscard] = useState(false);
  const pendingCleanup = details(batch.at(-1)!).raceCleanupPending;
  const finish = async () => {
    const result = await act('discardAll', { batch: id, confirmed: true, emptyOnly: true });
    if (result === 'needsConfirmation') requireDiscard(true);
  };
  return (
    <article className="turn raceCard" data-ended={done}>
      <div className="userMessage">
        <div className="user">{first.prompt}</div>
      </div>
      <div className="raceHeading">
        <b>{tr(ended ? 'raceEnded' : running || waiting ? 'raceTitle' : 'raceDone')}</b>
        {!done && !discardOnly && !textOnly && <small>{tr('raceOpen')}</small>}
      </div>
      {batch.some((n) => details(n).tokenWarning) && <small>{tr('tokenWarningThresholdExceeded')}</small>}
      <div className="raceList">
        {entries.map((t) => {
          const d = details(t),
            changed = successes.includes(t) && d.files > 0,
            tree = state.trees?.find((w) => w.id === t.worktreeId);
          return (
            <div className="raceRow" key={t.id} data-active={selected === t.slot}>
              <button className="raceOpen" disabled={done} onClick={() => open(t)}>
                <b>{letter(t)}</b>
                <span>
                  <strong>{names[t.provider]}</strong> {d.model}{' '}
                  {changed && (
                    <em data-reviewed={d.evidence === 'reviewed'}>
                      {tr(d.evidence === 'reviewed' ? 'reviewed' : 'unreviewed')}
                    </em>
                  )}
                  <small>
                    {t.status === 'pending' ? tr('queued') : statuses[t.status]}
                    {d.started
                      ? ' · ' + Math.max(0, Math.round(((d.ended ?? now) - d.started) / 1000)) + 's'
                      : ''}{' '}
                    {changed && <>· {d.files ?? 0} {tr('raceFiles')}</>}
                    {tree?.previewRunning && tree.port ? ' · ' + tr('racePort') + ' ' + tree.port : ''}
                  </small>
                  {t.error && <small role="alert">{message(t.error)}</small>}
                </span>
              </button>
              {running && ['pending', 'running', 'ready'].includes(t.status) && (
                <button disabled={disabled} onClick={() => act('cancelCandidate', { nodeId: t.id })}>
                  {tr('stop')}
                </button>
              )}
              {!textOnly && !discardOnly && <Adopt disabled={locked} turn={t} act={act} />}
              {textOnly && t.reply && (
                <div className="raceAnswer">
                  <Prose text={t.reply} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!done && (
        <div className="raceActions" data-discard-only={discardOnly}>
          {!discardOnly && (
            <>
              {!textOnly ? <small>{tr('raceNote')}</small> : !running && !waiting && !dirty && !pendingCleanup && (
                <small>{tr(canFollowRace(batch, entries) ? 'raceTextNote' : 'racePending')}</small>
              )}
              {currentJudge && (
                <div className="judgeSplit">
                  <button
                    className="judgeRun"
                    disabled={locked || !successes.length || !available(currentJudge)}
                    onClick={() => act('compareReview', { batch: id, provider: selectedJudge })}
                  >
                    <PickerIcon id={currentJudge} />
                    {tr(textOnly ? 'raceSynthesize' : 'raceCompare').replace('{name}', names[currentJudge])}
                  </button>
                  <Choice
                    split
                    label={tr('raceChooseJudge')}
                    onOpenChange={menu}
                    disabled={locked}
                    value={currentJudge}
                    change={choose}
                    options={eligible.map((id) => [id, names[id]])}
                    optionIcon={(id) => <PickerIcon id={id} />}
                    unavailable={(id) => !available(id)}
                    hint={(id) => tr(id === preferred ? 'raceRecommended' : 'raceIndependent')}
                  />
                </div>
              )}
            </>
          )}
          {(dirty || pendingCleanup) && <small role="alert">{tr('raceDirty')}</small>}
          {!isAdmin() ? null : (textOnly || discardOnly) && !dirty ? (
            <button className={discardOnly ? 'skillDanger' : undefined} disabled={locked} onClick={finish}>
              {tr(discardOnly ? 'raceCleanup' : 'raceFinish')}
            </button>
          ) : (
            <ConfirmRemoval
              label={tr('raceDiscard')}
              confirm={tr('raceConfirm')}
              disabled={locked}
              remove={() => act('discardAll', { batch: id, confirmed: true })}
            />
          )}
        </div>
      )}
      {batch.map((t) => (
        <div key={t.id}>
          {details(t).race !== 'candidate' && (
            <section className="raceReport">
              <b className="meta liveAgent">
                <PickerIcon id={t.provider} />
                {tr(details(t).race === 'audit' ? 'raceAudit' : textOnly ? 'raceSynthesis' : 'raceJudge')} · {names[t.provider]} ·{' '}
                {statuses[t.status]}
              </b>
              <ReviewReply turn={t} />
              {t.error && !details(t).reason && <p role="alert">{message(t.error)}</p>}
            </section>
          )}
          {t.pending && (
            <Decision item={JSON.parse(t.pending)} act={(a, v) => act(a, { ...(v as object), node: t.id })} />
          )}
          {isAdmin() && t.status === 'waiting_approval' && (
            <Decisions turn={t} providers={agents.filter((a) => a.selectable)} act={act} selected={false} />
          )}
        </div>
      ))}
    </article>
  );
}
export function raceViews(files: number, preview: boolean, startable: boolean) {
  if (!files && !preview) return ['raceSession'] as const;
  return preview || startable
    ? (['raceSession', 'changes', 'preview'] as const)
    : (['raceSession', 'changes'] as const);
}

export function RacePanel({
  turn: t,
  state,
  space,
  act,
  disabled,
  suspended,
  tab,
  service,
  canStart,
  maximized,
  send,
}: Controls & {
  turn: Turn;
  state: State;
  space: string;
  suspended: boolean;
  tab: string;
  service?: string;
  canStart: boolean;
  maximized: boolean;
  send: (s: string, f?: File) => void;
}) {
  const [chosenView, select] = useState<string>();
  const files = details(t).files ?? 0;
  const [path, setPath] = useState('');
  const html = state.artifacts
    .filter((a) => a.nodeId === t.id && a.kind === 'html')
    .map((a) => ({ ...a, space }));
  const page = html.find((a) => a.path === path) ?? html.find((a) => a.path === 'index.html') ?? html[0];
  const url = !native('nativePreview') ? '' : service ?? (page ? artifactUrl(page) : '');
  const startable = native('nativePreview') && canStart && !!t.worktreeId && ['done', 'passed'].includes(t.status);
  const views = raceViews(files, !!url, startable);
  const view = views.find((k) => k === chosenView) ?? (url ? 'preview' : 'raceSession');
  const changes = useLive<Changes>(
    view === 'changes' && t.worktreeId ? resource(space, 'diff', t.worktreeId) : '',
    2000,
    suspended,
  );
  return (
    <>
      {views.length > 1 && (
        <div className="raceTools">
          <div>
            {views.map((k) => (
              <button key={k} aria-pressed={view === k} onClick={() => select(k)}>
                {tr(k)}
                {k === 'changes' ? ' (' + files + ')' : ''}
              </button>
            ))}
          </div>
          <Adopt turn={t} disabled={disabled} act={act} panel />
        </div>
      )}
      {view === 'preview' && startable && !service && (
        <button disabled={disabled} onClick={() => act('preview', { node: t.id, tree: t.worktreeId })}>
          {tr('raceService')}
        </button>
      )}
      {view === 'preview' &&
        (url ? (
          <Preview
            locked
            id={tab}
            full={false}
            toggleComposer={() => {}}
            maximized={maximized}
            url={url}
            items={service ? [] : html}
            suspended={suspended}
            choose={(v) => setPath(html.find((a) => artifactUrl(a) === v)?.path ?? '')}
            send={send}
          />
        ) : (
          <div className="raceEmpty">{tr('raceEmpty')}</div>
        ))}
      {view === 'changes' && (
        <div className="workerLog raceChanges">
          {changes.error && <p role="alert">{changes.error}</p>}
          {changes.data?.files.map((f) => (
            <section key={f.path}>
              <b>{f.path}</b>
              <pre>
                {f.diff.split('\n').map((line, i) => (
                  <span key={i} data-op={line[0]}>
                    {line + '\n'}
                  </span>
                ))}
              </pre>
            </section>
          ))}
        </div>
      )}
      {view === 'raceSession' && (
        <div className="workerLog raceConversation">
          <Conversation turn={t} act={(a, v) => act(a, { ...(v as object), node: t.id })} />
        </div>
      )}
    </>
  );
}
