import { HostPanel } from './hosts';
import { TerminalDrawer, terminalAgents, type HostedSession } from './terminal';
import { ConfirmRemoval } from './capabilities';
import type { Book } from './playbooks';
import { resource, useLive, fuzzy, type Tree } from './live';
import { Highlight, useHits, type Hit } from './history-search';
import { Palette, type Command } from './palette';
import { groups, shortcuts } from './flow';
import type { ProviderInfo } from './agents';
import { WorkerTree, workerRows, TreeRow, Strength, Splitter, StageActions, type Effort } from './navigation';
import { tr, setLanguage, message } from './i18n';
import { type Skill } from './capabilities';
import { Capsule, openCapsule } from './capsule';
import { Choice } from './choice';
import { Archive, Pin, Search, Check, Users, X, GitBranch, ChevronRight, ChevronDown } from 'lucide-react';
import type { Preferences, AppUpdateInfo } from '../../desktop/src/index';
import { Rail, Decisions, Branches, Settings } from './flow';
import { useTurnQueue } from './turn-queue';
import { subscribe } from './events';
import { MailRows, cancelledPrompt } from './conversation';
import { useLayoutEffect, useEffect, useRef, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  SlidersHorizontal,
  ShieldCheck,
  Eye,
  Shield,
  Folder,
  FolderOpen,
  PanelRight,
  Plus,
  Square,
  SquarePen,
  Terminal,
  CodeXml,
  Settings as Gear,
  MessageSquare,
} from 'lucide-react';
import { api, isAdmin, native, setSession, type AuthSession, type Graph, type GraphPatch, names, type Turn, statuses, type Space, type State, upload } from './index';
import { DiscussPicker, DiscussCard, discussionTab, type Discussion } from './discuss';
import { Conversation, Delegation, TeamProgress, workerLabel, WorkerSession } from './conversation';
import { favoritesKey, readFavorites } from './model-families';
import { TurnOptions, usageDetails, slashItems } from './turn-options';
import { Results, TablePreviewCover } from './results';
import './workbench.css';

