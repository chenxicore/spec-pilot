import { useState, useRef, useLayoutEffect, useEffect, useId, type ReactNode } from 'react';
import { panelLimits } from '../../desktop/src/index';
import {
  Pin,
  PinOff,
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronRight,
  Type,
  Copy,
  Hash,
  PanelLeft,
  SquarePen,
  Pencil,
  Trash2,
  X,
  Check,
  Ellipsis,
  Plus,
  FolderOpen,
  GitBranch,
} from 'lucide-react';
import { tr } from './i18n';
import { entrants, details, title as raceTitle } from './race';
import { Choice } from './choice';
export function StageActions({
  left,
  toggle,
  fresh,
}: {
  left: boolean;
  toggle: () => void;
  fresh: () => void;
}) {
  const label = tr(left ? 'collapseSidebar' : 'expandSidebar');
  return (
    <div className="stageActions">
      <button
        aria-label={label}
        title={label + ' · ⌘B'}
        aria-expanded={left}
        onClick={(e) => {
          if (e.detail) e.currentTarget.blur();
          toggle();
        }}
      >
        <PanelLeft />
      </button>
      {!left && (
        <button
          aria-label={tr('newChat')}
          title={tr('newChat') + ' · ⌘N'}
          onClick={(e) => {
            if (e.detail) e.currentTarget.blur();
            fresh();
          }}
        >
          <SquarePen />
        </button>
      )}
    </div>
  );
}
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export function Strength({
  role,
  extra,
  value,
  change,
  disabled,
  onOpenChange,
}: {
  role?: string;
  extra?: boolean;
  value?: Effort;
  change: (e?: Effort) => void;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Choice
      label={role ? role + ' · ' + tr('roleEffort') : tr('effort')}
      display={role ? tr('thinkLevel') + ' · ' + tr(value ?? 'default') : undefined}
      disabled={disabled}
      onOpenChange={onOpenChange}
      value={value ?? ''}
      options={[
        ['low', tr('low')],
        ['', tr('default')],
        ['medium', tr('medium')],
        ['high', tr('high')],
        ...(extra ? [['xhigh', tr('xhigh')] as [string, string]] : []),
      ]}
      change={(v) => change((v as Effort) || undefined)}
    />
  );
}
type ChatRow = Pick<Graph, 'id' | 'title' | 'pinned' | 'archived'>;
type RowProps = {
  children: ReactNode;
  branch?: string;
  mutate: (changes?: GraphPatch) => Promise<void>;
  cover: (visible: boolean) => void;
} & (
  | { chat: ChatRow; project?: never }
  | { chat?: never; project: { name: string; create: (isolated: boolean) => void; reveal?: () => void } }
);

