import { HostDelivery } from './host';
import { Choice } from './choice';
import { Launcher, Reader, TabBar, useTabs } from './workspace';
import { TerminalDrawer } from './terminal';
import { tr } from './i18n';
import {
  Ellipsis,
  MessageSquare,
  MousePointerSquareDashed,
  ArrowLeft,
  ArrowRight,
  RotateCw,
  FileText,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { browserAddress, type Viewport } from '../../desktop/src/index';
import { resource, useLive, type Changes, type Tree } from './live';
import { Copy, Check, Maximize2, X } from 'lucide-react';
import { Delivery } from './delivery';
import { Diff } from './diff';
import { createContext, isValidElement, useContext, useState, useEffect, useLayoutEffect, useRef } from 'react';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import { AppWindow, Monitor, Smartphone, Crosshair, Globe, FileCode, ArrowUpRight } from 'lucide-react';
import { isAdmin, native, type Artifact } from './index';
export function Prose({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children }) => <span>{children}</span>,
          pre: Block,
          table: TableBlock,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
export function CopyText({ text, code = false, iconLabel }: {
  text: string | (() => string);
  code?: boolean;
  iconLabel?: string;
}) {
  const [copied, set] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => set(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      className="copyText"
      data-copied={copied || undefined}
      title={code ? tr('copyCode') : iconLabel}
      aria-label={iconLabel && (copied ? tr('copiedCommand') : iconLabel)}
      onClick={(e) => {
        // Use the focused document's user-initiated Copy action. Electron
        // intentionally grants neither clipboard-read nor background writes.
        const doc = e.currentTarget.ownerDocument;
        if (!e.isTrusted || !doc.hasFocus()) return;
        const write = (event: ClipboardEvent) => {
          if (!event.clipboardData) return;
          event.preventDefault();
          event.clipboardData.setData('text/plain', typeof text === 'string' ? text : text());
          set(true);
        };
        doc.addEventListener('copy', write, { once: true });
        try {
          doc.execCommand('copy');
        } finally {
          doc.removeEventListener('copy', write);
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {!iconLabel && (copied ? tr('copiedCommand') : tr('copyMessage'))}
    </button>
  );
}

export const TablePreviewCover = createContext<((open: boolean) => void) | null>(null);

function TableBlock({ children }: { children?: React.ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, expand] = useState(false);
  const cover = useContext(TablePreviewCover);
  // A scrolling header can slide behind the tools. Give them a separate row in that case.
  useLayoutEffect(() => {
    const el = table.current!;
    const scroll = el.parentElement!;
    const observer = new ResizeObserver(() => {
      scroll.toggleAttribute('data-wide', scroll.scrollWidth > scroll.clientWidth);
    });
    observer.observe(el);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!expanded) return;
    const el = dialog.current!;
    cover?.(true);
    el.showModal();
    return () => {
      el.close();
      cover?.(false);
    };
  }, [expanded, cover]);

  // Read the current rendered cells only on copy, including offscreen columns.
  const tsv = () =>
    Array.from(table.current!.rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent.replace(/[\r\n\t]+/g, ' ').trim()).join('\t'),
    ).join('\n');
  const copy = <CopyText text={tsv} iconLabel={tr('copyTable')} />;
  return (
    <div className="tableBlock">
      <div className="tableTools">
        {copy}
        <button
          title={tr('expandTable')}
          aria-label={tr('expandTable')}
          aria-haspopup="dialog"
          onClick={() => expand(true)}
        >
          <Maximize2 />
        </button>
      </div>
      <div className="tableScroll">
        <table ref={table}>{children}</table>
      </div>
      {expanded && (
        <dialog
          ref={dialog}
          className="tableDialog"
          aria-label={tr('tableView')}
          onKeyDown={(e) => e.stopPropagation()}
          onClose={() => expand(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <div className="tableTools">
            <strong>{tr('tableView')}</strong>
            {copy}
            <button autoFocus aria-label={tr('close')} onClick={() => dialog.current?.close()}>
              <X />
            </button>
          </div>
          <div className="tableScroll">
            <table>{children}</table>
          </div>
        </dialog>
      )}
    </div>
  );
}

function Block({ children }: { children?: React.ReactNode }) {
  const props = isValidElement<{ className?: string; children?: unknown }>(children) ? children.props : {};
  const language = props.className?.match(/(?:^|\s)language-([\w+.#-]+)/)?.[1] ?? 'text';
  const text = String(props.children ?? '');
  return (
    <div className="block">
      <div className="codeTitle">
        <span>{language}</span>
        <CopyText code text={text.replace(/\n$/, '')} />
      </div>
      <pre><Code text={text} /></pre>
    </div>
  );
}
function Code({ text }: { text: string }) {
  return (
    <code>
      {text
        .split(/(\b(?:const|let|function|return|if|else|async|import|export|class|def|true|false|null)\b)/g)
        .map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}
    </code>
  );
}
const quickLinks = ['http://localhost:3000', 'http://localhost:5173', 'http://127.0.0.1:4173'];
type Send = (text: string, file?: File) => void;
export function Preview({
  locked,
  full,
  toggleComposer,
  id,
  maximized,
  url,
  current,
  send,
  suspended,
  items,
  choose,
}: {
  locked?: boolean;
  id: string;
  full: boolean;
  toggleComposer: () => void;
  maximized: boolean;
  url: string;
  current?: string;
  send: Send;
  suspended: boolean;
  items: Prototype[];
  choose: (url: string) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [options, showOptions] = useState(false);
  const browsing = !!url && new URL(url).origin !== location.origin;
  const [focused, focusAddress] = useState(false);
  const [draft, edit] = useState<string>();
  const address = draft ?? current ?? (browsing ? url : '');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (current && document.activeElement !== field.current) {
      edit(undefined);
      setError('');
    }
  }, [current]);
  async function navigate(action: 'back' | 'forward' | 'reload' | 'navigate', input = address) {
    setError('');
    if (action === 'reload' && !url) return;
    let value = url;
    if (action === 'navigate') {
      value = input.trim();
      if (!value) return;
      try {
        value = browserAddress(value, Number(location.port));
      } catch {
        setError(tr('invalidAddress'));
        return;
      }
      field.current?.blur();
      edit(undefined);
      if (!browsing) {
        choose(value);
        return;
      }
    }
    const { x, y, width, height } = ref.current!.getBoundingClientRect();
    try {
      await window.desktop?.setPreviewTarget(value, { x, y, width, height }, size, action, id);
    } catch {
      setError(tr('previewFailedToLoad'));
    }
  }
  const [picking, toggle] = useState(false);
  async function inspectElement() {
    const { x, y, width, height } = ref.current!.getBoundingClientRect();
    toggle(!picking);
    setError('');
    try {
      const result = await window.desktop?.setPreviewTarget(
        url,
        { x, y, width, height },
        size,
        picking ? 'cancel' : 'pick',
        id,
      );
      if (result) {
        const bytes = Uint8Array.from(atob(result.png), (c) => c.charCodeAt(0));
        send(
          tr('elementReference') + JSON.stringify(result.context),
          new File([bytes], 'element.png', { type: 'image/png' }),
        );
      }
    } catch {
      setError(tr('pickASmallerElementWithoutSensitive'));
    } finally {
      toggle(false);
    }
  }
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Viewport>('auto');
  const [error, setError] = useState('');
  // Keep the same native document and viewport while navigating settings.
  useLayoutEffect(() => () => void window.desktop?.hidePreview(undefined, id), [url, id]);
  useLayoutEffect(() => {
    if (!url) return;
    if (suspended || choosing) {
      void window.desktop?.hidePreview('suspend', id);
      return;
    }
    let active = true;
    const box = ref.current!;
    const update = () => {
      if (!active) return;
      const { x, y, width, height } = box.getBoundingClientRect();
      if (!width || !height) {
        void window.desktop?.hidePreview('suspend', id);
        return;
      }
      window.desktop
        ?.setPreviewTarget(url, { x, y, width, height }, size, undefined, id)
        .then(() => {
          if (active) setError('');
        })
        .catch(() => {
          if (active) setError(tr('previewFailedToLoad'));
        });
    };
    update();
    let lastWidth = box.clientWidth,
      lastHeight = box.clientHeight;
    const observer = new ResizeObserver(() => {
      if (lastWidth === box.clientWidth && lastHeight === box.clientHeight) return;
      lastWidth = box.clientWidth;
      lastHeight = box.clientHeight;
      update();
    });
    observer.observe(box);
    window.addEventListener('resize', update);
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [size, url, suspended, choosing, maximized, full, id]);
  const inspect = (
    <button
      className="inspect"
      disabled={!url}
      title={picking ? tr('cancelSelection') : tr('pickElement')}
      aria-label={picking ? tr('cancelSelection') : tr('pickElement')}
      aria-pressed={picking}
      onClick={inspectElement}
    >
      {full ? <MousePointerSquareDashed /> : <Crosshair />}
      <span>{picking ? tr('cancel') : full ? tr('requestEdit') : tr('pickShort')}</span>
    </button>
  );
  return (
    <>
      <div
        className="bar address"
        onKeyDown={(e) => {
          if (options && e.key === 'Escape') {
            e.stopPropagation();
            showOptions(false);
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) showOptions(false);
        }}
      >
        <div className="historyButtons">
          <button disabled={locked || !browsing} title={tr('previousPage')} onClick={() => navigate('back')}>
            <ArrowLeft />
          </button>
          <button disabled={locked || !browsing} title={tr('nextPage')} onClick={() => navigate('forward')}>
            <ArrowRight />
          </button>
          <button title={tr('reloadPage')} onClick={() => navigate('reload')}>
            <RotateCw />
          </button>
        </div>
        {full && inspect}
        <div className="locationField">
          <input
            readOnly={locked}
            ref={field}
            aria-label={tr('localAddress')}
            placeholder={items.find((a) => artifactUrl(a) === url)?.path ?? tr('localAddress')}
            onFocus={() => focusAddress(true)}
            onBlur={() => focusAddress(false)}
            value={
              full &&
              !focused &&
              draft === undefined &&
              address.startsWith('http://') &&
              /^(127\.0\.0\.1|localhost)(:|\/)/.test(address.slice(7))
                ? address.slice(7).replace(/\/$/, '')
                : address
            }
            onChange={(e) => {
              edit(e.target.value);
              setError('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') edit(undefined);
              if (!locked && e.key === 'Enter') void navigate('navigate');
            }}
          />
          {(!!items.length || !!url) && (
            <div className="prototypeList" title={tr('selectArtifact')}>
              <Choice
                onOpenChange={setChoosing}
                label={tr('selectArtifact')}
                value={browsing ? 'local' : url}
                change={choose}
                options={[
                  ...(locked ? [] : [['', tr('browserHome')] as [string, string]]),
                  ...items.map((a): [string, string] => [artifactUrl(a), a.path]),
                ]}
              />
            </div>
          )}
        </div>
        {full && (
          <div className="focusUtilities">
            <button title={tr('toggleComposer')} aria-label={tr('toggleComposer')} onClick={toggleComposer}>
              <MessageSquare />
            </button>
            <button
              aria-expanded={options}
              title={tr('viewportMenu')}
              aria-label={tr('viewportMenu')}
              onClick={() => showOptions(!options)}
            >
              <Ellipsis />
            </button>
          </div>
        )}
        <div className="viewportSwitch" data-open={full && options}>
          {(['auto', 1440, 390] as const).map((n) => (
            <button
              aria-label={String(n)}
              title={
                n === 'auto' ? tr('autoViewport') : n === 390 ? tr('mobileViewport') : tr('desktopViewport')
              }
              aria-pressed={size === n}
              key={n}
              onClick={() => {
                setSize(n);
                showOptions(false);
              }}
            >
              {n === 'auto' ? <AppWindow /> : n === 390 ? <Smartphone /> : <Monitor />}
            </button>
          ))}
        </div>
        {!full && inspect}
      </div>
      {error && (
        <small className="addressHint" role="status">
          {error}
        </small>
      )}
      <div className="canvas" ref={ref}>
        {!url && (
          <section className="browserHome">
            <Globe />
            <h3>{tr('browserHome')}</h3>
            <p>{tr('browserGuide')}</p>
            {!!items.length && (
              <>
                <small>{tr('taskPrototypes')}</small>
                {items.map((a) => (
                  <button key={a.id} title={a.path} onClick={() => choose(artifactUrl(a))}>
                    <FileCode />
                    <span>{a.path}</span>
                    <ArrowUpRight />
                  </button>
                ))}
              </>
            )}
            <small>{tr('localServers')}</small>
            {quickLinks.map((link) => (
              <button
                key={link}
                onClick={() => {
                  edit(link);
                  void navigate('navigate', link);
                }}
              >
                <span>{link}</span>
                <ArrowUpRight />
              </button>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
type Prototype = Artifact & { space: string };
export function artifactUrl(a: Prototype) {
  return `${location.origin}/api/projects/${a.space}/conversation/runs/${a.nodeId}/files/${a.path.split('/').map(encodeURIComponent).join('/')}`;
}
export function previewSuspended(active: boolean, suspended: boolean, covered: boolean) {
  return !active || suspended || covered;
}
export function Results({
  workers,
  workerRequest,
  onWorkers,
  renderWorker,
  full,
  toggleFocus,
  toggleComposer,
  leading,
  coverPreview,
  suspended,
  items,
  space,
  treeId,
  graph,
  node,
  close,
  send,
  preview,
  service,
  proofNode,
  visible,
  maximized,
  maximize,
  terminalRequested,
  onActiveShell,
  diffRequest,
  revert,
  consumed,
}: {
  workers: import('./workspace').WorkerTab[];
  workerRequest?: { slot: string };
  onWorkers: (tabs: { slots: string[]; active?: string }) => void;
  renderWorker: (slot: string, suspended: boolean, id: string) => React.ReactNode;
  diffRequest?: { path: string };
  revert?: () => void;
  leading?: React.ReactNode;
  coverPreview: boolean;
  service?: string;
  proofNode?: string;
  visible: boolean;
  full: boolean;
  toggleFocus: () => void;
  toggleComposer: () => void;
  maximized: boolean;
  maximize: () => void;
  terminalRequested: boolean;
  onActiveShell: (shell?: { stop: () => void }) => void;
  consumed: () => void;
  suspended: boolean;
  items: Artifact[];
  space: string;
  treeId?: string;
  graph: string;
  node: string;
  close: () => void;
  send: Send;
  preview?: string;
}) {
  const html = items.filter((a) => a.kind === 'html').map((a) => ({ ...a, space }));
  const prototypes = !native('nativePreview') ? [] : html.map((a) => ({ url: artifactUrl(a), path: a.path }));
  const tabs = useTabs({
    artifact: items[0]?.id,
    prototype: prototypes[0]?.url,
    preview,
    terminalRequested,
    consumed,
  });
  const tab = tabs.current.kind;
  const raceSlots = workers
    .filter((w) => /^race-[abc]$/.test(w.slot))
    .map((w) => w.slot)
    .join(',');
  useLayoutEffect(() => {
    const old = tabs.list.filter((t) => t.kind === 'worker' && /^race-[abc]$/.test(t.value));
    if (!raceSlots) {
      for (const t of old) tabs.remove(t.id);
      // Collapse only a board emptied by removing the race. Keep terminals and other tabs alive.
      if (old.length && old.length === tabs.list.length && visible && !terminalRequested) close();
      return;
    }
    const slots = raceSlots.split(',');
    slots.forEach((s, i) =>
      tabs.open(
        'worker',
        s,
        i === 0 && tabs.list.length === 1 && tab === 'new' ? tabs.current.id : undefined,
      ),
    );
    tabs.open('worker', slots[0]);
  }, [raceSlots]);
  useLayoutEffect(() => {
    if (workerRequest) tabs.open('worker', workerRequest.slot);
  }, [workerRequest]);
  useLayoutEffect(() => {
    onWorkers({
      slots: tabs.list.filter((t) => t.kind === 'worker').map((t) => t.value),
      active: tab === 'worker' ? tabs.current.value : undefined,
    });
  }, [tabs.list, tabs.active, onWorkers]);
  useLayoutEffect(() => {
    if (full && tab !== 'browser') toggleFocus();
  }, [tab, full]);
  const terminal = useRef<{ stop: () => Promise<void> }>(null);
  useLayoutEffect(() => {
    if (!visible || tab !== 'terminal') return;
    onActiveShell({ stop: () => void terminal.current?.stop() });
    return () => onActiveShell(undefined);
  }, [visible, tab, onActiveShell]);
  const [query, filter] = useState('');
  const [closed, fold] = useState<Record<string, boolean>>({});
  const [diffPath, review] = useState(html[0]?.path ?? '');
  const tree = useLive<Tree>(
    space && !suspended && (tab === 'files' || tab === 'new') ? resource(space, 'tree', treeId) : '',
  );
  const changes = useLive<Changes>(
    space
      ? resource(space, 'diff', treeId, {
          ...(graph ? { graphId: graph } : {}),
          ...(node ? { nodeId: node } : {}),
        })
      : '',
    3000,
    suspended || !space,
  );
  const [snapshot, restore] = useState(node ? items[0]?.id : '');
  useLayoutEffect(() => {
    restore(node ? items[0]?.id : '');
    review(html[0]?.path ?? '');
  }, [node, items[0]?.id]);
  useLayoutEffect(() => {
    if (!diffRequest) return;
    tabs.open('diff');
    restore(treeId ? '' : (items.find((a) => a.path === diffRequest.path)?.id ?? ''));
    review(diffRequest.path);
  }, [diffRequest]);
  const historical = useLive<{ diff: string }>(snapshot ? 'artifacts/' + snapshot : '', 0);
  const artifact = items.find((a) => a.id === snapshot);
  const files = changes.data?.files;
  const selected = snapshot
    ? artifact && historical.data
      ? { ...artifact, diff: historical.data.diff }
      : undefined
    : (files?.find((f) => (f.id ?? f.path) === diffPath) ?? files?.[0]);
  return (
    <aside className="results" hidden={!visible}>
      <TabBar
        workers={workers}
        full={full}
        toggleFocus={toggleFocus}
        leading={leading}
        tabs={tabs}
        prototypes={prototypes}
        changes={changes.data}
        maximized={maximized}
        maximize={maximize}
        collapse={close}
        stop={() => void terminal.current?.stop()}
      />
      {tabs.list.map((t) => {
        const active = t.id === tabs.current.id;
        if (t.kind === 'worker')
          return (
            <div className="workerPanel" hidden={!active} key={t.id}>
              {renderWorker(t.value, previewSuspended(active, suspended, coverPreview), t.id)}
            </div>
          );
        if (t.kind === 'browser')
          return (
            <div className="browserPanel" hidden={!active} key={t.id}>
              <Preview
                full={full}
                toggleComposer={toggleComposer}
                id={t.id}
                items={html}
                choose={(url) => tabs.open('browser', url, t.id)}
                maximized={maximized}
                suspended={previewSuspended(active, suspended, coverPreview)}
                key={t.value}
                url={t.value}
                current={t.page?.url}
                send={send}
              />
            </div>
          );
        if (t.kind === 'terminal')
          return (
            <div className="terminalPanel" hidden={!active} key={t.id}>
              <TerminalDrawer
                key={(space || 'platform') + ':' + (treeId ?? '')}
                ref={terminal}
                focused={active && !suspended}
                workspaceId={space || undefined}
                graphId={graph || undefined}
                treeId={treeId}
                close={() => tabs.remove(t.id)}
              />
            </div>
          );
        if (t.kind === 'file')
          return (
            <Reader
              key={t.id}
              active={active}
              suspended={suspended}
              space={space}
              treeId={treeId}
              path={t.value}
              files={() => tabs.open('files')}
            />
          );
        if (t.kind === 'new')
          return (
            <Launcher
              key={t.id}
              active={active}
              tree={tree}
              changes={changes.data}
              recent={tabs.recent}
              service={service ?? preview}
              prototypes={prototypes}
              open={(kind, value) => tabs.open(kind, value, t.id)}
            />
          );
        return null;
      })}
      {tab === 'files' && (
        <>
          <input
            className="fileFilter"
            type="search"
            placeholder={tr('filterFiles')}
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
          <div className="paths directory">
            {!space
              ? tr('workspaceRequired')
              : (tree.error ??
                (!tree.data ? tr('loading') : !tree.data.entries.length ? tr('noFiles') : null))}
            {tree.data?.entries.map(({ path: p, directory }) => {
              const parts = p.split('/');
              if (
                query
                  ? !p.toLowerCase().includes(query.toLowerCase())
                  : parts.some((_, i) => i > 0 && closed[parts.slice(0, i).join('/')])
              )
                return null;
              return (
                <button
                  key={p}
                  title={p}
                  style={{ paddingLeft: query ? 8 : 8 + Math.min(8, parts.length - 1) * 14 }}
                  aria-expanded={directory ? !closed[p] : undefined}
                  onClick={() => (directory ? fold({ ...closed, [p]: !closed[p] }) : tabs.open('file', p))}
                >
                  {directory ? closed[p] ? <ChevronRight /> : <ChevronDown /> : <FileText />}
                  <span>{query ? p : parts.at(-1)}</span>
                </button>
              );
            })}
            {tree.data?.truncated && <small>{tr('limited')}</small>}
          </div>
        </>
      )}
      {tabs.list.some((t) => t.kind === 'diff') && (
        <div className="diffPanel" hidden={tab !== 'diff'}>
          {space && !native('nativePreview') && (html.length > 0 || (service && treeId)) && (
            <HostDelivery key={[space, graph, html[0]?.nodeId, treeId, proofNode].join(':')}
              space={space} graph={graph} node={html[0]?.nodeId ?? proofNode ?? node} tree={html.length ? undefined : treeId} />
          )}
          {space && isAdmin() && (
            <Delivery
              key={[space, treeId, graph, node, items[0]?.id].join(':')}
              space={space}
              tree={treeId}
              node={node}
              graph={graph}
              html={html[0]?.nodeId}
              revert={revert}
            />
          )}
          <div className="paths">
            {node && items.length > 0 && (
              <Choice
                label={tr('selectArtifact')}
                value={snapshot ?? ''}
                change={restore}
                options={[
                  ['', tr('changes')],
                  ...items.map((a): [string, string] => [a.id, tr('selectArtifact') + ' · ' + a.path]),
                ]}
              />
            )}
            {!space
              ? tr('workspaceRequired')
              : (historical.error ??
                changes.error ??
                (!files ? tr('loading') : !files.length ? tr('noChanges') : null))}
            {files?.map((f) => (
              <button
                key={f.id ?? f.path}
                aria-pressed={f === selected}
                onClick={() => {
                  restore('');
                  review(f.id ?? f.path);
                }}
              >
                <small>{f.kind === 'deleted' ? '−' : f.kind === 'added' ? '+' : '±'}</small>
                <span>{f.path}</span>
              </button>
            ))}
            {changes.data?.truncated && <small>{tr('limited')}</small>}
          </div>
          {selected && (
            <article>
              <Diff
                key={(treeId ?? '') + selected.path + selected.diff}
                file={selected.path}
                diff={selected.diff}
                send={send}
              />
            </article>
          )}
        </div>
      )}
    </aside>
  );
}