const desktop = window.desktop;
const brandIcon = new URL('../../desktop/scripts/SpecPilot.svg', import.meta.url).href;
import { useProjectMemory } from './project-memory';
import { PickerIcon } from './picker-icon';
import { RacePicker, RacePanel, RaceCard, canFollowRace, details, entrants, title as raceTitle, type Entry } from './race';
type Permission = 'read-only' | 'workspace-write' | 'managed';
type Draft = {
  permission?: Permission;
  notice?: 'restoreText';
  race?: Entry[];
  discuss?: Discussion;
  playbookId?: string | null;
  model?: string;
  isolation?: string;
  references: string[];
  effort?: Effort;
  skills: string[];
  text: string;
  files: File[];
  agent: string;
};
const blank: Draft = { references: [], skills: [], text: '', files: [], agent: '' };
function applyPrefs(prefs: Preferences) {
  document.documentElement.style.colorScheme = prefs.theme === 'system' ? 'light dark' : prefs.theme;
  document.documentElement.lang = prefs.language;
  setLanguage(prefs.language);
}
function Workbench({ initial, appVersion }: { initial: Preferences; appVersion?: string }) {
  const admin = isAdmin();
  const local = native();
  const [prefs, setPrefs] = useState(initial);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  useEffect(() => {
    if (!desktop) return;
    const onUpdate = (e: Event) => {
      const info = (e as CustomEvent<AppUpdateInfo>).detail;
      if (info?.updateAvailable) setAppUpdate(info);
    };
    window.addEventListener('app-update-available', onUpdate);
    return () => window.removeEventListener('app-update-available', onUpdate);
  }, []);
  const [archives, expandArchives] = useState<Record<string, boolean>>({});
  const [rowOverlay, setRowOverlay] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [collapsed, fold] = useState<Record<string, boolean>>({});
  function prefer(p: Partial<Preferences>) {
    const next = { ...prefs, ...p };
    if (!desktop || !local) {
      applyPrefs(next);
      setPrefs(next);
      return;
    }
    desktop
      .getBridgeConfig(next)
      .then(() => {
        applyPrefs(next);
        setPrefs(next);
      })
      .catch(fail);
  }
  const [filter, search] = useState('');
  const q = filter.toLowerCase().trim();
  const hits = useHits(q);
  const hit = (s: string) => s.toLowerCase().includes(q);
  async function mutate(type: 'tasks' | 'workspaces', id: string, changes?: GraphPatch) {
    await api(type + '/' + id, changes, changes ? 'PATCH' : 'DELETE');
    const next = await api<State>('state');
    set(old => changes && old.seq > next.seq ? old : next);
    if (!changes && (gid === id || active?.id === id))
      select(type === 'tasks' ? (active?.id ?? '') : (next.workspaces[0]?.id ?? ''));
  }
  const [state, set] = useState<State>({ workspaces: [], nodes: [], graphs: [], artifacts: [], seq: 0 });
  const [sid, space] = useState(''),
    [gid, graph] = useState(location.hash.slice(1));
  const [error, warn] = useState(''),
    [ready, loaded] = useState(false);
  const [left, setLeft] = useState(innerWidth > 820),
    [hidden, hide] = useState('');
  const [narrowWindow, setNarrow] = useState(innerWidth <= 820);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [firstGraph, bindBoard] = useState('');
  const [opened, expand] = useState('');
  const [preview, launch] = useState<{ graph: string; tree?: string; url: string }>();
  const [maximized, maximize] = useState(false);
  const [capsuleHidden, hideCapsule] = useState(false);
  const [capsule, setCapsule] = useState<Window>();
  const [tuning, setTuning] = useState(false);
  const menuChanged = useCallback((open: boolean) => {
    setChoiceOpen(open);
    if (open) dismiss(true);
  }, []);
  const composer = useRef<HTMLTextAreaElement>(null);
  const exitFocus = () => {
    setCapsule(undefined);
    hideCapsule(false);
    setTuning(false);
  };
  function enterFocus() {
    const host = openCapsule();
    if (host) setCapsule(host);
    else warn(tr('previewFailedToLoad'));
  }
  const viewChat = () => {
    exitFocus();
    maximize(false);
  };
  const [busy, lock] = useState(false),
    [drafts, save] = useState<Record<string, Draft>>({});
  const [data, agents] = useState<ProviderInfo[]>([]);
  const providers = data.filter((a) => a.selectable && a.enabled);
  const uploads = useRef<HTMLInputElement>(null),
    stream = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    returning = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const measureBottom = useCallback((box: HTMLElement) => {
    const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
    setAtBottom(gap <= 120);
    return gap;
  }, []);
  const [shell, showShell] = useState(false);
  const [activeShell, setActiveShell] = useState<{ stop: () => void }>();
  const [selected, pick] = useState(''),
    [settings, setSettings] = useState('');
  const current = state.graphs.find((g) => g.id === gid);
  const active = state.workspaces.find((w) => w.id === (current?.workspaceId || sid)) ?? state.workspaces[0];
  const activeName = active?.path.split('/').pop();
  const [hosted, host] = useState<{
    agent: ProviderInfo;
    space: string;
    graph?: string;
    isolation: string;
    attempt: number;
  }>();
  const [switcher, showSwitcher] = useState(false);
  const [hostName, setHostName] = useState('');
  useEffect(() => {
    if (!desktop || settings) return;
    void desktop.listHosts().then(({ hosts, activeHostId }) => {
      const active = hosts.find(h => h.id === activeHostId);
      setHostName(active ? active.name + (admin ? ' · 管理员' : ' · 操作员') : hosts.length ? '本机' : '');
    }).catch(() => warn('主机列表读取失败'));
  }, [settings]);
  const [session, info] = useState<HostedSession>();
  const terminal = useRef<{ stop: () => Promise<void> }>(null),
    restart = useRef(false);
  const headerTitle = hosted?.agent.name ?? (current ? current.title : tr('newChatLabel'));
  function endHost() {
    if (hosted && restart.current)
      host({ ...hosted, attempt: hosted.attempt + 1, graph: session?.graphId ?? hosted.graph });
    else host(undefined);
    restart.current = false;
    info(undefined);
    void api<State>('state').then(set).catch(fail);
  }
  useEffect(() => {
    if (hosted && hosted.space !== active?.id) {
      host(undefined);
      info(undefined);
    }
  }, [active?.id]);
  const [items, setItems] = useState<Skill[]>([]);
  const [dismissed, dismiss] = useState(false);
  const [cursor, move] = useState(0);
  const requests = useRef(0);
  async function refresh() {
    const id = ++requests.current;
    const list = active ? await api<Skill[]>('skills/' + active.id) : await api<Skill[]>('skills');
    if (requests.current === id) setItems(list);
  }
  useEffect(() => {
    setItems([]);
    void refresh().catch((e) => warn(e.message));
  }, [active?.id]);
  useEffect(() => {
    if (active && opened === 'platform') expand(gid || active.id);
  }, [active?.id, gid, opened]);
  const pending = useTurnQueue(state, gid, busy);
  const { queue } = pending;
  const mail = state.messages?.filter((m) => m.graphId === gid) ?? [];
  const turns = state.nodes.filter((n) => n.graphId === gid);
  const [workerRequest, requestWorker] = useState<{ slot: string }>();
  const [workerTabs, showWorkers] = useState<{ slots: string[]; active?: string }>({ slots: [] });
  const [diffRequest, requestDiff] = useState<{ path: string }>();
  const raceBatches = new Map<string, Turn[]>();
  const discussions = new Map<string, Turn[]>();
  const teams = new Map<string, Turn[]>();
  for (const t of turns) {
    const d = details(t);
    const groups = d.discuss ? discussions : d.race ? raceBatches : d.kind === 'worker' ? teams : null;
    if (!groups) continue;
    if (!groups.has(d.batch)) groups.set(d.batch, []);
    groups.get(d.batch)!.push(t);
  }
  const activeBatch = Array.from(raceBatches.values()).find((batch) => !details(batch[0]).raceResult);
  const racers = entrants(activeBatch ?? []);
  const raceId = racers[0]?.id;
  const speakers = turns.filter((t) => details(t).discuss === 'participant');
  const workers = [...workerRows(turns), ...racers, ...speakers];
  const delegated = !!JSON.parse(turns.at(-1)?.detail || '{}').kind;
  const running = current?.status === 'running';
  const emptyRace = !!activeBatch && !running && canFollowRace(activeBatch, racers);
  const blockedRace = !!activeBatch && !emptyRace;
  const artifacts = state.artifacts.filter((a) =>
    turns.some((n) => !details(n).race && n.id === a.nodeId && (!selected || n.id === selected)),
  );
  const node = activeBatch
    ? undefined
    : (turns.find((t) => t.id === selected) ??
      (delegated ? turns.filter((t) => t.worktreeId).at(-1) : turns.at(-1)));
  const cliGraph = !turns.length && JSON.parse(current?.policy || '{}').hosted;
  const tree = state.trees?.find((t) => t.graphId === gid && (cliGraph || t.id === node?.worktreeId));
  const last = artifacts[0]?.id;
  const key = gid || active?.id || 'platform';
  // On phones the panel covers chat. Keep the user's choice across artifact updates.
  const panelKey = narrowWindow ? key : last ?? key;
  useEffect(() => {
    if (raceId && innerWidth > 820) {
      openPanel();
      requestWorker(undefined);
    }
  }, [raceId]);
  const lastDetail = JSON.parse(turns.at(-1)?.detail || '{}');
  useEffect(() => {
    if (!raceId) requestWorker((current) => current && /^race-[abc]$/.test(current.slot) ? undefined : current);
  }, [raceId]);
  function side(open: boolean) {
    if (open && narrowWindow) {
      viewChat();
      hide(panelKey);
    }
    setLeft(open);
  }
  function configure(tab: string) {
    if (tab && narrowWindow) setLeft(false);
    setSettings(tab);
  }
  function openPanel(target = key) {
    if (narrowWindow) setLeft(false);
    hide('');
    expand(target);
  }
  const visible = !(narrowWindow && left) && hidden !== panelKey &&
    (opened === key || (!narrowWindow && !!last && !delegated));
  function openWorker(w: string, t: Turn) {
    if (t.graphId !== gid) select(w, t.graphId);
    else viewChat();
    openPanel(t.graphId);
    requestWorker({ slot: details(t).discuss ? discussionTab(t) : t.slot! });
  }
  function diff(path = '') {
    openPanel();
    requestDiff({ path });
  }
  const full = visible && !!capsule;
  const docked = visible && maximized && !full;
  const showSidebar = left && !full;
  function toggleRight() {
    if (visible) {
      viewChat();
      hide(panelKey);
    } else {
      openPanel();
    }
  }
  const [books, setBooks] = useState<Book[]>();
  const loadBooks = async () => setBooks(await api<Book[]>('playbooks'));
  const lastDirect = turns.filter((t) => (!current?.lead || t.provider === current.lead) && !t.slot).at(-1);
  const lastDirectDetail = lastDirect ? details(lastDirect) : {};
  // Only a new conversation inherits a binding. null explicitly means single-agent.
  const draft: Draft = drafts[key] ?? {
    ...blank,
    agent: current?.lead ?? '',
    model: lastDirectDetail.model || undefined,
    effort: lastDirectDetail.effort || undefined,
    permission: lastDetail.requestedPermission,
    playbookId: turns.length ? lastDetail.playbookId ?? null : undefined,
  };
  const book = books?.find((b) =>
    draft.playbookId === undefined
      ? !!active && b.workspaceIds.includes(active.id)
      : b.id === draft.playbookId,
  );
  // Mirror runner eligibility even when a version probe timed out. Keep unavailable choices disabled.
  const raceAgents = data.filter((a) => a.enabled && a.dual && a.runMode !== 'cli' && a.executable);
  const writers = raceAgents.filter((a) => a.selectable && a.matrix.workspaceWrite);
  const readers = raceAgents.filter((a) => a.selectable && a.matrix.readOnly && !a.id.startsWith('local-'));
  const discussDisabled = running || busy || !!activeBatch || !readers.length || !!draft.skills.length ||
    state.trees?.some((w) => w.graphId === gid);
  function toggleDiscuss() {
    if (discussDisabled) return;
    const first = readers.find((p) => p.id === agent?.id) ?? readers[0];
    const second = readers.find((p) => p.id !== first.id) ?? first;
    setTuning(false);
    update({
      playbookId: null, race: undefined,
      agent: first.id, model: first.id === agent?.id ? model : undefined,
      discuss: draft.discuss ? undefined : { participants: [{ provider: first.id }, { provider: second.id }] },
    });
  }
  function toggleRace() {
    if (running || busy || activeBatch || !writers.length) return;
    const first = writers.find((a) => a.id === agent?.id) ?? writers[0];
    const second = writers.find((a) => a.id !== first.id) ?? first;
    setTuning(false);
    update({
      playbookId: null,
      agent: agent?.id ?? draft.agent,
      model,
      discuss: undefined,
      race: draft.race ? undefined : [{ provider: first.id }, { provider: second.id }],
    });
  }
  const coordinated = !!book;
  const cli = local ? terminalAgents(data, !!active, coordinated) : [];
  const candidates = providers.filter(
    (p) => p.runMode !== 'cli' && (!coordinated || (!p.id.startsWith('local-') && p.matrix.readOnly)),
  );
  const pinnedLead = book?.lead ?? null;
  const unsupportedLead = !!book && !pinnedLead && !!draft.agent && !candidates.some((p) => p.id === draft.agent);
  const agent = pinnedLead
    ? providers.find((p) => p.id === pinnedLead.provider)
    : unsupportedLead
      ? providers.find((p) => p.id === draft.agent)
      : (candidates.find((p) => p.id === draft.agent) ??
        candidates.find((p) => !p.id.startsWith('local-')) ??
        candidates[0]);
  const model = pinnedLead
    ? pinnedLead.model
    : agent?.id === draft.agent || !draft.agent ? draft.model : undefined;
  const isolation = draft.isolation ?? (tree ? 'worktree' : 'direct');
  const access = useLive<{ execution: { readOnly: boolean }; managed: boolean }>(
    active ? 'settings/' + active.id : '', 0, !!settings,
  ).data;
  const discussing = !!draft.discuss || (running && !!lastDetail.discuss);
  const forcedRead = discussing || access?.execution.readOnly ||
    (!draft.race && !coordinated && !agent?.matrix.workspaceWrite);
  const permission = forcedRead ? 'read-only'
    : !admin ? (draft.permission === 'read-only' ? 'read-only' : 'workspace-write')
    : draft.permission ?? (access?.managed ? 'managed' : 'workspace-write');
  const dispatch = running || current?.status === 'waiting_approval';
  const actual = dispatch ? (turns.find((n) => n.status === 'running' || n.status === 'waiting_approval') ?? turns.at(-1)) : undefined;
  const shown = actual ? (details(actual).permission ?? (actual.writeAccess ? 'workspace-write' : 'read-only'))
    : permission;
  const steerable = admin && running && !activeBatch && actual?.status === 'running' && !!actual.writeAccess &&
    !actual.pending && details(actual).permission !== 'read-only' &&
    details(actual).orchestrationMode === 'direct' && !details(actual).dynamic;
  function chooseTeam(chosen: Book) {
    setTuning(false);
    update({ discuss: undefined, race: undefined, playbookId: chosen.id === book?.id ? null : chosen.id });
  }
  const mention = dismissed || running ? undefined : draft.text.match(/@([^\s@]*)$/)?.[1];
  const refs = useLive<Tree>(mention !== undefined && active ? resource(active.id, 'tree', tree?.id) : '', 0);
  const files =
    mention === undefined
      ? []
      : (refs.data?.entries ?? [])
          .filter((e) => !e.directory && !draft.references.includes(e.path) && fuzzy(e.path, mention))
          .slice(0, 20)
          .map((e) => ({ group: 'file' as const, name: e.path, key: e.path, source: '@' }));
  const update = (values: Partial<Draft>) =>
    save((old) => ({ ...old, [key]: { ...(old[key] ?? draft), ...values } }));
  const focusDraft = useRef('');
  useLayoutEffect(() => {
    if (busy || !focusDraft.current) return;
    if (focusDraft.current === key && !composer.current?.disabled) {
      dismiss(true);
      composer.current?.focus();
      composer.current?.setSelectionRange(draft.text.length, draft.text.length);
    }
    focusDraft.current = '';
  }, [busy, key, draft]);
  const memory = useProjectMemory(active?.id ?? '', (e) => warn(e.message));
  const query = draft.text.match(/(?:^|\s)\/([^\s/]*)$/)?.[1];
  const matches =
    mention !== undefined
      ? files
      : query === undefined || dismissed
        ? []
        : slashItems(
            draft.discuss ? [] : items,
            query,
            draft.skills,
            usageDetails(turns.filter((t) => JSON.parse(t.detail || '{}').kind !== 'worker')).context,
            books,
          ).filter(item => admin || item.key !== 'create-team');
  const groupTitles = { command: tr('commandGroup'), team: tr('teamGroup'), skill: tr('enabledSkills') };
  type Completion = (typeof matches)[number];
  const teamFor = (id: string) => books?.find((b) => '/' + b.slug === id);
  function completionDisabled({ group, key: id }: Completion) {
    if (running) return true;
    if (group === 'team') {
      if (id === 'create-team') return busy || !books;
      const chosen = teamFor(id);
      return busy || !chosen ||
        (chosen !== book && (
          chosen.lead
            ? !providers.some((p) => p.id === chosen.lead!.provider && p.runMode !== 'cli')
            : !providers.some((p) => p.runMode !== 'cli' && !p.id.startsWith('local-') && p.matrix.readOnly)
        ));
    }
    return group === 'command' && ((id === '/discuss' && !!discussDisabled) ||
      (id === '/race' && (busy || !writers.length || !!activeBatch)));
  }
  function choose({ group, key: id }: Completion) {
    if (mention !== undefined) {
      if (draft.references.length >= 6) return warn(tr('fileLimit'));
      update({
        references: [...draft.references, id],
        text: draft.text.slice(0, draft.text.lastIndexOf('@')),
      });
      composer.current?.focus();
      return;
    }
    if (group === 'command' || group === 'team') {
      update({ text: draft.text.slice(0, draft.text.lastIndexOf('/')) });
      composer.current?.focus();
      if (id === 'create-team') return configure('playbooks');
      if (group === 'team') return chooseTeam(teamFor(id)!);
      if (id === '/discuss') return toggleDiscuss();
      if (id === '/race') return toggleRace();
      if (id === '/clear' && gid) {
        lock(true);
        void api('graphs/' + gid + '/reset-thread', {})
          .then(() => warn(tr('threadReset')))
          .catch(fail)
          .finally(() => lock(false));
        return;
      }
      const eligible = turns.filter((t) => {
        if (details(t).discuss || details(t).race || t.planVersion !== current?.planVersion) return false;
        const kind = JSON.parse(t.detail || '{}').kind;
        return (!kind || kind === 'worker') && ['done', 'passed'].includes(t.status) && t.roleId !== 'review';
      });
      const target = eligible.filter((t) => t.writeAccess).at(-1) ?? eligible.at(-1);
      if (id === '/review' && current?.status === 'done' && target)
        return void act('review', { node: target.id });
      return warn(tr('needsTurn'));
    }
    if (draft.skills.length >= 8) return warn(tr('tooManySkills'));
    update({ skills: [...draft.skills, id], text: draft.text.slice(0, draft.text.lastIndexOf('/')) });
    composer.current?.focus();
  }
  function jump(h: Hit) {
    search('');
    select(h.workspaceId, h.graphId);
    if (!h.nodeId) return;
    const target = state.nodes.find((t) => t.id === h.nodeId);
    if (
      target?.slot &&
      workerRows(state.nodes.filter((t) => t.graphId === h.graphId)).some((t) => t.slot === target.slot)
    )
      openWorker(h.workspaceId, target);
    follow.current = false;
    pick(h.nodeId);
    requestAnimationFrame(() =>
      document.getElementById('turn-' + h.nodeId)?.scrollIntoView({ block: 'center' }),
    );
  }
  function select(id: string, task = '') {
    host(undefined);
    info(undefined);
    restart.current = false;
    showShell(false);
    viewChat();
    pick('');
    requestWorker(undefined);
    requestDiff(undefined);
    space(id);
    graph(task);
    returning.current = false;
    follow.current = true;
    if (innerWidth <= 820) {
      side(false);
      hide(task || id);
    }
    history.replaceState({}, '', task ? '#' + task : '/');
  }
  const fail = (e: Error) => warn(e.message);
  const open = async (path?: string) => {
    if (!desktop || !native('nativePicker')) return;
    path ??= await desktop.pickWorkspaceDirectory();
    if (!path) return;
    const w = await api<Space>('workspaces', { path });
    set((old) => ({ ...old, workspaces: [w, ...old.workspaces.filter((space) => space.id !== w.id)] }));
    select(w.id);
  };
  const [loggingOut, setLoggingOut] = useState(false);
  useEffect(() => {
    // Disconnect before revoking the cookie: otherwise SSE probes /state after logout.
    if (!loggingOut) return subscribe(set, () => loaded(true), warn, local ? undefined : expire);
    void api('auth/logout', {}).then(expire).catch((error) => {
      setLoggingOut(false);
      fail(error);
    });
  }, [loggingOut]);
  useEffect(() => {
    void loadBooks().catch(fail);
    api<ProviderInfo[]>('providers').then(agents).catch(fail);
    const drop = (e: Event) => void open((e as CustomEvent<string>).detail).catch(fail);
    const focus = () => {
      exitFocus();
      requestWorker(undefined);
      graph(location.hash.slice(1));
      if (innerWidth <= 820) side(false);
      follow.current = true;
    };
    window.addEventListener('workspace-drop', drop);
    window.addEventListener('hashchange', focus);
    const narrow = matchMedia('(max-width:820px)');
    const resize = () => {
      setNarrow(narrow.matches);
      setLeft(!narrow.matches);
    };
    narrow.addEventListener('change', resize);
    return () => {
      window.removeEventListener('workspace-drop', drop);
      window.removeEventListener('hashchange', focus);
      narrow.removeEventListener('change', resize);
    };
  }, []);
  useLayoutEffect(() => {
    const box = stream.current;
    if (box && follow.current) {
      box.scrollTop = box.scrollHeight;
      setAtBottom(true);
    }
  }, [state.seq, gid, docked, full]);
  useEffect(() => {
    const box = stream.current;
    if (!box) return;
    const resize = new ResizeObserver(() => measureBottom(box));
    resize.observe(box);
    resize.observe(box.firstElementChild!);
    return () => resize.disconnect();
  }, [hosted, measureBottom]);
  const add = (files: File[]) => {
    if (files.length + draft.files.length > 6 || files.some((f) => f.size > 2 ** 21))
      return warn(tr('upToSixAttachmentsMiBEach'));
    update({ files: [...draft.files, ...files] });
  };
  function feedback(text: string, file?: File) {
    hideCapsule(false);
    save((old) => {
      const current = old[key] ?? draft;
      if (file && (current.files.length >= 6 || file.size > 2 ** 21)) {
        return old;
      }
      return {
        ...old,
        [key]: {
          ...current,
          text: [current.text, text].filter(Boolean).join('\n'),
          files: file ? [...current.files, file] : current.files,
        },
      };
    });
    if (file && draft.files.length >= 6) warn(tr('removeAnAttachmentAndTryAgain'));
    if (!full && !docked && innerWidth <= 820) hide(panelKey);
  }
  // Stop polling the exact checkout before the host removes it; keep ownership checks strict.
  const [closingTree, closeTree] = useState<string>();
  const act = async (action: string, value: unknown = {}) => {
    if (busy) return;
    if (action === 'cancel' && queue) pending.pause();
    const resolving = action === 'adopt' || action === 'discardAll';
    const removing = resolving || action === 'merge' || action === 'discard';
    if (removing) closeTree(resolving ? 'race' : (value as { tree: string }).tree);
    lock(true);
    warn('');
    try {
      const response = await api<{ url?: string; conflicts?: string[]; needsConfirmation?: boolean }>(
        'tasks/' + gid + '/' + action,
        value,
      );
      if (response.needsConfirmation) return 'needsConfirmation' as const;
      if (response.url) {
        launch({ graph: gid, tree: (value as { tree?: string }).tree, url: response.url });
        openPanel();
      }
      if (resolving && response.conflicts?.length)
        warn(tr('raceConflict') + ' · ' + response.conflicts.join(', '));
      if (action === 'cancel') {
        const snapshot = await api<State>('state');
        set((old) => (old.seq > snapshot.seq ? old : snapshot));
        const text = cancelledPrompt(snapshot.nodes, gid, lastDetail.batch);
        if (text) save((old) => {
          const now = old[key] ?? draft;
          if (now.text.trim() || now.files.length || now.references.length || now.skills.length) return old;
          return { ...old, [key]: { ...now, text, notice: 'restoreText' } };
        });
        focusDraft.current = key;
      } else if (removing || response.url || activeBatch || action === 'discussSynthesis') set(await api<State>('state'));
    } catch (e) {
      fail(e as Error);
    } finally {
      if (removing) closeTree(undefined);
      lock(false);
    }
  };
  const [palette, togglePalette] = useState(false);
  const shellToggle = () => {
    if (!local || hosted) return;
    if (activeShell) return activeShell.stop();
    exitFocus();
    openPanel();
    showShell(true);
  };
  function terminalAction(id: string) {
    if (!id) return shellToggle();
    const agent = cli.find((a) => a.id === id);
    if (!active || !agent || running || busy || hosted) return;
    viewChat();
    showShell(false);
    host({
      agent,
      attempt: 0,
      space: active.id,
      graph: cliGraph ? gid : undefined,
      isolation: (draft.isolation ?? (tree ? 'worktree' : 'direct')) === 'worktree' ? 'worktree' : 'local',
    });
    if (!narrowWindow) diff();
  }
  const closeSettings = () => configure('');
  const openMenu = () => {
    if (full) {
      hideCapsule(false);
      setTuning(true);
    }
    requestAnimationFrame(() =>
      composer.current?.ownerDocument.querySelector<HTMLButtonElement>('.compose .choice button')?.click(),
    );
  };
  function newProjectChat(id: string, isolated: boolean) {
    save((old) => ({ ...old, [id]: { ...blank, isolation: isolated ? 'worktree' : 'direct' } }));
    fold((old) => ({ ...old, [id]: false }));
    dismiss(false);
    move(0);
    warn('');
    select(id);
    requestAnimationFrame(() => composer.current?.focus());
  }
  const fresh = () => {
    closeSettings();
    if (active) save((old) => {
      const pending = old[active.id];
      return pending && !pending.race && !pending.discuss
        ? { ...old, [active.id]: { ...pending, playbookId: undefined } }
        : old;
    });
    select(active?.id ?? '');
    requestAnimationFrame(() => composer.current?.focus());
  };
  const commands: Command[] = [
    { title: tr('newChat'), run: fresh, shortcut: shortcuts()[2][1] },
    { title: tr('sidebar'), run: () => side(!left), shortcut: shortcuts()[3][1] },
    ...(local ? [{
      title: tr(activeShell ? 'closeTerminal' : 'toggleShell'),
      run: () => {
        closeSettings();
        shellToggle();
      },
      shortcut: shortcuts()[4][1],
    }] : []),
    {
      title: tr('switchAgentMenu'),
      run: () => {
        closeSettings();
        openMenu();
      },
      shortcut: shortcuts()[5][1],
    },
    ...(['dark', 'light', 'system'] as const).map((theme) => ({
      title: tr(theme),
      group: tr('theme'),
      run: () => prefer({ theme }),
    })),
    { title: 'English', group: tr('language'), run: () => prefer({ language: 'en-US' }) },
    { title: tr('chinese'), group: tr('language'), run: () => prefer({ language: 'zh-CN' }) },
    ...Object.entries(admin ? groups() : {}).map(([id, title]) => ({
      title,
      group: tr('settings'),
      run: () => configure(id),
    })),
    ...state.workspaces.map((w) => ({
      title: w.path.split('/').pop() || w.path,
      group: tr('workspace'),
      run: () => {
        closeSettings();
        select(w.id);
      },
    })),
    ...state.graphs.map((g) => ({
      title: g.title,
      group: tr(g.archived ? 'archivedChats' : 'threadGroup'),
      run: () => {
        closeSettings();
        select(g.workspaceId, g.id);
      },
    })),
  ];
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.key === 'Escape') {
        if (palette) togglePalette(false);
        else if (settings) closeSettings();
        else if (matches.length) dismiss(true);
        else if (tuning) setTuning(false);
        else if (full) exitFocus();
        else if (innerWidth <= 820 && left) side(false);
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'k') togglePalette(!palette);
      else if (palette) return;
      else if (admin && k === ',') configure('general');
      else if (k === 'n') fresh();
      else if (k === 'b') {
        if (full) exitFocus();
        side(full || !left);
      } else if (k === '\\' && !settings) toggleRight();
      else if (k === 'j') {
        closeSettings();
        shellToggle();
      } else if (k === 'm' && e.shiftKey) {
        closeSettings();
        openMenu();
      } else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', keydown);
    capsule?.addEventListener('keydown', keydown);
    window.addEventListener('exit-focus-view', exitFocus);
    window.addEventListener('preview-toggle', toggleRight);
    window.addEventListener('preview-terminal', shellToggle);
    return () => {
      window.removeEventListener('keydown', keydown);
      capsule?.removeEventListener('keydown', keydown);
      window.removeEventListener('exit-focus-view', exitFocus);
      window.removeEventListener('preview-toggle', toggleRight);
      window.removeEventListener('preview-terminal', shellToggle);
    };
  });
  const send = async (retry?: string) => {
    const text = retry ?? draft.text;
    if (retry !== undefined && (running || draft.race || draft.discuss)) return;
    if (!active || !text.trim() || busy || queue?.sending || !agent || !books) return;
    if (unsupportedLead) return warn(tr('bookLeadUnsupported'));
    const effectiveEffort = pinnedLead ? pinnedLead.effort : draft.effort;
    const turn = {
      workspaceId: active.id,
      graphId: gid,
      id: crypto.randomUUID(),
      text,
      provider: agent.id,
      model: draft.race ? undefined : model?.trim() || undefined,
      orchestrationMode: book ? 'coordinated' : 'direct',
      playbookId: book?.id ?? null,
      isolation: draft.discuss ? 'direct' : isolation,
      permission,
      effort: draft.discuss ? undefined : effectiveEffort === 'xhigh' &&
        (draft.race ? draft.race.some((e) => e.provider !== 'pi') : agent.id !== 'pi')
          ? undefined : effectiveEffort,
    };
    if (running) {
      if (draft.files.length || draft.skills.length || draft.references.length)
        return warn(tr('waitUntilThisTurnFinishesTo'));
      if (!lastDetail.batch || !gid) return;
      pending.add(turn, lastDetail.batch);
      update({ text: '', notice: undefined });
      warn('');
      dismiss(true);
      return;
    }
    if (blockedRace) return warn(tr('racePending'));
    if (emptyRace) closeTree('race');
    lock(true);
    warn('');
    try {
      const r = await api<{ graphId: string }>('turns', {
        ...turn,
        graphId: gid || undefined,
        discuss: draft.discuss,
        race: draft.race?.map((e) => ({ ...e, model: e.model?.trim() || undefined })),
        references: retry === undefined ? draft.references : [],
        skills: retry === undefined ? draft.skills : [],
        uploads: retry !== undefined ? [] : await Promise.all(draft.files.map(upload)),
      });
      if (retry !== undefined) {
        if (draft.notice && draft.text === retry) save((old) => old[key]?.text === retry
          ? { ...old, [key]: { ...old[key], text: '', notice: undefined } } : old);
        follow.current = true;
        return;
      }
      // A response must not erase typing that happened while POST /turns was in flight.
      save((old) => {
        const latest = old[key] ?? draft;
        const next: Draft = {
          ...latest,
          agent: pinnedLead ? draft.agent : agent.id,
          model: pinnedLead ? draft.model : model,
          race: undefined,
          discuss: undefined,
          playbookId: turn.playbookId,
          text: latest.text === text ? '' : latest.text,
          notice: undefined,
          files: latest.files.filter((f) => !draft.files.includes(f)),
          references: latest.references.filter((ref) => !draft.references.includes(ref)),
          skills: latest.skills.filter((skill) => !draft.skills.includes(skill)),
          effort: undefined,
        };
        return { ...old, [key]: { ...blank, isolation: draft.isolation }, [r.graphId]: next };
      });
      // Adopt the draft's tab board when the first turn assigns a graph ID.
      if (!gid && opened === key) {
        bindBoard(r.graphId);
        expand(r.graphId);
        if (!visible) hide(r.graphId);
      }
      if (location.hash.slice(1) === gid) select(active.id, r.graphId);
    } catch (e) {
      fail(e as Error);
    } finally {
      if (emptyRace) closeTree(undefined);
      lock(false);
    }
  };
  const [editing, edit] = useState<string>();
  useEffect(() => { edit(undefined); }, [gid, dispatch]);
  useEffect(() => {
    if (selected && !turns.some(t => t.id === selected)) pick('');
  }, [selected, turns]);
  const messageActions = {
    disabled: busy || dispatch || !!activeBatch || !!draft.race || !!draft.discuss || !active || !agent || !books,
    editing: dispatch ? undefined : editing,
    edit,
    async resend(turn: Turn, text: string, mode: 'keep-files' | 'rollback-files', version: number) {
      if (current?.planVersion !== version) throw Error(tr('editStale'));
      lock(true);
      try {
        const sameProvider = turn.provider === agent?.id;
        await api(`tasks/${turn.graphId}/edit-turn?version=${version}`, {
          nodeId: turn.id, text, mode, permission,
          model: sameProvider ? model?.trim() || undefined : undefined,
          effort: sameProvider ? draft.effort : undefined,
        });
        if (location.hash.slice(1) === turn.graphId) {
          edit(undefined);
          follow.current = true;
        }
      } finally {
        lock(false);
      }
    },
    retry(text: string) {
      void send(text);
    },
  };
  const actions = <StageActions left={left} toggle={() => side(!left)} fresh={fresh} />;
  const delegation = (t: Turn) => (
    <Delegation
      actions={messageActions}
      memory={admin ? memory : undefined}
      turn={t}
      opened={visible && workerTabs.slots.includes(t.slot!)}
      open={() => openWorker(active!.id, t)}
      count={state.artifacts.filter((a) => a.nodeId === t.id).length}
      act={(a, v) => act(a, { ...(v as object), node: t.id })}
    />
  );
  function chatRow(g: Graph) {
    const branch = state.trees?.find((t) => t.graphId === g.id);
    const status = state.nodes.some((n) => n.graphId === g.id && n.pending)
      ? 'pending'
      : g.status;
    return (
      <div key={g.id}>
        <TreeRow chat={g} branch={branch?.branch} cover={setRowOverlay} mutate={(v) => mutate('tasks', g.id, v)}>
          <button
            className="thread"
            title={g.title + ' · ' + statuses[status]}
            aria-pressed={gid === g.id}
            key={g.id}
            onClick={() => select(g.workspaceId, g.id)}
          >
            {['running', 'pending', 'waiting_approval', 'failed'].includes(status) && (
              <i className={status} aria-label={statuses[status]} />
            )}
            {g.pinned ? <Pin className="pinnedMark" aria-label={tr('pinChat')} /> : branch && <GitBranch />}
            {!!g.archived && q && <Archive aria-label={tr('archivedChats')} />}
            <span>{g.title}</span>
            {branch && (
              <small title={branch.branch}>
                {branch.branch.split('/').at(-1)?.slice(0, 7)}
              </small>
            )}
          </button>
        </TreeRow>
        <WorkerTree
          participants={state.participants}
          turns={state.nodes.filter((t) => t.graphId === g.id)}
          selected={gid === g.id && visible ? workerTabs.active : undefined}
          open={(t) => openWorker(g.workspaceId, t)}
        />
      </div>
    );
  }
  const sidebar = (
    <>
      {showSidebar && narrowWindow && (
        <button className="drawerBackdrop" aria-label={tr('collapseSidebar')} tabIndex={-1} onClick={() => side(false)} />
      )}
      {showSidebar && (
        <nav>
          <header>
            {narrowWindow && (
              <button aria-label={tr('close')} onClick={() => side(false)}><X /></button>
            )}
            <button className="end" aria-label={tr('newChat')} onClick={fresh}>
              <SquarePen />
            </button>
          </header>
          <div className="filter">
            <Search />
            <input
              type="search"
              aria-label={tr('searchThreads')}
              placeholder={tr('searchThreads')}
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {native('nativePicker') && <button onClick={() => open().catch(fail)}>
            <Plus />
            {tr('openFolder')}
          </button>}
          <div className="folders">
            {hits.map((h, i) => (
              <button key={i} className="historyHit" onClick={() => jump(h)}>
                <small>
                  {h.workspace} · {h.agent}
                  {!!state.graphs.find(g => g.id === h.graphId)?.archived && ' · ' + tr('archivedChats')}
                </small>
                <Highlight hit={h} />
              </button>
            ))}
            <small>{tr('workspace')}</small>
            {state.workspaces
              .filter((w) => hit(w.path) || state.graphs.some((g) => g.workspaceId === w.id && hit(g.title)))
              .map((w) => {
                const chats = state.graphs.filter(g => g.workspaceId === w.id && (hit(w.path) || hit(g.title)));
                const archived = chats.filter(g => g.archived);
                return <div key={w.id}>
                  <TreeRow
                    cover={setRowOverlay}
                    project={{
                      name: w.path.split('/').pop() || w.path,
                      create: (isolated) => newProjectChat(w.id, isolated),
                      reveal: desktop && local ? () => desktop.openInFinder(w.path).catch(fail) : undefined,
                    }}
                    mutate={() => mutate('workspaces', w.id)}
                  >
                    <div className="bar">
                      <button
                        aria-label={tr('toggleWorkspace')}
                        aria-expanded={!collapsed[w.id]}
                        onClick={() => fold({ ...collapsed, [w.id]: !collapsed[w.id] })}
                      >
                        <ChevronRight />
                      </button>
                      <button
                        className="folder"
                        title={w.path}
                        aria-pressed={active === w}
                        onClick={() => {
                          fold({ ...collapsed, [w.id]: false });
                          select(w.id);
                        }}
                      >
                        <Folder />
                        <span>{w.path.split('/').pop()}</span>
                      </button>
                    </div>
                  </TreeRow>
                  {(!collapsed[w.id] || q) && <>
                    {chats.filter(g => !g.archived).map(chatRow)}
                    {archived.length > 0 && !q && (
                      <button className="archiveToggle" aria-expanded={!!archives[w.id]}
                        data-current={archived.some(g => g.id === gid)}
                        onClick={() => expandArchives({ ...archives, [w.id]: !archives[w.id] })}>
                        {archives[w.id] ? <ChevronDown /> : <ChevronRight />}
                        {tr('archivedChats')} ({archived.length})
                      </button>
                    )}
                    {(q || archives[w.id]) && archived.map(chatRow)}
                  </>}
                </div>;
              })}
          </div>
          {hostName && <button className="hostSwitch" aria-label="切换主机" onClick={() => local ? configure('remote') : showSwitcher(true)}>
            <span>{hostName}</span>切换主机
          </button>}
          <div className="utilities bar">
            {admin && <button onClick={() => configure('general')} aria-label={tr('settings')}>
              <Gear />
              {tr('settings')}
              {appUpdate?.updateAvailable && <span className="updateBadge">{tr('appUpdateBadge')}</span>}
              <kbd>⌘,</kbd>
            </button>}
            {!desktop && <button disabled={loggingOut} onClick={() => setLoggingOut(true)}>
              退出登录
            </button>}
          </div>
        </nav>
      )}
      {showSidebar && <Splitter width={prefs.leftWidth} save={(leftWidth) => prefer({ leftWidth })} />}
    </>
  );
  const attach = (
    <button
      className="attachFile"
      aria-label={tr('attachFile')}
      title={tr('attachFile')}
      onClick={() => {
        dismiss(true);
        setTuning(false);
        uploads.current?.click();
      }}
    >
      <Plus />
    </button>
  );
  const chatFooter = turns.length > 0 && !docked && !full;
  const footer = (
    <footer className={docked ? 'dockFooter' : chatFooter ? 'chatFooter' : undefined}>
      {chatFooter && !atBottom && (
        <button
          className="scrollBottom"
          aria-label={tr('scrollBottom')}
          title={tr('scrollBottom')}
          onClick={() => {
            const box = stream.current!;
            // Intermediate smooth-scroll frames are not a request to stop following.
            returning.current = 'onscrollend' in box;
            follow.current = true;
            box.scrollTo({
              top: box.scrollHeight,
              behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
            });
          }}
        >
          <ArrowDown />
        </button>
      )}
      {docked && (
        <div className="dockStatus">
          {current && (
            <small role="status">
              {turns.some((t) => t.pending) ? statuses.pending : statuses[current.status]}
            </small>
          )}
          <button onClick={() => maximize(false)}>
            <MessageSquare />
            {tr('viewChat')}
          </button>
        </div>
      )}
      {full && (running || turns.some((t) => t.pending)) && (
        <button className="capsuleStatus" onClick={viewChat}>
          <MessageSquare />
          {turns.some((t) => t.pending) ? statuses.pending : statuses.running}
        </button>
      )}
      {error && (
        <div role={error === tr('threadReset') ? 'status' : 'alert'}>
          <span title={message(error)}>{message(error)}</span>
          <button onClick={() => warn('')}>{tr('close')}</button>
        </div>
      )}
      {queue && (
        <section className="turnQueue" aria-label={tr('queueTitle')}>
          <div className="queueHead">
            <span role="status">{tr(queue.paused ? 'queuePaused' : 'queueTitle')} · {queue.items.length}</span>
            <button disabled={queue.sending} onClick={() => pending.remove()}>{tr('queueClear')}</button>
          </div>
          {queue.error && <small role="alert">{message(queue.error)}</small>}
          {queue.items.map((item, i) => (
            <div key={item.id} className="queueItem">
              <span title={item.text}>{item.text}</span>
              {steerable && !queue.paused && (
                <button disabled={busy || queue.sending} onClick={() => void pending.deliver(item, 'steer')}>
                  {tr('queueSteer')}
                </button>
              )}
              {queue.paused && !running && i === 0 && (
                <button disabled={busy || queue.sending || blockedRace || current?.status === 'waiting_approval'}
                  onClick={() => void pending.deliver(item, 'manual')}>{tr('send')}</button>
              )}
              <button disabled={queue.sending} onClick={() => {
                focusDraft.current = key;
                update({ text: [draft.text, item.text].filter(Boolean).join('\n'), notice: undefined });
                pending.remove(item.id);
              }}>{tr('edit')}</button>
              <button disabled={queue.sending} onClick={() => pending.remove(item.id)}>{tr('delete')}</button>
            </div>
          ))}
        </section>
      )}
      <div
        className="compose"
        data-tuning={tuning || undefined}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            dismiss(true);
            setTuning(false);
          }
        }}
      >
        {!!matches.length && (
          <div className="menu slash" role="listbox" data-grouped={mention === undefined || undefined}>
            {matches.map((s, i) => (
              <div key={s.group + ':' + s.key}>
                {s.group !== 'file' && matches[i - 1]?.group !== s.group && (
                  <small className="slashGroup">{groupTitles[s.group]}</small>
                )}
                <button
                  role="option"
                  aria-selected={i === cursor}
                  disabled={completionDisabled(s)}
                  onMouseMove={s.group === 'file' ? undefined : () => move(i)}
                  onClick={() => choose(s)}
                >
                  {s.group === 'team' && s.key === 'create-team' && <Plus />}
                  <span>{s.name}</span>
                  <small>{s.source}</small>
                  {s.group === 'team' && (s.key === 'create-team'
                    ? <ArrowRight />
                    : book && s.key === '/' + book.slug && <Check />)}
                  {s.group === 'file' && i === cursor && <Check />}
                </button>
              </div>
            ))}
          </div>
        )}
        {draft.race && (
          <RacePicker
            value={draft.race}
            agents={writers}
            change={(race) => update({ race })}
            menu={menuChanged}
          />
        )}
        {draft.discuss && agent && (
          <DiscussPicker value={draft.discuss} agents={readers} menu={menuChanged}
            lead={{ provider: agent.id, model }} change={(discuss) => update({ discuss })} />
        )}
        <div className="draftItems">
          {book && (
            <span className="teamChip">
              <button disabled={!admin || running || busy} onClick={() => configure('playbooks')}>
                <Users />
                <span className="bookChipName">{book.name} · /{book.slug}</span>
              </button>
              <button aria-label={tr('teamOff')} disabled={running || busy} onClick={() => chooseTeam(book)}>
                <X />
              </button>
            </span>
          )}
          {draft.references.map((path) => (
            <button
              className="reference"
              key={path}
              title={path}
              onClick={() => update({ references: draft.references.filter((p) => p !== path) })}
            >
              @{path} ×
            </button>
          ))}
          {draft.skills.map((id) => (
            <button key={id} onClick={() => update({ skills: draft.skills.filter((k) => k !== id) })}>
              /{id.split(':')[1]} ×
            </button>
          ))}
          {draft.files.map((f, i) => (
            <button key={i} onClick={() => update({ files: draft.files.filter((_, n) => n !== i) })}>
              {f.name} ×
            </button>
          ))}
        </div>
        {full && attach}
        {draft.notice && (
          <div className="draftNotice" role="status">
            <span>{tr(draft.notice)}</span>
            <button
              onClick={() => {
                focusDraft.current = key;
                update({ text: '', notice: undefined });
              }}
            >
              {tr('emptyDraft')}
            </button>
          </div>
        )}
        <textarea
          rows={1}
          ref={composer}
          onFocus={() => setTuning(false)}
          aria-label={tr('message')}
          placeholder={
            running ? tr('queueHint')
              : blockedRace ? tr('racePending')
                : full
                  ? tr('workTogether')
                  : tr('messageOrDropFiles')
          }
          value={draft.text}
          disabled={!active}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              add(Array.from(e.clipboardData.files));
            }
          }}
          onChange={(e) => {
            dismiss(false);
            move(0);
            update({ text: e.target.value, notice: e.target.value ? draft.notice : undefined });
          }}
          onKeyDown={(e) => {
            if (matches.length && !e.nativeEvent.isComposing) {
              if (e.key === 'Escape') {
                dismiss(true);
                return;
              }
              if (
                e.key === 'Enter' ||
                (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)
              ) {
                e.preventDefault();
                const item = matches[cursor] ?? matches[0];
                if (!completionDisabled(item)) choose(item);
                return;
              }
              if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                const i = (cursor + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length;
                move(i);
                e.currentTarget.ownerDocument
                  .querySelectorAll('.slash button')
                  [i]?.scrollIntoView({ block: 'nearest' });
                return;
              }
            }
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              (prefs.sendKey === 'enter' || e.ctrlKey || e.metaKey)
            ) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {full && (
          <button
            className="capsuleTune"
            aria-label={tr('tuneChat')}
            aria-expanded={tuning}
            onClick={() => setTuning(!tuning)}
          >
            <SlidersHorizontal />
          </button>
        )}
        <div className="bar">
          <input
            ref={uploads}
            type="file"
            hidden
            multiple
            onChange={(e) => {
              add(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          {!full && attach}
          {draft.race || discussing ? (
            <span className="raceLead">
              {agent && <PickerIcon id={agent.id} />}
              <span>{agent?.name}</span>
            </span>
          ) : (
            <TurnOptions
              key={key}
              agent={agent}
              agents={candidates}
              model={model}
              running={running || busy || blockedRace}
              locked={!!pinnedLead}
              effort={pinnedLead ? pinnedLead.effort : draft.effort}
              settings={admin ? () => {
                exitFocus();
                configure('agents');
              } : undefined}
              favorites={prefs.favorites ?? []}
              saveFavorites={(favorites) => {
                try {
                  localStorage.setItem(favoritesKey, JSON.stringify(favorites));
                } catch {
                  warn(tr('favoriteError'));
                }
                prefer({ favorites });
              }}
              change={(values) => update({ agent: agent?.id, ...values })}
              onOpen={menuChanged}
            />
          )}
          {draft.race && (
            <Strength
              extra={draft.race.every((entry) => entry.provider === 'pi')}
              onOpenChange={menuChanged}
              value={draft.effort}
              disabled={running}
              change={(effort) => update({ effort })}
            />
          )}
          {discussing ? null : draft.race ? (
            <small>{tr('raceIsolation')}</small>
          ) : (
            <Choice
              onOpenChange={menuChanged}
              label={tr('isolation')}
              disabled={running || !!book}
              value={book ? 'worktree' : isolation}
              change={(isolation) => update({ isolation })}
              options={[
                ['direct', tr('direct')],
                ['worktree', tr('isolated')],
              ]}
            />
          )}
          <Choice
            label={tr('permission')}
            value={shown}
            onOpenChange={menuChanged}
            disabled={!active || dispatch || !!forcedRead}
            options={[
              ['read-only', tr('readOnly')],
              ['workspace-write', tr('defaultPermission')],
              ...(admin ? [['managed', tr('managedPermission')] as [string, string]] : []),
            ]}
            optionIcon={(p) => p === 'read-only' ? <Eye /> : p === 'managed' ? <ShieldCheck /> : <Shield />}
            hint={(p) =>
              tr(p === 'read-only' ? 'readOnlyHint' : p === 'managed' ? 'managedHint' : 'writeHint') +
              (agent?.windowsHost ? ' ' + tr('windowsBoundary') : '')
            }
            change={(p) => update({ permission: p as Permission })}
          />
          <div className="end">
            {running && (
              <button
                className="primary stopTurn"
                disabled={busy}
                aria-label={tr('stop')}
                onClick={() => act('cancel')}
              >
                <Square fill="currentColor" />
              </button>
            )}
            {(!running || !!draft.text.trim()) && (
              <button
                aria-label={tr('send')}
                className="primary"
                disabled={
                  !draft.text.trim() || busy || queue?.sending || !active || !agent || !books
                }
                onClick={() => void send()}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
  const stage = (
    <div className="workspaceStage">
      <section className="center">
        <header>
          {actions}
          {headerTitle && (
            <button
              className="headerTitle"
              title={active?.path ? `${headerTitle} · ${active.path}` : headerTitle}
              onClick={(e) => {
                if (e.detail) e.currentTarget.blur();
                togglePalette(true);
              }}
            >
              <span>{headerTitle}</span>
              {activeName && activeName !== headerTitle && (
                <small className="headerProject" title={active.path}>{activeName}</small>
              )}
              <ChevronDown />
            </button>
          )}
          <div className="end">
            {active && (
              <>
                {desktop && local && (
                  <>
                    <button title={tr('showInFinder')} onClick={() => desktop.openInFinder(active.path).catch(fail)}>
                      <FolderOpen />
                    </button>
                    <button title={tr('editor')} onClick={() => desktop.openInEditor(active.path).catch(fail)}>
                      <CodeXml />
                    </button>
                  </>
                )}
                {admin && local && !activeBatch && <Branches state={state} gid={gid} act={act} closingTree={closingTree} />}
                {delegated && (
                  <button className="diffBadge" onClick={() => diff()}>
                    {tr('changes')}{' '}
                    <b>
                      {
                        new Set(
                          artifacts
                            .filter(
                              (a) =>
                                !node?.worktreeId ||
                                turns.find((t) => t.id === a.nodeId)?.worktreeId === node.worktreeId,
                            )
                            .map((a) => a.path),
                        ).size
                      }
                    </b>
                  </button>
                )}
              </>
            )}
            {local && (cli.length ? (
              <Choice
                key={key}
                label={tr('terminal')}
                menuIcon={<Terminal />}
                disabled={!!hosted}
                value=""
                options={[]}
                onOpenChange={menuChanged}
                change={terminalAction}
                panel={(select) => (
                  <>
                    <button role="menuitem" onClick={() => select('')}>
                      <span>{tr(activeShell ? 'closeTerminal' : 'toggleShell')}</span>
                      <kbd>⌘J</kbd>
                    </button>
                    <div className="cliGroup">{tr('cliAgents')}</div>
                    {cli.map((a) => (
                      <button
                        role="menuitem"
                        key={a.id}
                        data-cli={a.id}
                        disabled={busy || running}
                        onClick={() => select(a.id)}
                      >
                        <span>{a.name}</span>
                        <small>{a.command}</small>
                      </button>
                    ))}
                  </>
                )}
              />
            ) : (
              <button
                className="shellToggle"
                disabled={!!hosted}
                title={tr('terminal')}
                aria-label={tr('terminal')}
                onClick={shellToggle}
              >
                <Terminal />
              </button>
            ))}
            <button
              aria-label={tr('results')}
              title={tr('toggleRight') + ' · ⌘\\'}
              aria-pressed={visible}
              onClick={toggleRight}
            >
              <PanelRight />
            </button>
          </div>
        </header>
        {hosted ? (
          <div className="hostedCli">
            <div className="bar">
              <code title={session?.cwd}>
                {session?.command ?? hosted.agent.command} · {session?.branch || hosted.isolation}
              </code>
              <button
                onClick={() => {
                  restart.current = true;
                  void terminal.current?.stop();
                }}
              >
                {tr('cliRestart')}
              </button>
              <button
                onClick={() => {
                  restart.current = false;
                  void terminal.current?.stop();
                }}
              >
                {tr('backChat')}
              </button>
            </div>
            <TerminalDrawer
              key={hosted.attempt}
              ref={terminal}
              workspaceId={hosted.space}
              graphId={hosted.graph}
              agentId={hosted.agent.id}
              isolation={hosted.isolation}
              onSession={info}
              focused
              close={endHost}
            />
          </div>
        ) : (
          <>
            {local && cliGraph && tree && (
              <div className="bar cliBranch">
                <code>{tree.branch}</code>
                <ConfirmRemoval
                  disabled={busy}
                  label={tr('cliDiscard')}
                  confirm={tr('cliConfirm')}
                  remove={() =>
                    void api('graphs/' + gid + '/discard-cli', { tree: tree.id, confirmed: true })
                      .then(() => api<State>('state'))
                      .then(set)
                      .catch(fail)
                  }
                />
              </div>
            )}
            {(turns.length > 1 || !!selected) && !lastDetail.race && !lastDetail.discuss && (
              <Rail
                nodes={turns}
                selected={selected}
                select={(id) => {
                  pick(id === selected ? '' : id);
                  if (narrowWindow) openPanel();
                  else hide('');
                }}
              />
            )}
            <div
              className="stream"
              ref={stream}
              onScroll={(e) => {
                const gap = measureBottom(e.currentTarget);
                if (!returning.current) follow.current = gap < 60;
              }}
              onScrollEnd={(e) => {
                returning.current = false;
                follow.current = measureBottom(e.currentTarget) < 60;
              }}
            >
              <div className="streamInner">
                {turns.map((t) =>
                  details(t).discuss ? (
                    t.id === details(t).batch && (
                      <DiscussCard key={t.id} batch={discussions.get(t.id)!} agents={readers}
                        current={lastDetail.batch === t.id} busy={busy} act={act} menu={menuChanged}
                        selected={visible ? workerTabs.active : undefined}
                        open={(speaker) => openWorker(active!.id, speaker)} />
                    )
                  ) : details(t).race ? (
                    t.id === details(t).batch ? (
                      <RaceCard
                        key={t.id}
                        batch={raceBatches.get(t.id)!}
                        open={(t) => openWorker(active!.id, t)}
                        state={state}
                        disabled={busy || running}
                        act={act}
                        agents={raceAgents}
                        selected={visible ? workerTabs.active : undefined}
                        menu={menuChanged}
                      />
                    ) : null
                  ) : (
                    <div
                      key={t.id}
                      id={'turn-' + t.id}
                    >
                      {details(t).kind === 'worker' ? (
                        teams.get(details(t).batch)![0] === t && (
                          <TeamProgress rows={teams.get(details(t).batch)!} render={delegation} />
                        )
                      ) : details(t).kind ? (
                        delegation(t)
                      ) : (
                        <Conversation
                          actions={messageActions}
                          memory={admin ? memory : undefined}
                          turn={t}
                          act={(a, v) => act(a, { ...(v as object), node: t.id })}
                        />
                      )}
                      <MailRows
                        turn={t}
                        messages={mail}
                        participants={state.participants ?? []}
                        child={false}
                        last={t.id === turns.at(-1)?.id}
                      />
                      {admin && <Decisions
                        turn={t}
                        act={act}
                        selected={selected === t.id}
                        providers={details(t).batch === lastDetail.batch ? data : []}
                      />}
                    </div>
                  ),
                )}

                {!turns.length && (
                  <div className="empty">
                    {draft.discuss ? <Users size={30} /> : draft.race ? (
                      <GitBranch size={30} />
                    ) : (
                      <img
                        className="welcomeMark"
                        src={brandIcon}
                        alt="SpecPilot"
                        width={48}
                        height={48}
                        draggable={false}
                      />
                    )}
                    <h2>
                      {!ready
                        ? tr('loadingWorkspace')
                        : active
                          ? draft.discuss ? tr('discussTitle') : draft.race
                            ? tr('raceTitle')
                            : tr('startWithAQuestion')
                          : tr('openAWorkspace')}
                    </h2>
                    {active ? (
                      <>
                        <span>{draft.discuss ? tr('discussHint') : draft.race ? tr('raceHint') : active.path}</span>
                        {(draft.race || draft.discuss) && <small className="racePath">{active.path}</small>}
                      </>
                    ) : !native('nativePicker') ? (
                      <p>请在主机运行 <code>specpilot workspace add &lt;目录&gt;</code>，然后刷新。</p>
                    ) : (
                      <>
                        <p>{tr('dropAProjectFolderHereOr')}</p>
                        <button className="primary" onClick={() => open().catch(fail)}>
                          <FolderOpen />
                          {tr('chooseFolder')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            {full && capsule ? (
              <Capsule host={capsule} hidden={!!settings || palette || capsuleHidden}>
                {footer}
              </Capsule>
            ) : (
              footer
            )}
          </>
        )}
      </section>
      {(last || opened === key) && (
        <>
          {visible && !docked && !full && (
            <Splitter right width={prefs.rightWidth} save={(rightWidth) => prefer({ rightWidth })} />
          )}
          <Results
            leading={
              full ? (
                <button
                  className="focusChat"
                  onClick={viewChat}
                  title={tr('viewChat')}
                  aria-label={tr('viewChat')}
                >
                  <MessageSquare />
                  <span>{current?.title || activeName || tr('newChatLabel')}</span>
                  <ChevronRight />
                </button>
              ) : docked && !left ? (
                actions
              ) : null
            }
            full={full}
            toggleFocus={full ? exitFocus : enterFocus}
            toggleComposer={() => hideCapsule(!capsuleHidden)}
            coverPreview={tableOpen || rowOverlay || choiceOpen || (docked && matches.length > 0) || (narrowWindow && showSidebar)}
            suspended={
              closingTree === 'race' ||
              !!settings ||
              palette ||
              !visible ||
              (!!closingTree && tree?.id === closingTree)
            }
            visible={visible}
            maximized={maximized}
            maximize={() => maximize(!maximized)}
            diffRequest={diffRequest}
            terminalRequested={shell}
            onActiveShell={setActiveShell}
            consumed={() => showShell(false)}
            send={feedback}
            key={(active?.id ?? 'platform') + ':' + (gid === firstGraph ? '' : gid)}
            preview={
              !activeBatch && preview?.graph === gid && preview.tree === tree?.id ? preview.url : undefined
            }
            service={tree?.previewRunning ? `http://127.0.0.1:${tree.port}` : undefined}
            items={hosted || activeBatch ? [] : artifacts}
            workerRequest={
              workerRequest && workers.some((w) => (details(w).discuss ? discussionTab(w) : w.slot) === workerRequest.slot) ? workerRequest : undefined
            }
            workers={workers.map((t) => ({
              slot: details(t).discuss ? discussionTab(t) : t.slot!,
              title: details(t).discuss ? t.slot!.slice(-1).toUpperCase() + ' · ' + names[t.provider]
                : details(t).race ? raceTitle(t) : names[t.provider] + ' · ' + workerLabel(t),
              status: t.pending ? 'waiting_approval' : t.status,
            }))}
            onWorkers={showWorkers}
            renderWorker={(slot, suspended, id) => {
              const speaker = speakers.find((t) => discussionTab(t) === slot);
              if (speaker) return (
                <div className="workerLog raceConversation">
                  <Conversation turn={speaker} act={(a, v) => act(a, { ...(v as object), node: speaker.id })} />
                </div>
              );
              const t = racers.find((t) => t.slot === slot);
              if (t) {
                const tree = state.trees?.find((w) => w.id === t.worktreeId);
                return (
                  <RacePanel
                    key={t.id}
                    turn={t}
                    tab={id}
                    suspended={suspended}
                    space={active!.id}
                    state={state}
                    act={act}
                    disabled={busy || running || current?.status === 'waiting_approval'}
                    service={tree?.previewRunning && tree.port ? 'http://127.0.0.1:' + tree.port : undefined}
                    canStart={!!JSON.parse(current?.policy || '{}').preview}
                    maximized={maximized}
                    send={feedback}
                  />
                );
              }
              return (
                <WorkerSession
                  turns={turns.filter((t) => t.slot === slot && !details(t).race)}
                  state={state}
                  diff={(t, path) => {
                    pick(t.id);
                    diff(path);
                  }}
                  act={act}
                />
              );
            }}
            graph={hosted ? (session?.graphId ?? '') : gid}
            revert={
              !hosted &&
              node &&
              ['done', 'passed'].includes(node.status) &&
              JSON.parse(node.detail || '{}').restore?.after
                ? () => act('revert', { node: node.id })
                : undefined
            }
            proofNode={node?.id}
            node={hosted ? '' : selected}
            treeId={hosted ? session?.treeId : tree?.id}
            space={active?.id ?? ''}
            close={toggleRight}
          />
        </>
      )}
    </div>
  );
  const workspace = (
    <main
      inert={!!settings}
      style={{ '--left': prefs.leftWidth + 'px', '--right': prefs.rightWidth + 'px' } as React.CSSProperties}
      className={(showSidebar ? 'expanded' : 'compact') + (full ? ' focusView' : docked ? ' maximized' : '')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        if (!e.defaultPrevented) {
          e.preventDefault();
          add(Array.from(e.dataTransfer.files));
        }
      }}
    >
      {sidebar}
      {stage}
    </main>
  );
  return (
    <>
      <TablePreviewCover.Provider value={setTableOpen}>{workspace}</TablePreviewCover.Provider>
      {switcher && <dialog className="hostDialog" ref={node => { if (node && !node.open) node.showModal(); }}
        onClose={() => showSwitcher(false)}>
        <button aria-label="关闭" onClick={() => showSwitcher(false)}><X /></button>
        <HostPanel />
      </dialog>}
      {palette && <Palette commands={commands} jump={jump} close={() => togglePalette(false)} />}
      {admin && settings && (
        <Settings
          launch={
            cli.length && !busy && !running && !hosted
              ? (id) => {
                  closeSettings();
                  terminalAction(id);
                }
              : undefined
          }
          books={{
            list: books ?? [],
            spaces: state.workspaces,
            reload: loadBooks,
            selected: settings === 'playbooks' ? book?.id : undefined,
          }}
          report={fail}
          memory={memory}
          data={data}
          agents={agents}
          key={active?.id + settings + gid}
          items={items}
          refresh={refresh}
          initialTab={settings}
          prefs={prefs}
          prefer={prefer}
          appVersion={appVersion}
          appUpdate={appUpdate}
          onAppUpdate={setAppUpdate}
          space={active?.id ?? ''}
          graph={gid}
          close={() => configure('')}
        />
      )}
    </>
  );
}
if (desktop) {
  desktop.getBridgeConfig()
    .then(({ hostMode, appVersion, theme, language, editor, sendKey, closeMode, leftWidth, rightWidth, inset, favorites }) => {
      // The loopback port changes on each launch, hence a different localStorage origin.
      try {
        if (hostMode !== 'local') favorites = undefined;
        else if (favorites) localStorage.setItem(favoritesKey, JSON.stringify(favorites));
        else favorites = readFavorites(localStorage);
      } catch {
        /* Native preferences remain available when DOM storage is disabled. */
      }
      const initial = { theme, language, editor, sendKey, closeMode, leftWidth, rightWidth, favorites };
      if (typeof inset === 'number') document.documentElement.style.setProperty('--inset', inset + 'px');
      applyPrefs(initial);
      const root = createRoot(document.getElementById('root')!);
      if (hostMode === 'local') root.render(<Workbench initial={initial} appVersion={appVersion} />);
      else {
        document.documentElement.dataset.remote = 'true';
        root.render(<DesktopHost initial={initial} picker={hostMode === 'picker'} appVersion={appVersion} />);
      }
    });
} else {
  document.documentElement.dataset.remote = 'true';
  document.documentElement.style.setProperty('--inset', '0px');
  createRoot(document.getElementById('root')!).render(<Remote />);
}

function expire() {
  window.dispatchEvent(new Event('session-expired'));
}

function DesktopHost({ initial, picker, appVersion }: { initial: Preferences; picker: boolean; appVersion?: string }) {
  const [ready, enter] = useState(false);
  const [reason, warn] = useState('');
  useEffect(() => {
    if (picker) return;
    function expired() {
      setSession();
      enter(false);
      warn('设备已吊销，请重新配对');
    }
    window.addEventListener('session-expired', expired);
    void api<AuthSession>('auth/me', undefined, 'GET', AbortSignal.timeout(8000)).then(auth => {
      if (auth.mode !== 'remote' || auth.csrfToken !== null) throw Error('设备身份异常');
      setSession(auth);
      enter(true);
    }).catch(e => e.status === 401 ? expired() : warn('主机连接失败，请检查网络或切换主机。'));
    return () => window.removeEventListener('session-expired', expired);
  }, []);
  if (ready) return <Workbench initial={initial} appVersion={appVersion} />;
  return <main className="pairPage hostPicker">
    <div><h1>{picker ? '选择常驻主机' : reason ? '切换主机' : '正在连接…'}</h1>
      {(picker || reason) && <HostPanel standalone reason={reason} />}
    </div>
  </main>;
}

function Remote() {
  const [screen, show] = useState<'loading' | 'pair' | 'ready' | 'error'>('loading');
  const [error, warn] = useState('');
  const [busy, lock] = useState(false);
  const initial: Preferences = {
    theme: 'system', language: 'zh-CN', editor: 'auto', closeMode: 'quit',
    sendKey: 'mod', leftWidth: 256, rightWidth: 530,
  };
  function reset() {
    setSession();
    history.replaceState(null, '', '/pair');
    warn('');
    show('pair');
  }
  async function restore(paired = false) {
    try {
      const auth = await api<AuthSession>('auth/me', undefined, 'GET', AbortSignal.timeout(15000));
      if (!auth.csrfToken || auth.mode !== 'remote') throw Error('请使用远程主机地址配对');
      setSession(auth);
      if (location.pathname === '/pair') history.replaceState(null, '', '/');
      applyPrefs(initial);
      show('ready');
    } catch (e) {
      if ((e as { status?: number }).status === 401) {
        reset();
        if (paired) warn('未能恢复会话，请允许此网站使用 Cookie 后重新配对。');
      } else {
        warn((e as Error).message);
        show('error');
      }
    }
  }
  useEffect(() => {
    window.addEventListener('session-expired', reset);
    if (location.pathname === '/pair') reset();
    else void restore();
    return () => window.removeEventListener('session-expired', reset);
  }, []);
  if (screen === 'ready') return <Workbench initial={initial} />;
  return (
    <main className="pairPage">
      <form onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        const form = new FormData(e.currentTarget);
        lock(true);
        warn('');
        try {
          if (screen === 'pair') {
            await api('pair/exchange', {
              code: form.get('code'), deviceName: form.get('deviceName'), transport: 'cookie',
            }, 'POST', AbortSignal.timeout(15000));
          }
          await restore(screen === 'pair');
        } catch (err) {
          warn((err as Error).message);
        } finally {
          lock(false);
        }
      }}>
        <img src={brandIcon} alt="" width={44} height={44} />
        <h1>连接 SpecPilot 主机</h1>
        {screen === 'pair' && <>
          <p>在桌面端「设置 → 远程与主机」生成配对码，或在常驻主机运行 <code>specpilot pair</code>。</p>
          <label>配对码<input name="code" required autoComplete="off" autoCapitalize="characters"
            spellCheck={false} maxLength={64} placeholder="XXXX-XXXX-XXXX" /></label>
          <label>设备名称<input name="deviceName" required maxLength={80} autoComplete="off"
            placeholder="例如：我的手机" /></label>
        </>}
        {error && <p role="alert">{error}</p>}
        {screen === 'loading' ? <p role="status">正在连接…</p> :
          <button className="primary" disabled={busy}>{busy ? '正在连接…' : screen === 'pair' ? '配对并连接' : '重试'}</button>}
        {screen === 'pair' && <small>iOS Safari 与主屏幕 PWA 的 Cookie 相互隔离，需分别配对。</small>}
      </form>
    </main>
  );
}
