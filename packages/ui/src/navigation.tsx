import { useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import { panelLimits } from '../../desktop/src/index';
import {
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
export function TreeRow({
  children,
  title,
  project,
  mutate,
}: {
  children: ReactNode;
  project?: { name: string; create: (isolated: boolean) => void; reveal?: () => void };
  title?: string;
  mutate: (title?: string) => Promise<boolean>;
}) {
  const [mode, set] = useState(''),
    [value, edit] = useState(''),
    [busy, lock] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const menuLabel = tr(project ? 'projectMenu' : 'threadMenu');
  const opened = mode === 'menu' || mode === 'delete';
  function dismiss() {
    set('');
    trigger.current?.focus({ preventScroll: true });
  }
  // The Chromium top layer is independent of the scrolling sidebar's clipping rect.
  useLayoutEffect(() => {
    if (!opened) return;
    const panel = popup.current!,
      anchor = trigger.current!;
    panel.showPopover();
    const box = anchor.getBoundingClientRect();
    const top =
      box.bottom + 5 + panel.offsetHeight <= innerHeight - 8
        ? box.bottom + 5
        : box.top - panel.offsetHeight - 5;
    panel.style.top = Math.max(8, top) + 'px';
    panel.style.left =
      Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, box.right - panel.offsetWidth)) + 'px';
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
      folders?.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      panel.hidePopover();
    };
  }, [mode, opened]);
  async function submit() {
    lock(true);
    try {
      if (await mutate(mode === 'edit' ? value : undefined)) set('');
    } finally {
      lock(false);
    }
  }
  return (
    <div
      className="treeRow"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          dismiss();
          e.stopPropagation();
        }
      }}
    >
      {mode === 'edit' ? (
        <form
          className="bar"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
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
          <button type="button" aria-label={tr('cancel')} onClick={() => set('')}>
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
            {isAdmin() && <button
              ref={trigger}
              title={menuLabel}
              aria-label={menuLabel}
              aria-expanded={opened}
              onClick={() => set(opened ? '' : 'menu')}
            >
              <Ellipsis />
            </button>}
          </div>
          {opened && (
            <div
              ref={popup}
              popover="manual"
              className="rowPopup"
              role="group"
              aria-label={menuLabel}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault();
                const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
                const current = buttons.indexOf(e.target as HTMLButtonElement);
                buttons[
                  (current + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                ]?.focus();
              }}
            >
              {mode === 'delete' ? (
                <>
                  <strong>{tr(project ? 'askRemoveProject' : 'askDeleteChat')}</strong>
                  <small>{project?.name ?? title}</small>
                  <div className="confirmRow">
                    <button onClick={dismiss}>{tr('cancel')}</button>
                    <button disabled={busy} onClick={submit}>
                      {tr(project ? 'confirmRemove' : 'confirmDelete')}
                    </button>
                  </div>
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
                      {project.reveal && <button
                        onClick={() => {
                          dismiss();
                          project.reveal?.();
                        }}
                      >
                        <FolderOpen />
                        {tr('showInFinder')}
                      </button>}
                    </>
                  ) : (
                    <button
                      onClick={() => {
                        edit(title ?? '');
                        set('edit');
                      }}
                    >
                      <Pencil />
                      {tr('renameChat')}
                    </button>
                  )}
                  <button className="destructive" onClick={() => set('delete')}>
                    <Trash2 />
                    {tr(project ? 'removeSpace' : 'removeChat')}
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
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

import { isAdmin, names, statuses, type Turn } from './index';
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