function RemoveDialog({
  name,
  project,
  branch,
  busy,
  error,
  cancel,
  submit,
}: {
  name: string;
  project: boolean;
  branch?: string;
  busy: boolean;
  error: string;
  cancel: () => void;
  submit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="removeDialog"
      aria-labelledby={titleId}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) cancel();
      }}
    >
      <div>
        <h2 id={titleId}>{tr(project ? 'askRemoveProject' : 'askDeleteChat')}</h2>
        <p dir="auto">{name}</p>
        <small>{tr(project ? 'removeProjectHint' : 'deleteChatHint')}</small>
        {branch && (
          <small>
            {tr('worktreeDeleteHint')} <bdi>{branch}</bdi>
          </small>
        )}
        {error && <small role="alert">{error}</small>}
        <div className="confirmRow">
          <button autoFocus disabled={busy} onClick={cancel}>
            {tr('cancel')}
          </button>
          <button disabled={busy} onClick={submit}>
            {tr(project ? 'confirmRemove' : 'confirmDelete')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function TreeRow({ children, chat, project, branch, mutate, cover }: RowProps) {
  const [mode, set] = useState<'' | 'menu' | 'copy' | 'edit' | 'delete'>(''),
    [value, edit] = useState(''),
    [error, warn] = useState(''),
    [busy, lock] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const [cursor, point] = useState<{ x: number; y: number }>();
  const [copied, feedback] = useState('');
  const [manual, fallback] = useState('');
  const admin = isAdmin();
  const menuLabel = tr(project ? 'projectMenu' : 'threadMenu');
  const opened = mode === 'menu' || mode === 'copy';
  const pin = tr(chat?.pinned ? 'unpinChat' : 'pinChat');
  const archive = tr(chat?.archived ? 'unarchiveChat' : 'archiveChat');
  const PinIcon = chat?.pinned ? PinOff : Pin;
  const ArchiveIcon = chat?.archived ? ArchiveRestore : Archive;

  function open(at?: { x: number; y: number }) {
    point(at);
    warn('');
    set('menu');
  }
  function dismiss() {
    set('');
    warn('');
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    });
  }
  function rename() {
    edit(chat!.title);
    set('edit');
  }
  async function submit(changes?: GraphPatch) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await mutate(changes);
      dismiss();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }
  useLayoutEffect(() => {
    if (!opened && mode !== 'delete') return;
    cover(true);
    return () => cover(false);
  }, [opened, mode, cover]);

  // Keep both menu levels in the top layer, anchored to the click or the ellipsis.
  useLayoutEffect(() => {
    if (!opened) return;
    const panel = popup.current!,
      anchor = trigger.current!;
    panel.showPopover();
    function position() {
      const box = anchor.getBoundingClientRect();
      const fit = (start: number, limit: number) => Math.max(8, Math.min(start, limit - 8));
      const top =
        box.bottom + 5 + panel.offsetHeight <= innerHeight - 8
          ? box.bottom + 5
          : box.top - panel.offsetHeight - 5;
      panel.style.top = fit(cursor?.y ?? top, innerHeight - panel.offsetHeight) + 'px';
      panel.style.left =
        fit(cursor?.x ?? box.right - panel.offsetWidth, innerWidth - panel.offsetWidth) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    panel.querySelector('button')?.focus({ preventScroll: true });
    const close = () => set('');
    const outside = (event: Event) => {
      if (!panel.contains(event.target as Node) && !anchor.contains(event.target as Node)) close();
    };
    const folders = anchor.closest('.folders');
    folders?.addEventListener('scroll', close);
    window.addEventListener('resize', close);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      observer.disconnect();
      folders?.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      panel.hidePopover();
    };
  }, [mode, opened, cursor]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => feedback(''), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  function copyItem(label: string, text: string, icon: ReactNode) {
    return (
      <button
        onClick={async (e) => {
          if (!e.isTrusted) return;
          try {
            if (window.desktop) {
              // Electron grants only the focused document's user-initiated Copy action.
              let written = false;
              const write = (event: ClipboardEvent) => {
                if (!event.clipboardData) return;
                event.preventDefault();
                event.clipboardData.setData('text/plain', text);
                written = true;
              };
              document.addEventListener('copy', write, { once: true });
              try {
                document.execCommand('copy');
              } finally {
                document.removeEventListener('copy', write);
              }
              if (!written) throw Error();
            } else await navigator.clipboard.writeText(text);
            fallback('');
            feedback(label);
          } catch {
            feedback('');
            fallback(text);
          }
        }}
      >
        {copied === label ? (
          <>
            <Check />
            {tr('copyDone')}
          </>
        ) : (
          <>
            {icon}
            {label}
          </>
        )}
      </button>
    );
  }

  function menuKey(e: React.KeyboardEvent<HTMLDivElement>) {
    if (
      e.nativeEvent.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      !(e.target instanceof HTMLButtonElement)
    )
      return;
    const key = e.key.toLowerCase();
    if (key === 'arrowdown' || key === 'arrowup') {
      e.preventDefault();
      const buttons = Array.from(
        e.currentTarget.querySelectorAll('button:not(:disabled)'),
      ) as HTMLButtonElement[];
      const i = buttons.indexOf(e.target);
      buttons[(i + (key === 'arrowdown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    } else if (mode === 'copy' && key === 'arrowleft') {
      set('menu');
    } else if (admin && chat && mode === 'menu' && !e.repeat && ['p', 'r', 'a'].includes(key)) {
      e.preventDefault();
      e.stopPropagation();
      if (key === 'r') rename();
      else void submit(key === 'p' ? { pinned: !chat.pinned } : { archived: !chat.archived });
    }
  }

  return (
    <div
      className="treeRow"
      onContextMenu={(e) => {
        if (mode === 'edit' || mode === 'delete' || popup.current?.contains(e.target as Node)) return;
        e.preventDefault();
        if (admin || chat) open({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (mode && e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          if (mode === 'copy') set('menu');
          else dismiss();
        }
      }}
    >
      {mode === 'edit' ? (
        <form
          className="bar"
          onSubmit={(e) => {
            e.preventDefault();
            void submit({ title: value });
          }}
        >
          <input
            autoFocus
            onFocus={(e) => e.target.select()}
            aria-label={tr('renameChat')}
            value={value}
            onChange={(e) => edit(e.target.value)}
            maxLength={80}
          />
          <button disabled={busy || !value.trim()} aria-label={tr('saveName')}>
            <Check />
          </button>
          <button type="button" aria-label={tr('cancel')} onClick={dismiss}>
            <X />
          </button>
        </form>
      ) : (
        <>
          {children}
          <div className="rowActions">
            {project && (
              <button
                title={tr('newProjectChat')}
                aria-label={tr('newProjectChat')}
                onClick={() => project.create(false)}
              >
                <Plus />
              </button>
            )}
            {chat && admin && (
              <>
                <button
                  className="rowQuick"
                  disabled={busy}
                  title={pin}
                  aria-label={pin}
                  onClick={() => submit({ pinned: !chat.pinned })}
                >
                  <PinIcon />
                </button>
                <button
                  className="rowQuick"
                  disabled={busy}
                  title={archive}
                  aria-label={archive}
                  onClick={() => submit({ archived: !chat.archived })}
                >
                  <ArchiveIcon />
                </button>
              </>
            )}
            {(admin || chat) && (
              <button
                ref={trigger}
                title={menuLabel}
                aria-label={menuLabel}
                aria-expanded={opened}
                onClick={() => (opened ? set('') : open())}
              >
                <Ellipsis />
              </button>
            )}
          </div>
          {opened && (
            <div
              ref={popup}
              popover="manual"
              className="rowPopup"
              role="group"
              aria-label={menuLabel}
              onKeyDown={menuKey}
            >
              {mode === 'copy' && chat ? (
                <>
                  <button onClick={() => set('menu')}>
                    <ChevronLeft />
                    {tr('copyMessage')}
                  </button>
                  <hr />
                  {copyItem(tr('copyTitle'), chat.title, <Type />)}
                  {copyItem(tr('copyChatId'), chat.id, <Hash />)}
                  {branch && copyItem(tr('copyBranchName'), branch, <GitBranch />)}
                  {manual && (
                    <label>
                      {tr('manualCopy')}
                      <input readOnly value={manual} onFocus={(e) => e.target.select()} />
                    </label>
                  )}
                </>
              ) : (
                <>
                  {project ? (
                    <>
                      <button
                        onClick={() => {
                          set('');
                          project.create(true);
                        }}
                      >
                        <GitBranch />
                        {tr('newWorktreeChat')}
                      </button>
                      {project.reveal && (
                        <button
                          onClick={() => {
                            dismiss();
                            project.reveal?.();
                          }}
                        >
                          <FolderOpen />
                          {tr('showInFinder')}
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {admin && (
                        <>
                          <button disabled={busy} onClick={() => submit({ pinned: !chat.pinned })}>
                            <PinIcon />
                            {pin}
                            <kbd aria-hidden="true">P</kbd>
                          </button>
                          <button onClick={rename}>
                            <Pencil />
                            {tr('renameChat')}
                            <kbd aria-hidden="true">R</kbd>
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => {
                          fallback('');
                          feedback('');
                          set('copy');
                        }}
                      >
                        <Copy />
                        {tr('copyMessage')}
                        <ChevronRight className="menuEnd" />
                      </button>
                      {admin && (
                        <>
                          <hr />
                          <button disabled={busy} onClick={() => submit({ archived: !chat.archived })}>
                            <ArchiveIcon />
                            {archive}
                            <kbd aria-hidden="true">A</kbd>
                          </button>
                        </>
                      )}
                    </>
                  )}
                  {admin && (
                    <>
                      <hr />
                      <button className="destructive" onClick={() => set('delete')}>
                        <Trash2 />
                        {tr(project ? 'removeSpace' : 'removeChat')}
                      </button>
                    </>
                  )}
                </>
              )}
              {error && <small role="alert">{error}</small>}
            </div>
          )}
          {mode === 'delete' && (
            <RemoveDialog
              name={project?.name ?? chat!.title}
              project={!!project}
              branch={branch}
              busy={busy}
              error={error}
              cancel={dismiss}
              submit={() => submit()}
            />
          )}
        </>
      )}
      {error && !opened && mode !== 'delete' && <small role="alert">{error}</small>}
    </div>
  );
}
export function Splitter({
  right = false,
  width,
  save,
}: {
  right?: boolean;
  width: number;
  save: (v: number) => void;
}) {
  const drag = useRef<number | null>(null);
  const [min, max] = right ? panelLimits.right : panelLimits.left;
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));
  const name = right ? '--right' : '--left';
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={right ? tr('rightWidth') : tr('leftWidth')}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className="split"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = width;
      }}
      onPointerMove={(e) => {
        if (drag.current === null) return;
        drag.current = clamp(right ? innerWidth - e.clientX : e.clientX);
        e.currentTarget.closest('main')!.style.setProperty(name, drag.current + 'px');
      }}
      onLostPointerCapture={(e) => {
        if (drag.current !== null) save(drag.current);
        drag.current = null;
        e.currentTarget.blur();
      }}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          save(clamp(width + ((e.key === 'ArrowRight') !== right ? 12 : -12)));
        }
      }}
    />
  );
}

