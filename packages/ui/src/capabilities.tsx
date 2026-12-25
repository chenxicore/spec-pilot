import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CodeXml,
  Compass,
  Copy,
  Globe,
  FileText,
  Handshake,
  Layers,
  LayoutGrid,
  ListChecks,
  Monitor,
  Plus,
  Search,
  ShieldCheck,
  Terminal,
  Upload,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { Prose } from './results';
import { tr } from './i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { native, api } from './index';
import { Choice } from './choice';
export type Skill = {
  key: string;
  name: string;
  description: string;
  source: string;
  explicit?: boolean;
  enabled: boolean;
  location?: string;
};
type Server = {
  id: string;
  label: string;
  transport: string;
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  envKeys: string[];
  headerKeys: string[];
  granted: boolean;
  verified: boolean;
  tools: { name: string; risk: string }[];
};

export function skillSourceLabel(source: string) {
  if (source === 'workspace') return tr('workspace');
  if (source === 'personal') return tr('personalSkill');
  if (source === 'built-in') return tr('builtIn');
  return tr('globalSource');
}

const GROUPS = [
  { id: 'personal', path: 'specpilot-desktop/skills' },
  { id: 'built-in', path: '' },
  { id: 'user', path: '~/.agents/skills' },
] as const;

const builtIns = new Map<string, [LucideIcon, Parameters<typeof tr>[0]]>([
  ['project-discovery', [Compass, 'skillDiscovery']],
  ['design-brief', [FileText, 'skillBrief']],
  ['frontend-design', [Layers, 'skillFrontend']],
  ['security-specialty-audit', [ShieldCheck, 'skillSecurity']],
  ['runtime-verification', [CircleCheck, 'skillRuntime']],
  ['repair-loop', [Wrench, 'skillRepair']],
  ['engineering-reliability', [ShieldCheck, 'skillReliability']],
  ['fullstack-implementation', [CodeXml, 'skillFullstack']],
  ['implementation-planning', [ListChecks, 'skillPlanning']],
  ['interactive-prototype', [Monitor, 'skillPrototype']],
  ['project-handoff', [Handshake, 'skillHandoff']],
]);

function subtitle(s: Skill) {
  const entry = s.source === 'built-in' && builtIns.get(s.name);
  return entry ? tr(entry[1]) : '';
}

function SkillIcon({ name }: { name: string }) {
  const Icon =
    builtIns.get(name)?.[0] ??
    (/cli|terminal/.test(name)
      ? Terminal
      : /api|code/.test(name)
        ? CodeXml
        : /layout|design|spacing/.test(name)
          ? LayoutGrid
          : BookOpen);
  return (
    <div className="skillIcon" aria-hidden="true">
      <Icon />
    </div>
  );
}

type Toggle = (skill: Skill, enabled: boolean) => void;
function SkillSwitch({ skill, busy, toggle }: { skill: Skill; busy: boolean; toggle: Toggle }) {
  return (
    <input
      type="checkbox"
      className="skillSwitch"
      aria-label={skill.name}
      checked={skill.enabled}
      disabled={busy}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => toggle(skill, e.target.checked)}
    />
  );
}

function SkillGrid({
  skills,
  busy,
  open,
  toggle,
}: {
  skills: Skill[];
  busy: boolean;
  open: (key: string) => void;
  toggle: Toggle;
}) {
  return (
    <div className="skillGrid">
      {skills.map((s) => {
        const title = subtitle(s);
        return (
          <div className="skillCard" key={s.key} data-enabled={s.enabled}>
            <div className="skillCardTop">
              <SkillIcon name={s.name} />
              <div className="skillName">
                <button className="skillPick" aria-label={s.name} title={s.name} onClick={() => open(s.key)}>
                  {s.name}
                </button>
                {title && <small>{title}</small>}
              </div>
              <SkillSwitch skill={s} busy={busy} toggle={toggle} />
            </div>
            <p className="skillSummary">{s.description || tr('noDescription')}</p>
          </div>
        );
      })}
    </div>
  );
}

