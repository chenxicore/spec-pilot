import { ModelChoice } from './model-choice';
import { useState, useEffect } from 'react';
import { ConfirmRemoval } from './capabilities';
import type { Capabilities } from '../../core-runtime/src/profiles';
import {
  RefreshCw,
  Terminal,
  Check,
  Plus,
  ArrowLeft,
  ChevronRight,
  Sparkles,
  Triangle,
  Users,
  Bot,
  Github,
  Hexagon,
  Asterisk,
  Pi,
  Copy,
} from 'lucide-react';
import { tr } from './i18n';
import { Strength, type Effort } from './navigation';
import { api, names, native } from './index';
type Update = {
  id: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  status: string;
  upgradeCommand: string | null;
};
export type ProviderInfo = {
  windowsHost?: boolean;
  loginLinkDenied?: boolean;
  id: string;
  name: string;
  driver: string;
  matrix: Capabilities;
  runMode?: 'chat' | 'cli';
  dual?: boolean;
  command?: string;
  cliArgs?: string[];
  guide?: string;
  install?: string[];
  update?: string[];
  experimental?: boolean;
  custom?: boolean;
  canWrite?: boolean;
  models?: string[];
  envKeys?: string[];
  sha256?: string;
  available: boolean;
  executable: boolean;
  selectable: boolean;
  enabled: boolean;
  auth: 'signedIn' | 'signedOut' | 'unknown';
  path?: string;
  version?: string;
  model?: string;
  effort?: Effort;
  capabilities: { transport: string; resumableSession: boolean; outputFormat: string };
};
type Writer = typeof import('./flow').settingsWriter;
type Job = { argv: string[]; id: string; status: string; log: string; agentId: string };
export function Agents({
  launch,
  data,
  update,
  writer,
  report,
}: {
  launch?: (id: string) => void;
  writer: Writer;
  report: (e: Error) => void;
  data: ProviderInfo[];
  update: (rows: ProviderInfo[]) => void;
}) {
  const [updates, setUpdates] = useState<Update[]>([]),
    [checking, check] = useState(false);
  async function versions() {
    check(true);
    warn('');
    setUpdates([]);
    try {
      setUpdates(await api<Update[]>('providers/updates', { catalog: true }));
    } catch {
      warn(tr('offlineCheck'));
    } finally {
      check(false);
    }
  }
  const [detail, show] = useState(''),
    [query, search] = useState(''),
    [drawer, reveal] = useState(''),
    [job, setJob] = useState<Job>();
  useEffect(() => {
    let active = true;
    void api<{ job: Job | null }>('provider-jobs')
      .then(async ({ job }) => {
        if (!active || !job) return;
        if (job.status === 'running') {
          setJob(job);
          reveal(job.agentId);
        } else update(await api<ProviderInfo[]>('providers'));
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, []);
  const focus = data.find((a) => a.id === detail);
  const running = job?.status === 'running';
  useEffect(() => {
    if (!running) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api<Job>('provider-jobs/' + job.id);
        if (result.status !== 'running') {
          update(await api<ProviderInfo[]>('providers'));
          setUpdates((old) => old.filter((v) => v.id !== result.agentId));
        }
        if (active) setJob(result);
      } catch (e) {
        if (active) {
          warn((e as Error).message);
          setJob(undefined);
        }
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job]);
  const [adding, add] = useState(false);
  const [cli, setCli] = useState(false);
  const editing = focus?.custom ? focus : undefined;
  const [busy, lock] = useState(false),
    [error, warn] = useState(''),
    [saved, mark] = useState('');
  useEffect(() => {
    if (!adding && !detail) return;
    const back = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.repeat &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !document.querySelector('.palette')
      ) {
        e.preventDefault();
        if (!busy) {
          warn('');
          add(false);
          show('');
        }
      }
    };
    document.addEventListener('keydown', back);
    return () => document.removeEventListener('keydown', back);
  }, [adding, busy, detail]);
  async function run(url: string, body: object | undefined, method: string, id = '') {
    if (url === 'providers/probe') setUpdates([]);
    lock(true);
    warn('');
    mark('');
    try {
      update(await api<ProviderInfo[]>(url, body, method));
      mark(id);
      if (url === 'local-agents' || url.startsWith('local-cli')) {
        add(false);
        show('');
        search('');
      }
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }
  if (focus && !editing)
    return (
      <AgentDetails
        key={focus.id}
        a={focus}
        back={() => show('')}
        writer={writer}
        update={update}
        report={report}
      />
    );
  if (adding || editing)
    return (
      <>
        <header className="skillHeader">
          <button
            disabled={busy}
            className="skillBack"
            onClick={() => {
              warn('');
              add(false);
              show('');
            }}
          >
            <ArrowLeft />
            {tr('acpBack')}
          </button>
        </header>
        <div className="settingsScroll" key="new">
          <div className="settingsContent library">
            <form
              key={cli ? 'cli' : 'acp'}
              className="skillForm localForm"
              inert={busy}
              onSubmit={(e) => {
                e.preventDefault();
                const values = new FormData(e.currentTarget);
                try {
                  void run(
                    editing ? 'local-cli/' + editing.id : cli ? 'local-cli' : 'local-agents',
                    {
                      name: values.get('name'),
                      command: values.get('command'),
                      argv: JSON.parse(String(values.get('argv') || '[]')),
                      env:
                        editing && !values.get('env')
                          ? undefined
                          : JSON.parse(String(values.get('env') || '{}')),
                      trusted: values.has('trust'),
                    },
                    editing ? 'PUT' : 'POST',
                  );
                } catch {
                  warn(tr(cli ? 'invalidCli' : 'acpProbeFailed'));
                }
              }}
            >
              <h2>{tr(editing ? 'cliEdit' : 'acpAdd')}</h2>
              {!editing && (
                <div className="modeSwitch">
                  {[false, true].map((mode) => (
                    <button
                      type="button"
                      key={String(mode)}
                      aria-pressed={mode === cli}
                      onClick={() => {
                        setCli(mode);
                        warn('');
                      }}
                    >
                      {tr(mode ? 'cliMode' : 'acpMode')}
                    </button>
                  ))}
                </div>
              )}
              <small>{cli ? tr('cliScope') : tr('acpExperimental') + ' · network: provider'}</small>
              {editing && <small>SHA-256 · {editing.sha256}</small>}
              <label>
                {tr('agentName')}
                <input name="name" defaultValue={editing?.name} required maxLength={48} />
              </label>
              <label>
                {tr('acpPath')}
                <input
                  name="command"
                  defaultValue={editing?.path}
                  required
                  placeholder="/usr/local/bin/agent"
                />
              </label>
              <label>
                {tr('argumentsArray')}
                <input
                  name="argv"
                  defaultValue={editing && JSON.stringify(editing.cliArgs)}
                  placeholder={cli ? '["--verbose"]' : '["acp"]'}
                />
                {cli && <small>{tr('argsHint')}</small>}
              </label>
              <label>
                {tr('environmentJSON')}
                <input name="env" type="password" autoComplete="off" placeholder="{}" />
                {editing && (
                  <small>
                    {editing.envKeys?.join(', ')} {tr('cliKeep')}
                  </small>
                )}
              </label>
              <label className="switchRow">
                <input name="trust" type="checkbox" required />
                {tr(cli ? 'cliTrust' : 'acpTrust')}
              </label>
              {error && <div role="alert">{error}</div>}
              <div className="skillFormActions">
                <button className="skillPrimary" disabled={busy}>
                  {busy ? tr('autoSaving') : tr(cli ? 'cliRegister' : 'acpTest')}
                </button>
              </div>
            </form>
          </div>
        </div>
      </>
    );
  const matches = (a: ProviderInfo) =>
    (a.name + ' ' + a.command).toLowerCase().includes(query.trim().toLowerCase());
  const installed = data.filter((a) => !a.experimental && (a.custom || a.executable));
  const available = data.filter((a) => !a.experimental && !a.custom && !a.executable);
  const card = (a: ProviderInfo) => {
    const Icon =
      (
        {
          codex: Hexagon,
          claude: Asterisk,
          antigravity: Triangle,
          opencode: Terminal,
          pi: Pi,
          'claude-teams': Users,
          gemini: Sparkles,
          copilot: Github,
        } as Record<string, typeof Bot>
      )[a.id] ?? Bot;
    const action = a.executable ? 'update' : 'install',
      cmd = (job?.agentId === a.id ? job.argv : a[action])?.join(' '),
      version = updates.find((u) => u.id === a.id);
    const patch = (values: object) =>
      run('providers/' + a.id, a.custom ? values : { ...preferences(a), ...values }, 'PATCH', a.id);
    const open = drawer === a.id;
    return (
      <div key={a.id} data-agent={a.id}>
        <div className="catalogLine">
          <span className="catalogIcon">
            <Icon />
          </span>
          <div className="catalogLabel">
            <div className="bar">
              <strong>{a.id === 'antigravity' ? 'Antigravity' : a.name}</strong>
              {a.version && <small>v{a.version}</small>}
              {version && (
                <small>
                  {version.updateAvailable
                    ? tr('availableUpdate') + version.latestVersion
                    : tr(
                        version.status === 'manual'
                          ? 'manualCheck'
                          : version.status === 'offline'
                            ? 'offlineCheck'
                            : version.status === 'current'
                              ? 'currentCheck'
                              : 'unknownCheck',
                      )}
                </small>
              )}
              {a.custom && <small>{tr('customCli')}</small>}
              {a.custom && !a.executable && <small>{tr('unavailable')}</small>}
              {a.executable && !a.custom && (
                <small className={a.auth === 'signedIn' ? 'authGood' : ''}>{tr(a.auth)}</small>
              )}
            </div>
            <code>
              {a.id === 'claude-teams' ? 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 ' : ''}
              {a.command}
              {!a.executable && !a.custom
                ? ' · ' + tr('cliDesc')
                : a.runMode === 'chat'
                  ? ' · ' + a.driver
                  : ''}
            </code>
          </div>
          <div className="catalogTools">
            {a.executable && a.dual ? (
              <Mode a={a} disabled={busy} change={(runMode) => patch({ runMode })} />
            ) : (
              <small>{a.dual ? tr('chatMode') + ' / ' : ''}CLI</small>
            )}
            {a.runMode === 'cli' && a.executable && (
              <button
                className="cliLaunch"
                disabled={busy || !a.enabled || !launch}
                title={tr('cliStart')}
                aria-label={tr('cliStart') + ' ' + a.name}
                onClick={() => launch?.(a.id)}
              >
                <Terminal />
              </button>
            )}
            {!a.executable && !a.guide && !a.custom && <small>{tr('cliLocate')}</small>}
            {a.guide && (!a.executable || version?.updateAvailable || open) && (
              <button
                className="catalogAction"
                disabled={running || busy}
                onClick={() => {
                  warn('');
                  setJob(undefined);
                  reveal(open ? '' : a.id);
                }}
              >
                {tr(!cmd ? 'officialGuide' : a.executable ? 'agentUpgrade' : 'agentInstall')}
              </button>
            )}
            {(a.executable || a.custom) && (
              <>
                <input
                  type="checkbox"
                  aria-label={tr('enabledAgent') + ' ' + a.name}
                  checked={a.enabled}
                  disabled={busy}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                />
                {!a.custom && (
                  <button
                    className="agentDetail"
                    aria-label={tr('agentDetail') + ' ' + a.name}
                    disabled={busy || running}
                    onClick={() => {
                      warn('');
                      show(a.id);
                    }}
                  >
                    <ChevronRight />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {a.custom && (
          <div className="customActions">
            <small>SHA-256 · {a.sha256?.slice(0, 12)}</small>
            <button
              disabled={busy}
              onClick={() => {
                setCli(true);
                warn('');
                show(a.id);
              }}
            >
              {tr('cliEdit')}
            </button>
            <ConfirmRemoval
              label={tr('delete')}
              confirm={tr('cliForget')}
              disabled={busy}
              remove={() => void run('local-cli/' + a.id, undefined, 'DELETE')}
            />
          </div>
        )}
        {open && (
          <div className="installDrawer">
            <div className="bar">
              <code>{cmd ?? a.guide}</code>
              <small>{tr(cmd ? 'officialCommand' : 'officialGuide')}</small>
              <button
                aria-label={tr('copyUpgrade')}
                onClick={() => navigator.clipboard.writeText(cmd ?? a.guide!).catch((e) => warn(e.message))}
              >
                <Copy />
              </button>
            </div>
            {job && (
              <pre role="log">
                {job.log}
                {tr(
                  running
                    ? 'installRunning'
                    : job.status === 'done'
                      ? 'installDone'
                      : job.status === 'cancelled'
                        ? 'cancel'
                        : 'installFailed',
                )}
              </pre>
            )}
            <div className="bar">
              {cmd && <small>{tr('installHint')}</small>}
              <button
                className="end"
                onClick={() => {
                  if (running)
                    void api('provider-jobs/' + job.id, undefined, 'DELETE').catch((e) => warn(e.message));
                  else reveal('');
                }}
              >
                {tr('cancel')}
              </button>
              {native() && cmd && a.executable && !job && (
                <button onClick={() => window.desktop?.openInTerminal('').catch(report)}>
                  {tr('openUpgrade')}
                </button>
              )}
              {cmd && !job && (
                <button
                  className="catalogConfirm"
                  disabled={busy}
                  onClick={async () => {
                    lock(true);
                    warn('');
                    try {
                      setJob(await api<Job>('providers/' + a.id + '/' + action, { confirmed: true }));
                    } catch (e) {
                      warn((e as Error).message);
                    } finally {
                      lock(false);
                    }
                  }}
                >
                  {tr(a.executable ? 'confirmUpgrade' : 'confirmInstall')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };
  return (
    <>
      <header className="skillHeader catalogHeader">
        <div className="skillIntro">
          <strong>{tr('agentsPage')}</strong>
          <p>{tr('catalogIntro')}</p>
        </div>
        <div className="skillActions">
          <button disabled={busy || checking || running} onClick={() => run('providers/probe', {}, 'POST')}>
            <RefreshCw />
            {tr(busy ? 'probing' : 'probeAgain')}
          </button>
          <button
            disabled={busy || running}
            onClick={() => {
              warn('');
              setCli(false);
              add(true);
            }}
          >
            <Plus />
            {tr('acpAdd')}
          </button>
        </div>
      </header>
      <div className="settingsScroll">
        <div className="settingsContent agents">
          {error && <div role="alert">{error}</div>}
          {data
            .filter((a) => a.experimental)
            .map((a) => (
              <AgentCard
                key={[a.id, a.model, a.effort].join(':')}
                a={a}
                busy={busy}
                saved={saved === a.id}
                local={(write) =>
                  run(
                    'local-agents/' + a.id,
                    write === undefined ? undefined : { write },
                    write === undefined ? 'DELETE' : 'PATCH',
                  )
                }
                patch={(body) => run('providers/' + a.id, body, 'PATCH', a.id)}
              />
            ))}
          <div className="catalogHead">
            <strong>{tr('detectedAgents')}</strong>
            <small>
              {installed.length} {tr('detectedCount')}
            </small>
            <input
              type="search"
              disabled={running}
              placeholder={tr('searchCatalog')}
              aria-label={tr('searchCatalog')}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <button disabled={checking || busy || running} className="end" onClick={versions}>
              {tr(checking ? 'checkingUpdates' : 'checkUpdates')}
            </button>
          </div>
          <section className="agentCard catalog">{installed.filter(matches).map(card)}</section>
          <div className="catalogHead">
            <strong>{tr('catalogAvailable')}</strong>
            <small>
              {available.length} {tr('agentsPage')}
            </small>
          </div>
          <section className="agentCard catalog">{available.filter(matches).map(card)}</section>
        </div>
      </div>
    </>
  );
}
function preferences({ enabled, runMode, model, effort, cliArgs }: ProviderInfo) {
  return { enabled, runMode, model, effort, cliArgs };
}
function Mode({
  a,
  change,
  disabled,
  long = false,
}: {
  a: ProviderInfo;
  change: (mode: 'cli' | 'chat') => void;
  disabled?: boolean;
  long?: boolean;
}) {
  return (
    <div className="modeSwitch">
      {(['chat', 'cli'] as const).map((m) => (
        <button key={m} disabled={disabled} onClick={() => change(m)} aria-pressed={a.runMode === m}>
          {long ? tr(m === 'cli' ? 'cliTerminal' : 'chatProtocol') : m === 'cli' ? 'CLI' : tr('chatMode')}
        </button>
      ))}
    </div>
  );
}
function AgentDetails({
  a,
  back,
  writer,
  update,
  report,
}: {
  a: ProviderInfo;
  back: () => void;
  writer: Writer;
  update: (data: ProviderInfo[]) => void;
  report: (e: Error) => void;
}) {
  const [draft, set] = useState(a),
    [raw, edit] = useState(a.cliArgs?.join(' ') ?? ''),
    [saving, save] = useState(false),
    [error, warn] = useState('');
  const [{ schedule, flush }] = useState(() =>
    writer(
      async (path, body) => update(await api<ProviderInfo[]>(path, body, 'PATCH')),
      (busy, problem) => {
        save(busy);
        warn(problem ?? '');
        if (problem) report(Error(problem));
      },
    ),
  );
  useEffect(
    () => () => {
      void flush();
    },
    [],
  );
  function patch(values: Partial<ProviderInfo>) {
    const next = { ...draft, ...values };
    set(next);
    schedule('providers/' + a.id, preferences({ ...next, model: next.model?.trim() || undefined }));
  }
  return (
    <div className="settingsScroll">
      <div className="agentSheet" onBlur={() => void flush()}>
        <button onClick={back}>
          <ArrowLeft />
          {tr('agentList')}
        </button>
        <div className="bar">
          <h2>{a.name}</h2>
          <small className="end">{error || tr(saving ? 'autoSaving' : 'autoSaved')}</small>
        </div>
        <small>{[a.version, a.path, tr(a.auth)].filter(Boolean).join(' · ')}</small>
        {a.loginLinkDenied && <small role="alert">{tr('windowsLoginLink')}</small>}
        <section className="prefCard">
          <strong>{tr('preferredMode')}</strong>
          {a.dual ? (
            <Mode long a={draft} change={(runMode) => patch({ runMode })} />
          ) : (
            <span>{tr('cliOnly')}</span>
          )}
          <small>
            {tr(
              a.id === 'pi' && draft.runMode === 'chat'
                ? 'piHint'
                : a.id === 'copilot'
                  ? 'copilotHint'
                  : a.windowsHost ? 'windowsBoundary' : 'cliHint',
            )}
          </small>
          <div className="defaultModel">
            {tr('defaultModel')}
            <ModelChoice
              label={tr('defaultModel')}
              provider={a.id}
              model={draft.model}
              change={(model) => patch({ model })}
            />
          </div>
          {a.dual && (
            <div className="bar">
              {tr('effort')}
              <Strength
                extra={a.id === 'pi'}
                value={draft.effort}
                change={(effort) => patch({ effort })}
                disabled={false}
              />
            </div>
          )}
          <label>
            {tr('extraArgs')}
            <input
              placeholder="--model gpt-5.4"
              value={raw}
              onChange={(e) => {
                const v = e.target.value;
                edit(v);
                patch({ cliArgs: v.trim() ? v.trim().split(/\s+/) : [] });
              }}
            />
          </label>
          <small>{tr('argsHint')}</small>
          <div className="bar">
            <button
              disabled={saving}
              onClick={async () => {
                await flush();
                await api<ProviderInfo[]>('providers/probe', {}).then(update).catch(report);
              }}
            >
              <RefreshCw />
              {tr('detectNow')}
            </button>
            {native() && <button onClick={() => window.desktop?.openInTerminal('').catch(report)}>
              {tr('loginTerminal')}
            </button>}
          </div>
        </section>
      </div>
    </div>
  );
}
function AgentCard({
  a,
  busy,
  saved,
  local,
  patch,
}: {
  a: ProviderInfo;
  busy: boolean;
  saved: boolean;
  local: (write?: boolean) => void;
  patch: (body: object) => void;
}) {
  const [model, edit] = useState(a.model ?? ''),
    [effort, change] = useState(a.effort);
  const name = a.name ?? names[a.id];
  return (
    <section className="agentCard" data-agent={a.id}>
      <div className="bar">
        <i className={'lamp ' + (a.selectable ? 'online' : '')} />
        <strong>{name}</strong>
        <small>{a.version && 'v' + a.version}</small>
        <small>
          {!a.available ? tr('unavailable') : a.experimental ? tr('acpExperimental') : tr(a.auth)}
        </small>
        <input
          type="checkbox"
          className="end"
          aria-label={tr('enabledAgent') + ' ' + name}
          checked={a.enabled}
          disabled={busy}
          onChange={(e) => patch({ enabled: e.target.checked, model: a.model, effort: a.effort })}
        />
      </div>
      <div className="agentPath">{a.path ?? '—'}</div>
      {a.experimental && (
        <>
          <small>
            network: provider · SHA256 {a.sha256?.slice(0, 12)} ·{' '}
            {a.envKeys?.map((k) => `${k} ••••`).join(' ')}
          </small>
          <div className="prefActions">
            <label className="skillToggle">
              {tr('acpWrite')}
              <input
                type="checkbox"
                disabled={!a.canWrite || busy}
                checked={a.matrix.workspaceWrite}
                onChange={(e) => local(e.target.checked)}
              />
            </label>
            <ConfirmRemoval
              label={tr('delete')}
              confirm={tr('confirmServer')}
              disabled={busy}
              remove={() => local()}
            />
          </div>
        </>
      )}
      <div className="bar tags">
        <small>{a.driver}</small>
        {Object.entries({
          readOnly: 'capRead',
          workspaceWrite: 'capWrite',
          sessionLoad: 'capSession',
          modelSelection: 'capModels',
          permissionRequest: 'capPermission',
          usageReporting: 'capUsage',
          warmReuse: 'capWarm',
          archiveRestore: 'capArchive',
          mcp: 'capMcp',
        } as const).map(([k, v]) => (
          <small key={k}>
            {tr(v)} {a.matrix[k as keyof Capabilities] ? '✓' : '—'}
          </small>
        ))}
      </div>
      <div className="bar defaults">
        <ModelChoice
          label={tr('defaultModel') + ' ' + name}
          provider={a.id}
          model={model}
          disabled={busy}
          change={(v) => edit(v ?? '')}
        />
        <Strength value={effort} change={change} disabled={busy} />
        <button
          disabled={busy}
          onClick={() => patch({ enabled: a.enabled, model: model.trim() || undefined, effort })}
        >
          {saved && model === (a.model ?? '') && effort === a.effort ? (
            <>
              <Check />
              {tr('saved')}
            </>
          ) : (
            tr('editDefaults')
          )}
        </button>
      </div>
    </section>
  );
}