import { isAdmin, names, statuses, type Turn, type Graph, type GraphPatch } from './index';
import { workerLabel } from './conversation';
export function workerRows(turns: Turn[]) {
  const latest = new Map<string, Turn>();
  for (const t of turns) if (t.slot && JSON.parse(t.detail || '{}').kind === 'worker') latest.set(t.slot, t);
  return [...latest.values()];
}
export function WorkerTree({
  participants = [],
  turns,
  selected,
  open,
}: {
  participants?: import('./index').Participant[];
  turns: Turn[];
  selected?: string;
  open: (t: Turn) => void;
}) {
  const rows = [...workerRows(turns), ...entrants(turns).filter((t) => !details(t).raceResult)];
  if (!rows.length) return null;
  return (
    <div className="workerTree">
      {rows.map((t) => {
        const label = details(t).race ? raceTitle(t) : names[t.provider] + ' · ' + workerLabel(t);
        const handle = JSON.parse(t.detail || '{}').handle ?? t.slot;
        const identity = participants.find((p) => p.graphId === t.graphId && p.handle === handle);
        const status = t.pending
          ? 'waiting_approval'
          : ['failed', 'cancelled', 'waiting_approval'].includes(t.status)
            ? t.status
            : (identity?.status ?? t.status);
        const description =
          (
            {
              blocked: tr('blocked'),
              waiting: tr('blocked'),
              idle: tr('idle'),
              queued: tr('queued'),
              retired: tr('retired'),
            } as Record<string, string>
          )[status] ?? statuses[status];
        return (
          <button
            key={t.slot}
            aria-pressed={selected === t.slot}
            title={label + ' · ' + description}
            data-status={status}
            onClick={() => open(t)}
          >
            <i className={'taskDot ' + status} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