export function Skills({ items, refresh }: { items: Skill[]; refresh: () => Promise<void> }) {
  const scroll = useRef<HTMLDivElement>(null);
  const listOffset = useRef(0);
  const globalItems = items.filter((s) => s.source !== 'workspace');
  const [q, search] = useState(''),
    [detail, read] = useState<{ key: string; version?: string; body: string }>(),
    [error, warn] = useState('');
  const [tab, setTab] = useState<'all' | 'built-in' | 'custom'>('all'),
    [selected, select] = useState(''),
    [sharedOpen, setSharedOpen] = useState(false);
  const [draft, setDraft] = useState<{
      key?: string;
      version?: string;
      name: string;
      description: string;
      body: string;
    }>(),
    [deleting, setDeleting] = useState(''),
    [saving, setSaving] = useState(false);

  const query = q.trim().toLowerCase();
  const filtered = globalItems.filter(
    (s) =>
      (tab === 'all' || (tab === 'built-in' ? s.source === 'built-in' : s.source !== 'built-in')) &&
      (s.name + ' ' + subtitle(s) + ' ' + s.description).toLowerCase().includes(query),
  );
  const current = globalItems.find((s) => s.key === selected);
  const key = current?.key;
  const list = !draft && !current;
  const builtIn = globalItems.filter((s) => s.source === 'built-in').length;
  const editing = !!draft;
  // Re-read external edits on return. Never replace a draft in progress.
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (editing || current?.source !== 'personal') return;
    const sync = () => {
      setDeleting('');
      reload((v) => v + 1);
      void refresh().catch((e) => warn(e.message));
    };
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [editing, current?.source, refresh]);
  useEffect(() => {
    let live = true;
    read(undefined);
    if (key && !editing)
      api<{ body: string; version?: string }>('skills/global/' + key)
        .then((r) => {
          if (live)
            read({
              key,
              version: r.version,
              body: r.body.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').replace(/^\n|\n$/g, ''),
            });
        })
        .catch((e) => {
          if (live) warn(e.message);
        });
    return () => {
      live = false;
    };
  }, [key, editing, revision]);

  function choose(key: string) {
    select(key);
    setDraft(undefined);
    setDeleting('');
    warn('');
  }
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = list ? listOffset.current : 0;
  }, [list, editing, key]);
  useLayoutEffect(() => {
    if (error && scroll.current) scroll.current.scrollTop = 0;
  }, [error]);
  useEffect(() => {
    if (list) return;
    // Handle a subpage before the workbench's window-level Escape shortcut.
    const back = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        document.querySelector('.palette')
      )
        return;
      e.preventDefault();
      choose('');
    };
    document.addEventListener('keydown', back);
    return () => document.removeEventListener('keydown', back);
  }, [list]);
  async function run(operation: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    warn('');
    setDeleting('');
    try {
      await operation();
    } catch (e) {
      warn(e instanceof Error ? e.message : tr('actionFailedRefreshAndRetry'));
    } finally {
      setSaving(false);
    }
  }
  const toggleSkill = (s: Skill, enabled: boolean) =>
    run(async () => {
      await api('skills/global/' + s.key, { enabled });
      await refresh();
    });

  async function showSaved({ key }: { key: string }) {
    await refresh();
    choose(key);
  }
  function importSkill() {
    return run(async () => {
      const sourcePath = await window.desktop?.pickSkillSource().catch(() => {
        throw Error(tr('skillSourceInvalid'));
      });
      if (sourcePath) await showSaved(await api('skills/import', { sourcePath }));
    });
  }
  function saveSkill() {
    if (!draft) return;
    const { key, name, description, body } = draft;
    return run(async () =>
      showSaved(
        key
          ? await api('skills/global/' + key, { description, body, version: draft.version }, 'PUT')
          : await api('skills', { name, description, body }),
      ),
    );
  }
  function removeSkill(key: string) {
    return run(async () => {
      await api('skills/global/' + key, undefined, 'DELETE');
      await refresh();
      choose('');
    });
  }
  function editSkill(skill: Skill) {
    if (detail?.key !== skill.key) return;
    warn('');
    setDeleting('');
    setDraft({
      key: skill.key,
      version: detail.version,
      name: skill.key.slice('personal:'.length),
      description: skill.description,
      body: detail.body,
    });
  }
  function openEditor(key: string) {
    return run(async () => {
      try {
        await window.desktop?.openSkillInEditor(key);
      } catch {
        throw Error(tr('editorFileRejected'));
      }
    });
  }
  const [beforeSlash, afterSlash] = tr('skillsHint').split('/');
  return (
    <>
      <header className="skillHeader">
        {list ? (
          <>
            <div className="skillIntro">
              <strong>Skills</strong>
              <p>
                {beforeSlash}
                <code>/</code>
                {afterSlash}
              </p>
            </div>
            <div className="skillActions">
              {native('nativePicker') && <button disabled={saving} onClick={importSkill} title={tr('skillPicker')}>
                <Upload />
                {tr('importSkill')}
              </button>}
              <button
                className="skillPrimary"
                disabled={saving}
                onClick={() => {
                  warn('');
                  setDraft({ name: '', description: '', body: '' });
                }}
              >
                <Plus />
                {tr('newSkill')}
              </button>
            </div>
          </>
        ) : (
          <>
            <button className="skillBack" onClick={() => choose('')}>
              <ArrowLeft />
              {tr('backToSkills')}
            </button>
            {current &&
              !draft &&
              (current.source === 'personal' ? (
                <div className="skillActions">
                  <button disabled={saving || detail?.key !== current.key} onClick={() => editSkill(current)}>
                    {tr('edit')}
                  </button>
                  {native() && <button disabled={saving} onClick={() => openEditor(current.key)}>
                    {tr('openFileEditor')}
                  </button>}
                  {deleting === current.key ? (
                    <>
                      <button onClick={() => setDeleting('')}>{tr('cancel')}</button>
                      <button
                        className="skillConfirm"
                        title={tr('deleteSkillPrompt')}
                        onClick={() => removeSkill(current.key)}
                      >
                        {tr('confirmDelete')}
                      </button>
                    </>
                  ) : (
                    <button
                      disabled={saving}
                      className="skillDanger"
                      onClick={() => setDeleting(current.key)}
                    >
                      {tr('delete')}
                    </button>
                  )}
                </div>
              ) : (
                <small className="skillReadonly">{tr('readOnly')}</small>
              ))}
          </>
        )}
      </header>
      <div
        className="settingsScroll"
        ref={scroll}
        onScroll={(e) => {
          if (list) listOffset.current = e.currentTarget.scrollTop;
        }}
      >
        <div className="settingsContent library">
          {error && <div role="alert">{error}</div>}
          {draft ? (
            <form
              className="skillForm"
              onSubmit={(e) => {
                e.preventDefault();
                void saveSkill();
              }}
            >
              <div>
                <h2>{tr(draft.key ? 'editSkillTitle' : 'createSkillTitle')}</h2>
                <p className="skillLead">{tr('skillCreateHint')}</p>
              </div>
              <label>
                <span>{tr('skillSlug')}</span>
                <input
                  value={draft.name}
                  readOnly={!!draft.key}
                  maxLength={64}
                  placeholder={tr('skillSlugHint')}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                <span>{tr('skillDescription')}</span>
                <input
                  maxLength={360}
                  value={draft.description}
                  placeholder={tr('skillDescriptionHint')}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </label>
              <label>
                <span>{tr('skillBody')}</span>
                <textarea
                  rows={9}
                  value={draft.body}
                  placeholder={tr('skillBodyHint')}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                />
              </label>
              <div className="bar skillFormActions">
                <button type="button" disabled={saving} onClick={() => choose(draft.key ?? '')}>
                  {tr('cancel')}
                </button>
                <button
                  type="submit"
                  className="skillPrimary"
                  disabled={saving || !draft.name.trim() || !draft.description.trim() || !draft.body.trim()}
                >
                  {tr('saveSkill')}
                </button>
              </div>
            </form>
          ) : current ? (
            <article className="skillDetail">
              <div className="skillDetailHead">
                <SkillIcon name={current.name} />
                <div className="skillMeta">
                  <div>
                    <h2>{current.name}</h2>
                    <span className="skillBadge">{skillSourceLabel(current.source)}</span>
                  </div>
                  {current.location && <code>{current.location}</code>}
                  {current.description && <p>{current.description}</p>}
                  {current.source === 'built-in' && current.enabled && !current.explicit && (
                    <button disabled={saving} onClick={() => toggleSkill(current, true)}>
                      {tr('slashEnable')}
                    </button>
                  )}
                </div>
                <label className="skillToggle">
                  {current.enabled ? tr('skillEnabledState') : tr('skillDisabledState')}
                  <SkillSwitch skill={current} busy={saving} toggle={toggleSkill} />
                </label>
              </div>
              <div className="skillDoc">
                {detail?.key === current.key ? <Prose text={detail.body} /> : !error && tr('loading')}
              </div>
            </article>
          ) : (
            <>
              <div className="skillControls">
                <div className="skillSegments" role="tablist" aria-label={tr('allSources')}>
                  {(
                    [
                      ['all', tr('allSources'), globalItems.length],
                      ['built-in', tr('builtInSkillsTab'), builtIn],
                      ['custom', tr('personalSkill'), globalItems.length - builtIn],
                    ] as const
                  ).map(([id, label, count]) => (
                    <button
                      key={id}
                      role="tab"
                      aria-label={label}
                      aria-selected={tab === id}
                      onClick={() => {
                        setTab(id);
                        setSharedOpen(false);
                      }}
                    >
                      <span>{label}</span>
                      <small>{count}</small>
                    </button>
                  ))}
                </div>
                <div className="skillSearch">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={tr('searchSkills')}
                    placeholder={tr('searchSkills')}
                    value={q}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
              </div>
              {GROUPS.map(({ id, path }) => {
                const skills = filtered.filter((s) => s.source === id);
                if (!skills.length) return null;
                const shared = id === 'user';
                const forced = tab === 'custom' || !!query;
                const expanded = !shared || forced || sharedOpen;
                const count = skills.length + ' ' + tr(skills.length === 1 ? 'skillCountOne' : 'skillCount');
                return (
                  <section className="skillGroup" key={id} data-source={id}>
                    {shared ? (
                      <button
                        className="skillGroupHead toggle"
                        aria-expanded={expanded}
                        aria-disabled={forced}
                        onClick={() => {
                          if (!forced) setSharedOpen(!sharedOpen);
                        }}
                      >
                        {expanded ? <ChevronDown /> : <ChevronRight />}
                        {skillSourceLabel(id)} <code>{path}</code>
                        <small>
                          {count}
                          <span> · {tr('sharedOrigin')}</span>
                        </small>
                      </button>
                    ) : (
                      <div className="skillGroupHead">
                        {skillSourceLabel(id)}
                        {path ? <code>{path}</code> : <small>{count}</small>}
                      </div>
                    )}
                    {expanded && (
                      <SkillGrid skills={skills} busy={saving} open={choose} toggle={toggleSkill} />
                    )}
                  </section>
                );
              })}
              {!filtered.length && <p className="skillEmpty">{tr('noSkillsMatch')}</p>}
            </>
          )}
        </div>
      </div>
    </>
  );
}
export function ConfirmRemoval({
  label,
  confirm,
  disabled,
  remove,
}: {
  label: string;
  confirm: string;
  disabled: boolean;
  remove: () => void;
}) {
  const [pending, ask] = useState(false);
  return pending ? (
    <>
      <button disabled={disabled} onClick={() => ask(false)}>
        {tr('cancel')}
      </button>
      <button
        disabled={disabled}
        className="skillDanger"
        onClick={() => {
          ask(false);
          remove();
        }}
      >
        {confirm}
      </button>
    </>
  ) : (
    <button disabled={disabled} className="skillDanger" onClick={() => ask(true)}>
      {label}
    </button>
  );
}

