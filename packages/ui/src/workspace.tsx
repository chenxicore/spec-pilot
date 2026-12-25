import { native } from './index';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Bot,
  File,
  FolderOpen,
  GitCompareArrows,
  Globe,
  Terminal,
  Plus,
  X,
  Maximize2,
  PanelBottomOpen,
  Maximize,
  Minimize,
  Minimize2,
  PanelRightClose,
  Search,
  Copy,
  CodeXml,
  Link,
  ArrowUpRight,
  LayoutGrid,
  FileCode,
} from 'lucide-react';
import { browserAddress, looksLikeAddress } from '../../desktop/src/index';
import { resource, useLive, fuzzy, type Tree, type Changes } from './live';
import { tr } from './i18n';

const icons = {
  worker: Bot,
  new: LayoutGrid,
  files: FolderOpen,
  file: File,
  diff: GitCompareArrows,
  terminal: Terminal,
  browser: Globe,
};
type Kind = keyof typeof icons;
// value identifies the mounted document/session. Updating it on redirects
// would remount the native view and discard its back/forward history.
type Tab = { id: string; kind: Kind; value: string; page?: { url: string; title: string } };
type Board = { list: Tab[]; active: string; recent: string[] };
type Prototype = { path: string; url: string };
const create = (kind: Kind, value = ''): Tab => ({ kind, value, id: crypto.randomUUID() });
function focus(state: Board, tab: Tab): Board {
  const recent =
    tab.kind === 'file'
      ? [tab.value, ...state.recent.filter((path) => path !== tab.value)].slice(0, 5)
      : state.recent;
  return { ...state, active: tab.id, recent };
}
// Replace only the initiating launcher. Existing file and singleton tools retain their state.
export function openTab(state: Board, next: Tab, replace?: string): Board {
  const existing = state.list.find(
    (t) =>
      t.kind === next.kind &&
      t.kind !== 'new' &&
      (t.kind !== 'browser' || !!next.value) &&
      (t.page?.url ?? t.value) === next.value &&
      t.id !== replace,
  );
  if (existing) return focus({ ...state, list: state.list.filter((t) => t.id !== replace) }, existing);
  if (replace) {
    const updated = { ...next, id: replace };
    return focus({ ...state, list: state.list.map((t) => (t.id === replace ? updated : t)) }, updated);
  }
  return focus({ ...state, list: [...state.list, next] }, next);
}
export type WorkerTab = { slot: string; title: string; status: string };
export function closeTab(old: Board, id: string): Board {
  const index = old.list.findIndex((t) => t.id === id);
  if (index < 0) return old;
  const list = old.list.filter((t) => t.id !== id);
  if (!list.length) list.push(create('new'));
  return old.active !== id
    ? { ...old, list }
    : focus({ ...old, list }, list[Math.min(index, list.length - 1)]);
}
export function useTabs({
  artifact,
  prototype,
  preview,
  terminalRequested,
  consumed,
}: {
  artifact?: string;
  prototype?: string;
  preview?: string;
  terminalRequested: boolean;
  consumed: () => void;
}) {
  const [board, set] = useState<Board>(() => {
    const initial = create('new');
    return { list: [initial], active: initial.id, recent: [] };
  });
  useLayoutEffect(() => {
    const changed = (event: Event) => {
      const { tab, url, title } = (event as CustomEvent<{ tab: string; url: string; title: string }>).detail;
      set((old) => ({
        ...old,
        list: old.list.map((t) =>
          t.id === tab && t.kind === 'browser' && t.value && new URL(t.value).origin !== location.origin
            ? { ...t, page: { url, title } }
            : t,
        ),
      }));
    };
    window.addEventListener('preview-location', changed);
    return () => window.removeEventListener('preview-location', changed);
  }, []);
  function open(kind: Kind, value = '', replace?: string) {
    if ((kind === 'terminal' && !native()) || (kind === 'browser' && !native('nativePreview'))) return;
    const next = create(kind, value);
    set((old) => openTab(old, next, replace));
  }
  function remove(id: string) {
    set((old) => closeTab(old, id));
  }
  useLayoutEffect(() => {
    if (!artifact) return;
    const next = prototype ? create('browser', prototype) : create('diff');
    set((old) =>
      old.list.some((t) => t.id === old.active && t.kind === 'worker')
        ? old
        : openTab(old, next, old.list.length === 1 && old.list[0].kind === 'new' ? old.active : undefined),
    );
  }, [artifact, prototype]);
  useLayoutEffect(() => {
    if (preview) open('browser', preview);
  }, [preview]);
  useLayoutEffect(() => {
    if (terminalRequested) {
      open('terminal');
      consumed();
      document
        .querySelector<HTMLElement>(
          '.terminalPanel:not([hidden]) textarea, .terminalPanel:not([hidden]) input',
        )
        ?.focus();
    }
  }, [terminalRequested]);
  const current = board.list.find((t) => t.id === board.active)!;
  return { ...board, current, open, remove, select: (tab: Tab) => set((old) => focus(old, tab)) };
}
function title(tab: Tab, prototypes: Prototype[]) {
  if (tab.kind === 'worker') return tab.value;
  if (tab.kind === 'file') return tab.value.split('/').at(-1)!;
  if (tab.page) return tab.page.title || new URL(tab.page.url).host;
  if (tab.kind === 'browser' && tab.value)
    return (
      prototypes
        .find((a) => a.url === tab.value)
        ?.path.split('/')
        .at(-1) ?? new URL(tab.value).host
    );
  return tr(
    (
      {
        new: 'newTab',
        browser: 'localBrowser',
        files: 'files',
        terminal: 'terminal',
        diff: 'changes',
      } as const
    )[tab.kind],
  );
}
function Badge({ changes }: { changes?: Changes }) {
  return changes?.files.length ? (
    <small className="changeCount">
      {changes.files.length}
      {changes.truncated ? '+' : ''}
    </small>
  ) : null;
}
export function TabBar({
  workers,
  full,
  toggleFocus,
  leading,
  tabs,
  prototypes,
  changes,
  maximized,
  maximize,
  collapse,
  stop,
}: {
  full: boolean;
  toggleFocus: () => void;
  leading?: React.ReactNode;
  workers: WorkerTab[];
  tabs: ReturnType<typeof useTabs>;
  prototypes: Prototype[];
  changes?: Changes;
  maximized: boolean;
  maximize: () => void;
  collapse: () => void;
  stop: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const track = strip.current!;
    const reveal = () =>
      track
        .querySelector('[aria-selected=true]')
        ?.parentElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(track);
    return () => observer.disconnect();
  }, [tabs.active, maximized, full, tabs.list.length]);
  const label = tr(maximized ? 'restorePanel' : 'maximizePanel');
  return (
    <header className="tabBar">
      {leading}
      <div
        className="tabTrack"
        ref={strip}
        role="tablist"
        aria-label={tr('results')}
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {tabs.list.map((t) => {
          const Icon = icons[t.kind],
            worker = t.kind === 'worker' ? workers.find((w) => w.slot === t.value) : undefined,
            name = worker?.title ?? title(t, prototypes),
            selected = t.id === tabs.active;
          const close = () => (t.kind === 'terminal' ? stop() : tabs.remove(t.id));
          return (
            <div
              className={'workspaceTab' + (selected ? ' selected' : '')}
              key={t.id}
              data-kind={t.kind}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) close();
              }}
            >
              <button
                role="tab"
                aria-selected={selected}
                aria-label={name}
                title={t.kind === 'file' ? t.value : (t.page?.url ?? name)}
                onClick={() => tabs.select(t)}
                onKeyDown={(e) => {
                  if (e.key === 'Delete') close();
                }}
              >
                {worker ? <i className={'taskDot ' + worker.status} /> : <Icon />}
                <span>{name}</span>
                {t.kind === 'diff' && <Badge changes={changes} />}
              </button>
              <button
                className="closeTab"
                aria-label={t.kind === 'terminal' ? tr('closeTerminal') : tr('closeTab') + ' · ' + name}
                onClick={close}
              >
                <X />
              </button>
            </div>
          );
        })}
      </div>
      <button
        className="addTab"
        title={tr('newTab')}
        aria-label={tr('newTab')}
        onClick={() => tabs.open('new')}
      >
        <Plus />
      </button>
      <div className="end">
        {full ? (
          <button
            className="exitFocus"
            aria-label={tr('exitFocus')}
            title={tr('exitFocus') + ' · Esc'}
            onClick={toggleFocus}
          >
            <Minimize />
            <span>{tr('exitFocus')}</span>
          </button>
        ) : (
          <>
            {tabs.current.kind === 'browser' && (
              <button aria-label={tr('focusView')} title={tr('focusView')} onClick={toggleFocus}>
                <Maximize />
              </button>
            )}
            <button title={label} aria-label={label} onClick={maximize}>
              {maximized ? (
                <Minimize2 />
              ) : tabs.current.kind === 'browser' ? (
                <PanelBottomOpen />
              ) : (
                <Maximize2 />
              )}
            </button>
            <button aria-label={tr('closeResults')} title={tr('toggleRight') + ' · ⌘\\'} onClick={collapse}>
              <PanelRightClose />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
const tools = ['terminal', 'diff', 'files', 'browser'] as const;
export function Launcher({
  active,
  tree,
  changes,
  recent,
  prototypes,
  service,
  open,
}: {
  active: boolean;
  tree: { data?: Tree; error?: string };
  changes?: Changes;
  recent: string[];
  prototypes: Prototype[];
  service?: string;
  open: (kind: Kind, value?: string) => void;
}) {
  const [text, edit] = useState(''),
    [index, move] = useState(0),
    [error, warn] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const q = text.trim();
  const files = tree.data?.entries.filter((e) => !e.directory).map((e) => e.path) ?? [];
  // A nested file can look like a bare domain. Explicit schemes and local hosts still win.
  const isURL = native('nativePreview') && looksLikeAddress(q, !!q && files.some((path) => fuzzy(path, q)));
  const matches =
    q && !isURL
      ? files
          .filter((path) => fuzzy(path, q))
          .sort((a, b) => Number(b === q) - Number(a === q))
          .slice(0, 10)
      : [];
  const paths = [...new Set([...recent, ...(changes?.files.map((f) => f.path) ?? [])])]
    .filter((p) => files.includes(p))
    .slice(0, 5);
  const links = !native('nativePreview') ? [] : service
    ? [service]
    : !prototypes.length && !paths.length
      ? ['http://localhost:3000', 'http://localhost:5173']
      : [];
  useLayoutEffect(() => {
    if (active) search.current?.focus({ preventScroll: true });
  }, [active]);
  function navigate(url: string) {
    try {
      open('browser', browserAddress(url, Number(location.port)));
    } catch {
      warn(tr('invalidAddress'));
    }
  }
  return (
    <div className="launchPane" hidden={!active}>
      <section className="launcher">
        <div className="omnibox">
          <Search />
          <input
            ref={search}
            aria-label={tr('omniSearch')}
            placeholder={tr('omniSearch')}
            value={text}
            onChange={(e) => {
              edit(e.target.value);
              move(0);
              warn('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') {
                edit('');
                warn('');
                e.stopPropagation();
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                if (isURL) navigate(q);
                else if (matches[index]) open('file', matches[index]);
              }
              if (matches.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                const i = (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                move(i);
                e.currentTarget
                  .closest('.launcher')
                  ?.querySelectorAll('[role=option]')
                  [i]?.scrollIntoView({ block: 'nearest' });
              }
            }}
          />
        </div>
        {error && <p role="status">{error}</p>}
        {q && !isURL ? (
          <div className="searchFiles" role="listbox">
            {matches.map((path, i) => (
              <button role="option" key={path} aria-selected={i === index} onClick={() => open('file', path)}>
                <File />
                <span>{path}</span>
                {i === index && <Check />}
              </button>
            ))}
            {!matches.length && <small>{tree.error ?? (tree.data ? tr('noFiles') : tr('loading'))}</small>}
          </div>
        ) : (
          <>
            <h3>{tr('openTools')}</h3>
            <div className="toolCards">
              {tools.filter(kind => kind === 'terminal' ? native() : kind !== 'browser' || native('nativePreview')).map((kind) => {
                const Icon = icons[kind],
                  label = tr(kind === 'diff' ? 'changes' : kind);
                return (
                  <button key={kind} data-tool={kind} aria-label={label} onClick={() => open(kind)}>
                    <Icon />
                    {label}
                    {kind === 'diff' && <Badge changes={changes} />}
                  </button>
                );
              })}
            </div>
            <h3>{tr('recommended')}</h3>
            <div className="recommendations">
              {prototypes.map((a) => (
                <button key={a.url} onClick={() => open('browser', a.url)}>
                  <FileCode />
                  <span>{a.path}</span>
                  <ArrowUpRight />
                </button>
              ))}
              {links.map((url) => (
                <button key={url} onClick={() => navigate(url)}>
                  <Globe />
                  <span>
                    {new URL(url).host} · {tr('browserHome')}
                  </span>
                  <ArrowUpRight />
                </button>
              ))}
              {paths.map((path) => (
                <button key={path} onClick={() => open('file', path)}>
                  <File />
                  <span>{path}</span>
                  <ArrowUpRight />
                </button>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
export function Reader({
  space,
  treeId,
  path,
  files,
  active,
  suspended,
}: {
  space: string;
  treeId?: string;
  path: string;
  files: () => void;
  active: boolean;
  suspended: boolean;
}) {
  const file = useLive<{ text: string }>(
    resource(space, 'file', treeId, { path }),
    3000,
    !active || suspended,
  );
  const [message, notice] = useState('');
  async function action(fn: () => Promise<void>, copy = false) {
    try {
      await fn();
      notice(copy ? tr('copyDone') : '');
    } catch {
      notice(tr('actionFailedRefreshAndRetry'));
    }
  }
  const text = file.data?.text;
  const lines = useMemo(() => {
    if (text === undefined) return '';
    const count = 1 + (text.match(/\n/g)?.length ?? 0);
    return Array.from({ length: count }, (_, i) => i + 1).join('\n');
  }, [text]);
  return (
    <section hidden={!active} className="filePane">
      <div className="fileTools">
        <span title={path} className="crumbs">
          {path.split('/').join(' / ')}
        </span>
        <div className="end">
          <button
            title={tr('copyPath')}
            aria-label={tr('copyPath')}
            onClick={() => action(() => navigator.clipboard.writeText(path), true)}
          >
            <Link />
          </button>
          <button
            title={tr('copyContent')}
            aria-label={tr('copyContent')}
            disabled={text === undefined}
            onClick={() => action(() => navigator.clipboard.writeText(text!), true)}
          >
            <Copy />
          </button>
          {native() && <button
            title={tr('openFileEditor')}
            aria-label={tr('openFileEditor')}
            disabled={text === undefined}
            onClick={() => action(async () => { await window.desktop?.openInEditor({ space, treeId, path }); })}
          >
            <CodeXml />
          </button>}
          <button title={tr('openTree')} aria-label={tr('openTree')} onClick={files}>
            <FolderOpen />
          </button>
        </div>
      </div>
      {message && <small role="status">{message}</small>}
      <article className="source">
        {text === undefined ? (
          <small>{file.error ?? tr('loading')}</small>
        ) : (
          <>
            <pre aria-hidden="true">{lines}</pre>
            <pre>{text}</pre>
          </>
        )}
      </article>
    </section>
  );
}
