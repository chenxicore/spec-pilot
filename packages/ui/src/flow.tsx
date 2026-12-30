import { isBuiltin } from '../../core-runtime/src/profiles';
import { RemoteAccess } from './remote-access';
import { HostPanel } from './hosts';
import { Webhooks } from './host';
import { resource, useLive, type Changes } from './live';
import { Agents, type ProviderInfo } from './agents';
import {
  Settings2,
  Server,
  Bot,
  Users,
  Brain,
  Blocks,
  Plug,
  Keyboard,
  ArrowLeft,
  ListChecks,
  CodeXml,
  ShieldCheck,
  GitBranch,
  ChevronDown,
  X,
} from 'lucide-react';
import { tr } from './i18n';
import { Skills, Mcp, ConfirmRemoval, skillSourceLabel, type Skill } from './capabilities';
import { Choice } from './choice';
import { PermissionChoice } from './permission';
import type { Preferences, AppUpdateInfo } from '../../desktop/src/index';
import { useState, useEffect, useRef } from 'react';
import { native, api, names, statuses, type Turn, type State } from './index';
import type { Rules } from '../../orchestrator/src/policy';
import type { TaskAnchor } from '../../orchestrator/src/memory';
const roles = {
  get execution() {
    return tr('implementation');
  },
  get thinking() {
    return tr('plan');
  },
  get review() {
    return tr('review');
  },
};
export function details(t: Turn) {
  return JSON.parse(t.detail || '{}');
}
type Act = (action: string, body: object) => void;
export function Rail({
  nodes,
  selected,
  select,
}: {
  nodes: Turn[];
  selected: string;
  select: (id: string) => void;
}) {
  const batch = nodes.filter((n) => details(n).batch === details(nodes.at(-1)!).batch);
  if (details(nodes.at(-1)!).kind || batch.length < 2) return null;
  let total = 0,
    input = 0,
    cache = 0;
  for (const n of nodes) {
    if (!n.usage) continue;
    const u = JSON.parse(n.usage);
    total += u.inputTokens + u.outputTokens;
    input += u.inputTokens;
    cache += u.cachedInputTokens ?? 0;
  }
  return (
    <div className="rail">
      {batch.map((n, i) => (
        <button key={n.id} aria-pressed={selected === n.id} onClick={() => select(n.id)}>
          {i + 1} {roles[n.roleId!]} · {statuses[n.status]}
        </button>
      ))}
      <small>
        {nodes.every((n) => n.usage) ? total.toLocaleString() : tr('noUsage')} {tr('tokensCached')}
        {nodes.every((n) => n.usage && JSON.parse(n.usage).cachedInputTokens != null)
          ? `${input ? Math.round((100 * cache) / input) : 0}%`
          : tr('noUsage')}
      </small>
    </div>
  );
}
export function Decisions({
  turn: t,
  act,
  selected,
  providers,
}: {
  turn: Turn;
  act: Act;
  selected: boolean;
  providers: ProviderInfo[];
}) {
  const d = details(t);
  const worker = d.kind === 'worker';
  const replacements = providers.filter(p => p.id !== t.provider && p.enabled && p.selectable &&
    p.runMode !== 'cli' && (worker
      ? isBuiltin(p.id) && p.executable && p.matrix[t.writeAccess ? 'workspaceWrite' : 'readOnly']
      : !d.kind && (isBuiltin(p.id) || d.orchestrationMode === 'direct')));
  const switcher = !(worker && t.status === 'cancelled') && replacements.length > 0 && (
    <Choice
      label={tr(worker ? 'takeover' : 'switchAgent')}
      value=""
      change={provider => act('switchNodeProvider', { node: t.id, provider })}
      options={replacements.map(p => [p.id, p.name])}
    />
  );
  if (t.status === 'waiting_approval' && (d.reason === 'blocked' || d.verdict === 'PLAN_INVALID'))
    return (
      <div className="decision">
        <strong>{tr(d.reason === 'blocked' ? 'reviewBlocked' : 'reviewPlan')}</strong>
        <button className="primary" onClick={() => act('retryNode', { node: t.id })}>{tr('recheck')}</button>
        {worker && switcher}
        <button onClick={() => act('cancel', {})}>{tr('cancel')}</button>
      </div>
    );
  const reason: Record<string, string> = {
    scope: tr('changesExceedScopeCheckTheFiles'),
    plan: tr('approveThePlanToContinue'),
    tokens: tr('tokenWarningThresholdExceeded'),
    risk: tr('highRiskChangesReviewedCheckThe'),
    auth_expired: tr('signInExpired'),
    rate_limit: tr('rateLimited'),
  };
  const failed =
    t.status === 'failed' ||
    (t.status === 'cancelled' && d.mandatory) ||
    ['auth_expired', 'rate_limit'].includes(d.reason);
  if (!selected && !failed && t.status !== 'waiting_approval') return null;
  const action = (name: string) => act(name, { node: t.id });
  return (
    <div className="decision">
      {d.reason && <strong>{reason[d.reason]}</strong>}
      {t.status === 'waiting_approval' && !failed && (
        <button className="primary" onClick={() => action('approve')}>
          {tr('continue')}
        </button>
      )}
      {failed && (
        <>
          <button onClick={() => action('retryNode')}>{tr('retry')}</button>
          {switcher}
        </>
      )}
      {selected && (
        <>
          {['failed', 'pending'].includes(t.status) && !d.mandatory && !d.high && (
            <button onClick={() => action('skip')}>{tr('skip')}</button>
          )}
          {['done', 'passed'].includes(t.status) && (
            <>
              {d.restore?.after && <button onClick={() => action('revert')}>{tr('revertOnly')}</button>}
              <button onClick={() => action('rerun')}>{tr('runAgain')}</button>
              <button onClick={() => action('review')}>{tr('addReview')}</button>
              {t.worktreeId && t.checkpoint && (
                <button onClick={() => action('rollback')}>{tr('rollBackHere')}</button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
function DiscardBranch({ discard }: { discard: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <button onClick={() => setConfirming(true)}>{tr('discard')}</button>;
  return (
    <>
      <span role="status">{tr('discardThisBranchAndItsChanges')}</span>
      <button onClick={() => setConfirming(false)}>{tr('cancel')}</button>
      <button
        onClick={() => {
          setConfirming(false);
          discard();
        }}
      >
        {tr('confirmDiscard')}
      </button>
    </>
  );
}
function BranchCount({ space, id }: { space: string; id: string }) {
  const { data } = useLive<Changes>(resource(space, 'diff', id), 5000);
  return data ? (
    <>
      {' '}
      +{data.files.length}
      {data.truncated ? '…' : ''}
    </>
  ) : null;
}
export function Branches({
  state,
  gid,
  act,
  closingTree,
}: {
  state: State;
  gid: string;
  act: Act;
  closingTree?: string;
}) {
  return (
    <>
      {state.trees
        ?.filter((t) => t.graphId === gid)
        .map((t) => {
          const n = state.nodes.filter((n) => n.worktreeId === t.id).at(-1);
          if (!n) return null;
          const action = (a: string) => act(a, { node: n.id, tree: t.id, approved: n.checkpoint });
          return (
            <details
              key={t.id}
              className="branch decision"
              onBlur={(e) => {
                if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
                  e.currentTarget.open = false;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.currentTarget.open = false;
                  e.stopPropagation();
                }
              }}
            >
              <summary aria-label={tr('branchMenu')} title={t.branch}>
                <GitBranch />
                <small>
                  {t.branch.split('/').at(-1)?.slice(0, 7)}
                  {t.id !== closingTree && (
                    <BranchCount space={state.graphs.find((g) => g.id === gid)!.workspaceId} id={t.id} />
                  )}
                </small>
                <ChevronDown />
              </summary>
              <div className="branchActions">
                {t.conflicts ? (
                  <>
                    <pre>{JSON.parse(t.conflicts).join('\n')}</pre>
                    <button onClick={() => action('resolve')}>{tr('resolveInOriginalSession')}</button>
                  </>
                ) : (
                  <button
                    disabled={state.graphs.find((g) => g.id === gid)?.status !== 'done'}
                    onClick={() => action('merge')}
                  >
                    {tr('mergeToMain')}
                  </button>
                )}
                <button
                  title={tr('previewCommand')}
                  disabled={!JSON.parse(state.graphs.find((g) => g.id === gid)?.policy || '{}').preview}
                  onClick={() => action('preview')}
                >
                  {tr('startPreview')}
                </button>
                <DiscardBranch
                  key={n.id + ':' + n.checkpoint + ':' + n.status}
                  discard={() => action('discard')}
                />
              </div>
            </details>
          );
        })}
    </>
  );
}
export function groups() {
  return {
    general: tr('general'),
    remote: tr('remote'),
    agents: tr('agentsPage'),
    playbooks: tr('books'),
    roles: tr('orchestration'),
    skills: 'Skills',
    mcp: 'MCP',
    ...(native() ? { shortcuts: tr('shortcuts') } : {}),
  };
}
export function shortcuts() {
  return [
    [tr('palette'), '⌘ K'],
    [tr('settings'), '⌘ ,'],
    [tr('newChat'), '⌘ N'],
    [tr('sidebar'), '⌘ B'],
    [tr('toggleShell'), '⌘ J'],
    [tr('switchAgentMenu'), '⌘ ⇧ M'],
    [tr('close'), 'Esc'],
    [tr('toggleRight'), '⌘ \\'],
  ];
}
import { MemoryCards, type ProjectMemoryUI } from './project-memory';
// Queue writes across quick close/reopen cycles. Only explicit edits schedule writes.
let pendingSettings = Promise.resolve();
export function settingsWriter(
  post: (path: string, body: object) => Promise<unknown>,
  notify: (saving: boolean, problem?: string) => void,
) {
  const dirty = new Map<string, object>(),
    errors = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout>,
    revision = 0;
  function flush() {
    clearTimeout(timer);
    if (!dirty.size) return pendingSettings;
    const edits = [...dirty];
    dirty.clear();
    const id = revision;
    pendingSettings = pendingSettings.then(async () => {
      for (const [path, body] of edits) {
        try {
          await post(path, body);
          errors.delete(path);
        } catch (e) {
          errors.set(path, (e as Error).message);
        }
      }
      if (id === revision) notify(false, [...errors.values()].join(' · '));
    });
    return pendingSettings;
  }
  function schedule(path: string, body: object) {
    revision++;
    dirty.set(path, body);
    notify(true);
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  }
  return { schedule, flush };
}
import { Playbooks, type BookProps } from './playbooks';
export function Settings({
  launch,
  books,
  report,
  memory,
  data,
  agents,
  space,
  graph,
  close,
  initialTab,
  prefs,
  prefer,
  appVersion,
  appUpdate,
  onAppUpdate,
  items,
  refresh,
}: {
  launch?: (id: string) => void;
  books: BookProps;
  report: (e: Error) => void;
  memory: ProjectMemoryUI;
  data: ProviderInfo[];
  agents: (data: ProviderInfo[]) => void;
  items: Skill[];
  refresh: () => Promise<void>;
  initialTab: string;
  prefs: Preferences;
  prefer: (v: Partial<Preferences>) => void;
  appVersion?: string;
  appUpdate?: AppUpdateInfo | null;
  onAppUpdate?: (info: AppUpdateInfo) => void;
  space: string;
  graph: string;
  close: () => void;
}) {
  const [tab, switchTab] = useState(initialTab);
  const [rules, loadRules] = useState<Rules>(),
    [anchor, loadAnchor] = useState<TaskAnchor>(),
    [warn, error] = useState(''),
    [note, write] = useState('');
  const [saving, lock] = useState(false);
  const [appending, append] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateNotice, setUpdateNotice] = useState('');
  const [updateError, setUpdateError] = useState('');
  const [updateState, setUpdateState] = useState<AppUpdateInfo | null>(appUpdate ?? null);
  useEffect(() => {
    if (appUpdate) setUpdateState(appUpdate);
  }, [appUpdate]);
  async function checkSoftwareUpdate() {
    if (!window.desktop || updateChecking || updateInstalling) return;
    setUpdateChecking(true);
    setUpdateError('');
    setUpdateNotice('');
    try {
      const info = await window.desktop.checkAppUpdate();
      setUpdateState(info);
      onAppUpdate?.(info);
      setUpdateNotice(
        info.updateAvailable
          ? tr('appUpdateAvailable').replace('{v}', info.latestVersion)
          : tr('appUpToDate'),
      );
    } catch (e) {
      setUpdateError((e as Error).message || String(e));
    } finally {
      setUpdateChecking(false);
    }
  }
  async function installSoftwareUpdate() {
    if (!window.desktop || !updateState?.updateAvailable || updateInstalling) return;
    setUpdateInstalling(true);
    setUpdateError('');
    setUpdateNotice(tr('appUpdating'));
    try {
      const res = await window.desktop.installAppUpdate(updateState.latestVersion);
      const key =
        res.action === 'dmg'
          ? 'appUpdateOpenedDmg'
          : res.action === 'installer'
            ? 'appUpdateStartedInstaller'
            : 'appUpdateOpenedRelease';
      setUpdateNotice(tr(key).replace('{v}', res.version));
    } catch (e) {
      setUpdateError((e as Error).message || String(e));
      setUpdateNotice('');
    } finally {
      setUpdateInstalling(false);
    }
  }
  const mounted = useRef(true);
  const fail = (e: Error) => (mounted.current ? error(e.message) : report(e));
  const [{ schedule, flush }] = useState(() =>
    settingsWriter(api, (busy, problem) => {
      if (!mounted.current) {
        if (problem) report(Error(problem));
        return;
      }
      error(problem ?? '');
      lock(busy);
    }),
  );
  function set(value: Rules) {
    loadRules(value);
    schedule('settings/' + space, value);
  }
  function edit(value: TaskAnchor | null) {
    loadAnchor(value ?? undefined);
    schedule('anchor/' + graph, { anchor: value });
  }
  useEffect(() => {
    mounted.current = true;
    if (space)
      void pendingSettings
        .then(async () => {
          if (!mounted.current) return;
          await Promise.all([
            api<Rules>('settings/' + space).then(loadRules),
            graph && api<TaskAnchor>('anchor/' + graph).then(loadAnchor),
          ]);
        })
        .catch(fail);
    return () => {
      mounted.current = false;
      flush();
    };
  }, [space, graph]);
  return (
    <section className="sheet" aria-label={tr('settings')}>
      <div className="settingsSide">
        <button className="backToApp" onClick={close} aria-label={tr('backToApp')}>
          <ArrowLeft />
          {tr('backToApp')}
          {native() && <kbd className="end">Esc</kbd>}
        </button>
        <div className="groups" role="navigation" aria-label={tr('settings')}>
          <div className="groupStrip">
            {Object.entries(groups()).map(([id, name], i) => {
              const Icon = [Settings2, Server, Bot, Users, Brain, Blocks, Plug, Keyboard][i];
              return (
                <button key={id} data-group={id} aria-pressed={tab === id} onClick={() => switchTab(id)}>
                  <Icon size={15} strokeWidth={1.5} />
                  {name}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="settingsBody" data-group={tab}>
        {tab === 'agents' ? (
          <Agents launch={launch} data={data} update={agents} writer={settingsWriter} report={report} />
        ) : tab === 'skills' ? (
          <Skills items={items} refresh={refresh} />
        ) : tab === 'mcp' ? (
          <Mcp key={space} space={space} />
        ) : tab === 'playbooks' ? (
          <Playbooks {...books} agents={data} report={report} writer={settingsWriter}
            favorites={prefs.favorites ?? []} saveFavorites={(favorites) => prefer({ favorites })} />
        ) : tab === 'roles' ? (
          renderRoles()
        ) : (
          <>
            <header>
              <strong>{groups()[tab as keyof ReturnType<typeof groups>]}</strong>
            </header>
            <div className="settingsScroll" key={tab}>
              <div className="settingsContent">
                {tab === 'remote' && window.desktop && <HostPanel />}
                {tab === 'remote' && (native() ? <RemoteAccess /> : <Webhooks />)}
                {tab === 'shortcuts' && (
                  <section className="prefCard">
                    {shortcuts().map(([label, key]) => (
                      <div key={label} className="keyRow">
                        {label}
                        <kbd>{navigator.platform.includes('Mac') ? key : key.replace('⌘', 'Ctrl')}</kbd>
                      </div>
                    ))}
                  </section>
                )}
                {tab === 'general' && (
                  <section className="prefCard">
                    <label>
                      {tr('theme')}
                      <Choice
                        label={tr('theme')}
                        options={[
                          ['system', tr('system')],
                          ['light', tr('light')],
                          ['dark', tr('dark')],
                        ]}
                        value={prefs.theme}
                        change={(theme) => prefer({ theme: theme as Preferences['theme'] })}
                      />
                    </label>
                    <label>
                      {tr('language')}
                      <Choice
                        label={tr('language')}
                        value={prefs.language}
                        options={[
                          ['zh-CN', tr('chinese')],
                          ['en-US', 'English'],
                        ]}
                        change={(language) => prefer({ language: language as Preferences['language'] })}
                      />
                    </label>
                    {native() && <label>
                      {tr('externalEditor')}
                      <Choice
                        label={tr('externalEditor')}
                        value={prefs.editor}
                        change={(v) => prefer({ editor: v as Preferences['editor'] })}
                        options={[
                          ['auto', tr('auto')],
                          ['antigravity', 'Antigravity'],
                          ['cursor', 'Cursor'],
                          ['code', 'VS Code'],
                        ]}
                      />
                    </label>}
                    <label>
                      {tr('sendKey')}
                      <Choice
                        label={tr('sendKey')}
                        value={prefs.sendKey}
                        change={(v) => prefer({ sendKey: v as Preferences['sendKey'] })}
                        options={[
                          ['enter', 'Enter'],
                          ['mod', '⌘ / Ctrl + Enter'],
                        ]}
                      />
                    </label>
                    {native() && <label>
                      {tr('closeMode')}
                      <Choice
                        label={tr('closeMode')}
                        value={prefs.closeMode}
                        change={(v) => prefer({ closeMode: v as Preferences['closeMode'] })}
                        options={[
                          ['tray', tr('toTray')],
                          ['quit', tr('quit')],
                        ]}
                      />
                    </label>}
                  </section>
                )}
                {tab === 'general' && window.desktop && (
                  <section className="updateCard" aria-label={tr('appUpdate')}>
                    <div className="updateHead">
                      <div>
                        <strong>{tr('appUpdate')}</strong>
                        <small>
                          {tr('appCurrentVersion')} · v{updateState?.currentVersion ?? appVersion ?? '0.1.0'}
                        </small>
                      </div>
                      <div className="updateActions">
                        <button
                          disabled={updateChecking || updateInstalling}
                          onClick={() => void checkSoftwareUpdate()}
                        >
                          {tr(updateChecking ? 'appCheckingUpdate' : 'appCheckUpdate')}
                        </button>
                        {updateState?.updateAvailable && updateState.canDownload && (
                          <button
                            className="primary"
                            disabled={updateChecking || updateInstalling}
                            onClick={() => void installSoftwareUpdate()}
                          >
                            {tr(updateInstalling ? 'appUpdating' : 'appUpdateDownload')}
                          </button>
                        )}
                        {updateState?.updateAvailable && (
                          <button
                            disabled={updateInstalling}
                            onClick={() => void window.desktop?.openReleasePage(updateState.latestVersion)}
                          >
                            {tr('appUpdateReleaseNotes')}
                          </button>
                        )}
                      </div>
                    </div>
                    {updateNotice && <p className="updateStatus" role="status">{updateNotice}</p>}
                    {updateError && <p className="updateError" role="alert">{updateError}</p>}
                  </section>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );

  function renderRoles() {
    return (
      <>
        <header className="skillHeader">
          <div className="skillIntro">
            <strong>{tr('orchestration')}</strong>
          </div>
          {rules && !warn && (
            <small className="autoSave" role="status">
              {saving ? tr('autoSaving') : '● ' + tr('autoSaved')}
            </small>
          )}
        </header>
        {warn && (
          <div role="alert" className="roleError">
            {warn}
          </div>
        )}
        <div className="settingsScroll" key="roles">
          <div className="settingsContent library rolesForm" onBlur={flush}>
            {!space && <section className="prefCard skillEmpty">{tr('workspaceRequired')}</section>}
            {space && <MemoryCards memory={memory} />}
            {space && rules && (
              <>
                <section className="prefCard safetyCard">
                  <h3>{tr('safetyChecks')}</h3>
                  <label>
                    {tr('additionalGlob')}
                    <input
                      value={rules.riskPaths.join(',')}
                      onChange={(e) =>
                        set({ ...rules, riskPaths: e.target.value ? e.target.value.split(',') : [] })
                      }
                    />
                  </label>
                  <small>{tr('authBillingMigrationsSecurityAndMatching')}</small>
                  <label>
                    {tr('localVerification')}
                    <Choice
                      label={tr('localVerification')}
                      value={rules.verify}
                      change={(p) => set({ ...rules, verify: p as Rules['verify'] })}
                      options={[
                        'git diff --check',
                        'node --test',
                        'npm test',
                        'pnpm test',
                        'pnpm run typecheck',
                      ].map((p) => [p, p])}
                    />
                  </label>

                  <div className="switchRow">
                    {tr('manageRoutineWorktreeEdits')}
                    <PermissionChoice
                      label={tr('manageRoutineWorktreeEdits')}
                      value={rules.defaultPermission ?? (rules.managed ? 'managed' : 'workspace-write')}
                      disabled={rules.execution.readOnly}
                      change={(defaultPermission) => set({ ...rules, defaultPermission, managed: defaultPermission === 'managed' })}
                    />
                  </div>
                </section>
                <details className="prefCard advanced">
                  <summary>{tr('advancedRoles')}</summary>
                  <h2>{tr('stageRoles')}</h2>
                  <div className="roleColumns">
                    {(['thinking', 'execution', 'review'] as const).map((k) => {
                      const v = rules[k];
                      const Icon = { thinking: ListChecks, execution: CodeXml, review: ShieldCheck }[k];
                      const change = (field: string, value: unknown) =>
                        set({ ...rules, [k]: { ...v, [field]: value } });
                      return (
                        <section key={k}>
                          <div className="prefTitle">
                            <Icon />
                            <h3>{roles[k]}</h3>
                            <span className="skillBadge">
                              {rules.execution.readOnly || v.readOnly ? tr('readOnly') : tr('taskThread')}
                            </span>
                            {k === 'execution' && (
                              <label className="switchRow">
                                {tr('readOnlyLabel')}
                                <input
                                  type="checkbox"
                                  checked={v.readOnly}
                                  onChange={(e) => change('readOnly', e.target.checked)}
                                />
                              </label>
                            )}
                          </div>
                          <div className="roleGrid">
                            <label>
                              Agent
                              <Choice
                                label="Agent"
                                value={v.provider ?? ''}
                                change={(p) => change('provider', p || undefined)}
                                options={[
                                  ['', tr('inheritFromTask')],
                                  ...data
                                    .filter((p) => p.driver !== 'cli' && !p.id.startsWith('local-'))
                                    .map((p): [string, string] => [p.id, p.name]),
                                ]}
                              />
                            </label>
                            <label>
                              {tr('roleEffort')}
                              <Choice
                                label={tr('roleEffort')}
                                value={v.effort ?? ''}
                                change={(p) => change('effort', p || undefined)}
                                options={['', 'low', 'medium', 'high'].map((p) => [p, p || tr('default')])}
                              />
                            </label>
                            {(['model', 'prompt'] as const).map((f, i) => (
                              <label key={f}>
                                {[tr('defaultModel'), tr('extraPrompt')][i]}
                                <input
                                  value={v[f] ?? ''}
                                  onChange={(e) =>
                                    change(f, e.target.value || (f === 'model' ? undefined : ''))
                                  }
                                />
                              </label>
                            ))}
                          </div>
                          <div className="roleSkills">
                            <Choice
                              label={tr('bindSkill')}
                              value=""
                              options={items
                                .filter((s) => s.enabled)
                                .map((s) => [s.key, s.name + ' · ' + skillSourceLabel(s.source)])}
                              change={(id) =>
                                change(
                                  'skills',
                                  [...new Set([...v.skills.split(',').filter(Boolean), id])].join(','),
                                )
                              }
                            />
                            {v.skills
                              .split(',')
                              .filter(Boolean)
                              .map((id) => (
                                <button
                                  className="skillBadge"
                                  aria-label={
                                    tr('unbindSkill') + ' ' + (items.find((s) => s.key === id)?.name ?? id)
                                  }
                                  key={id}
                                  onClick={() =>
                                    change(
                                      'skills',
                                      v.skills
                                        .split(',')
                                        .filter((k) => k !== id)
                                        .join(','),
                                    )
                                  }
                                >
                                  {items.find((s) => s.key === id)?.name ?? id} <X />
                                </button>
                              ))}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                  <section className="limitsBlock">
                    <h3>{tr('requiredGates')}</h3>
                    <div className="roleGrid limits">
                      {(
                        [
                          'failures',
                          'maxReworkRounds',
                          'maxSteps',
                          'maxDispatches',
                          'maxNodes',
                          'timeout',
                          'tokenLimit',
                        ] as const
                      ).map((k, i) => (
                        <label key={k}>
                          {
                            [
                              tr('escalateAfterFailures'),
                              tr('reworkLimit'),
                              tr('planLimit'),
                              tr('dispatchLimit'),
                              tr('nodeLimit'),
                              tr('timeoutSeconds'),
                              tr('tokenWarning'),
                            ][i]
                          }
                          <input
                            type="number"
                            value={rules[k]}
                            onChange={(e) => set({ ...rules, [k]: Number(e.target.value) })}
                          />
                        </label>
                      ))}
                    </div>
                    <div className="roleGrid">
                      <label>
                        {tr('previewCommand')}
                        <Choice
                          label={tr('previewCommand')}
                          value={rules.preview ?? ''}
                          change={(p) => set({ ...rules, preview: (p as Rules['preview']) || undefined })}
                          options={['', 'pnpm run dev', 'npm run dev'].map((p) => [
                            p,
                            p || tr('notConfigured'),
                          ])}
                        />
                      </label>
                    </div>
                    {(['advisory', 'pausePlan', 'bootstrap'] as const).map((k, i) => (
                      <label key={k} className="switchRow">
                        {[tr('readOnlyRoutingAdvisor'), tr('confirmStandardPlans'), tr('offlineSetup')][i]}
                        <input
                          type="checkbox"
                          checked={rules[k]}
                          onChange={(e) => set({ ...rules, [k]: e.target.checked })}
                        />
                      </label>
                    ))}
                  </section>
                  {space && anchor && (
                    <section>
                      <div className="prefTitle">
                        <h3>{tr('taskAnchorCharactersMax')}</h3>
                        <div className="prefActions">
                          <ConfirmRemoval
                            key={graph}
                            disabled={saving}
                            label={tr('removeAnchor')}
                            confirm={tr('confirmAnchor')}
                            remove={() => {
                              edit(null);
                              flush();
                            }}
                          />
                        </div>
                      </div>
                      <div className="roleGrid">
                        {(['goal', 'lockedDecisions', 'outOfScope', 'exitCriteria'] as const).map((k, i) => (
                          <label key={k}>
                            {
                              [
                                tr('goal'),
                                tr('lockedDecisions'),
                                tr('excludedPathsGlob'),
                                tr('exitCriteria'),
                              ][i]
                            }
                            <textarea
                              value={anchor[k]}
                              onChange={(e) => edit({ ...anchor, [k]: e.target.value })}
                            />
                          </label>
                        ))}
                      </div>
                    </section>
                  )}
                  <section>
                    <h3>{tr('conventions')} · AGENTS.md</h3>
                    <label>
                      {tr('saveAsRepositoryConvention')}
                      <input
                        placeholder={tr('appendToAGENTSMd')}
                        disabled={appending}
                        value={note}
                        onChange={(e) => write(e.target.value)}
                      />
                    </label>
                    <button
                      disabled={appending || !note.trim()}
                      onClick={async () => {
                        append(true);
                        try {
                          await api('conventions/' + space, { name: 'AGENTS.md', text: note });
                          write('');
                        } catch (e) {
                          fail(e as Error);
                        } finally {
                          append(false);
                        }
                      }}
                    >
                      {tr('appendRules')}
                    </button>
                  </section>
                </details>
              </>
            )}
          </div>
        </div>
      </>
    );
  }
}