export function Mcp({ space }: { space: string }) {
  const url = 'mcp/' + space;
  const [items, set] = useState<Server[]>([]),
    [error, warn] = useState(''),
    [busy, lock] = useState(!!space);
  // undefined: list, null: create, Server: edit.
  const [editing, edit] = useState<Server | null>(),
    [transport, pick] = useState('stdio'),
    [snippet, show] = useState(''),
    [q, search] = useState('');
  // The parent keys this view by workspace, so a late response cannot update a different workspace.
  useEffect(() => {
    if (space) void run();
  }, [space]);
  function navigate(server?: Server | null) {
    warn('');
    show('');
    edit(server);
    pick(server?.transport ?? 'stdio');
  }
  const list = editing === undefined;
  useEffect(() => {
    if (list) return;
    const back = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        document.querySelector('.palette')
      )
        return;
      e.preventDefault();
      if (!busy) navigate();
    };
    document.addEventListener('keydown', back);
    return () => document.removeEventListener('keydown', back);
  }, [list, busy]);
  async function run(job?: () => Promise<unknown>) {
    if (busy && job) return;
    lock(true);
    warn('');
    try {
      await job?.();
      set(await api<Server[]>(url));
    } catch {
      warn(tr('mcpConfigurationOrConnectionFailed'));
    } finally {
      lock(false);
    }
  }
  const matches = items.filter((s) => s.label.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <header className="skillHeader">
        {list ? (
          <>
            <div className="skillIntro">
              <strong>MCP</strong>
              <p>{tr('mcpIntro')}</p>
            </div>
            {space && (
              <div className="skillActions">
                <button
                  disabled={busy}
                  aria-expanded={!!snippet}
                  onClick={() => {
                    if (snippet) {
                      show('');
                      return;
                    }
                    void run(async () => {
                      const text = JSON.stringify(await api(url + '/snippet'), null, 2);
                      await navigator.clipboard.writeText(text);
                      show(text);
                    });
                  }}
                >
                  <Copy />
                  {snippet ? tr('copyDone') : tr('copyGuide')}
                  {snippet ? <ChevronDown /> : <ChevronRight />}
                </button>
                <button disabled={busy} className="skillPrimary" onClick={() => navigate(null)}>
                  <Plus />
                  {tr('addServer')}
                </button>
              </div>
            )}
          </>
        ) : (
          <button disabled={busy} className="skillBack" onClick={() => navigate()}>
            <ArrowLeft />
            {tr('backToMcp')}
          </button>
        )}
      </header>
      <div className="settingsScroll" key={list ? 'list' : 'form'}>
        <div className="settingsContent library caps">
          {error && <div role="alert">{error}</div>}
          {!space ? (
            <section className="prefCard skillEmpty">{tr('workspaceRequired')}</section>
          ) : !list ? (
            <form
              className="skillForm"
              inert={busy}
              key={editing?.id ?? 'new'}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  data = new FormData(form);
                void run(async () => {
                  const raw = String(data.get('secret') || '');
                  const secret = raw ? JSON.parse(raw) : undefined;
                  const body = {
                    label: data.get('label'),
                    enabled: data.has('enabled'),
                    transport,
                    ...(transport === 'stdio'
                      ? {
                          command: data.get('command'),
                          args: JSON.parse(String(data.get('args') || '[]')),
                          env: secret,
                        }
                      : { url: data.get('url'), headers: secret }),
                  };
                  await api(url + (editing ? '/' + editing.id : ''), body, editing ? 'PUT' : 'POST');
                  search('');
                  navigate();
                });
              }}
            >
              <h2>{editing ? tr('editServer') : tr('addServer')}</h2>
              <label>
                {tr('serverName')}
                <input name="label" required defaultValue={editing?.label} />
              </label>
              <label>
                {tr('transport')}
                <Choice
                  disabled={!!editing}
                  label={tr('transport')}
                  value={transport}
                  options={['stdio', 'http', 'sse'].map((v) => [v, v])}
                  change={pick}
                />
              </label>
              {transport === 'stdio' ? (
                <>
                  <label>
                    {tr('command')}
                    <input required name="command" defaultValue={editing?.command} />
                  </label>
                  <label>
                    {tr('argumentsArray')}
                    <input
                      name="args"
                      placeholder="[]"
                      defaultValue={editing ? JSON.stringify(editing.args) : undefined}
                    />
                  </label>
                </>
              ) : (
                <label>
                  URL
                  <input name="url" required defaultValue={editing?.url} />
                </label>
              )}
              <label>
                {transport === 'stdio' ? tr('environmentJSON') : tr('headersJSON')}
                <input
                  key={transport}
                  type="password"
                  autoComplete="off"
                  name="secret"
                  placeholder={editing ? tr('blankKeepsValuesClears') : '{}'}
                />
              </label>
              <label className="switchRow">
                {tr('enableServer')}
                <input type="checkbox" name="enabled" defaultChecked={editing?.enabled} />
              </label>
              <div className="skillFormActions">
                <button type="button" onClick={() => navigate()}>
                  {tr('cancel')}
                </button>
                <button disabled={busy} className="skillPrimary">
                  {tr('saveServer')}
                </button>
              </div>
            </form>
          ) : (
            <>
              {snippet && <pre className="prefCard">{snippet}</pre>}
              {items.length > 0 && (
                <div className="skillSearch">
                  <Search />
                  <input
                    type="search"
                    aria-label={tr('searchServers')}
                    placeholder={tr('searchServers')}
                    value={q}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
              )}
              <p className="skillLead">{tr('testingStartsThisCommandOrContacts')}</p>
              {!matches.length && !error && (
                <p className="skillEmpty">
                  {busy ? tr('loading') : items.length ? tr('noMatches') : tr('noServers')}
                </p>
              )}
              {matches.map((s) => {
                const base = url + '/' + s.id;
                return (
                  <section key={s.id} className="prefCard mcpCard">
                    <div className="prefTitle">
                      {s.transport === 'stdio' ? <Terminal /> : <Globe />}
                      <h3>{s.label}</h3>
                      <span className="skillBadge">{s.transport}</span>
                      <small>
                        <i className={'lamp ' + (s.verified ? 'online' : '')} />{' '}
                        {s.verified ? tr('connected') : tr('unverified')}
                      </small>
                      <div className="prefActions">
                        <button disabled={busy} onClick={() => run(() => api(base + '/test', {}))}>
                          {tr('testConnection')}
                        </button>
                        <button disabled={busy} onClick={() => navigate(s)}>
                          {tr('edit')}
                        </button>
                        <ConfirmRemoval
                          disabled={busy}
                          label={tr('delete')}
                          confirm={tr('confirmServer')}
                          remove={() => run(() => api(base, undefined, 'DELETE'))}
                        />
                      </div>
                    </div>
                    <div className="serverInfo">
                      <code>{s.transport === 'stdio' ? s.command : s.url}</code>
                      {[...s.envKeys, ...s.headerKeys].map((k) => (
                        <code className="skillBadge" key={k}>
                          {k} ••••
                        </code>
                      ))}
                    </div>
                    <div className="serverAccess">
                      <label className="skillToggle">
                        {tr('allowInThisWorkspace')}
                        <input
                          type="checkbox"
                          checked={s.granted}
                          disabled={busy || (!s.granted && (!s.enabled || !s.verified))}
                          onChange={(e) => run(() => api(base + '/grant', { allowed: e.target.checked }))}
                        />
                      </label>
                      {s.verified && (
                        <div className="toolTags" role="list" aria-label={tr('toolList')}>
                          {s.tools.map((t, i) => (
                            <span role="listitem" key={i} className="skillBadge">
                              {t.name} · {t.risk}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>
                );
              })}
            </>
          )}
        </div>
      </div>
    </>
  );
}
