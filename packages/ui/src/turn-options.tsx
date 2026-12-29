import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Check, Star, Plus, ChevronDown, RefreshCw, Search } from 'lucide-react';
import { CustomModel, preloadModels, useModels, type Catalog } from './model-choice';
import {
  families,
  familyFor,
  levelOf,
  levels,
  pickModel,
  shortcutIndex,
  toggleFavorite,
  type Family,
  type Favorite,
  type Level,
} from './model-families';
import type { Effort } from './navigation';
import { PickerIcon } from './picker-icon';
import type { Turn } from './index';
import { tr } from './i18n';
import type { Skill } from './capabilities';
import type { ProviderInfo } from './agents';

export function slashItems(
  items: Skill[],
  query: string,
  selected: string[],
  context?: string,
  books: Pick<import('./playbooks').Book, 'slug' | 'name' | 'summary'>[] = [],
) {
  const commands = [
    { key: '/review', name: '/review', source: tr('reviewDescription') },
    {
      key: '/clear',
      name: '/clear',
      source: tr('clearDescription') + (context ? ' · ' + tr('contextUsage') + ' ' + context : ''),
    },
    { key: '/race', name: '/race', source: tr('raceHint') },
    { key: '/discuss', name: '/discuss', source: tr('discussHint') },
  ];
  const q = query.toLowerCase();
  const match = (text: string) => text.toLowerCase().includes(q);
  const teams = books
    .filter((b) => match(b.slug + ' ' + b.name))
    .map((b) => ({
      key: '/' + b.slug,
      name: '/' + b.slug,
      source: [b.name, b.summary].filter(Boolean).join(' · '),
    }));
  if (!books.length && ['', 'team', '团队', '创建'].includes(q))
    teams.push({ key: 'create-team', name: tr('newBook'), source: tr('createTeamHint') });
  return [
    ...commands.filter((c) => match(c.name)).map((c) => ({ ...c, group: 'command' as const })),
    ...teams.map((t) => ({ ...t, group: 'team' as const })),
    ...items
      .filter(
        (s) =>
          s.enabled &&
          (s.source === 'personal' || s.source === 'workspace' || (s.source === 'built-in' && s.explicit)) &&
          !selected.includes(s.key) &&
          match(s.name + ' ' + s.key),
      )
      .slice(0, 20)
      .map((s) => ({
        group: 'skill' as const,
        key: s.key,
        name: s.name,
        source: s.description.split('\n')[0].slice(0, 100),
      })),
  ];
}

export function usageDetails(turns: Turn[], turn = turns.at(-1)) {
  const u = turn?.usage ? JSON.parse(turn.usage) : undefined;
  const reported = turns.filter((t) => t.usage).map((t) => JSON.parse(t.usage!));
  const sum =
    reported.length === turns.length && reported.length && reported.every((r) => r.cachedInputTokens != null)
      ? reported.reduce((n, r) => n + r.cachedInputTokens, 0)
      : undefined;
  return {
    cache: u?.cachedInputTokens,
    total: sum,
    context:
      u?.contextWindow > 0 && u.inputTokens != null
        ? Math.round((u.inputTokens * 100) / u.contextWindow) + '%'
        : undefined,
  };
}
type Props = {
  agents: ProviderInfo[];
  agent?: ProviderInfo;
  model?: string;
  effort?: Effort;
  running: boolean;
  locked?: boolean;
  change: (d: { agent?: string; model?: string; effort?: Effort }) => void;
  ariaLabel?: string;
  row?: boolean;
  onOpen?: (open: boolean) => void;
  settings?: () => void;
  favorites: Favorite[];
  saveFavorites: (value: Favorite[]) => void;
};
type Row = Family & { provider: string };
type List = { items: Family[]; source: Catalog['source'] };
export function pickerRows(
  allowed: ProviderInfo[],
  lists: Record<string, List>,
  favorites: Favorite[],
  tab: string,
  provider: string,
  q: string,
) {
  const starred = tab === 'stars';
  const rows: Row[] = [];

  if (starred) {
    for (const f of favorites) {
      const a = allowed.find((p) => p.id === f.provider);
      if (!a?.matrix.modelSelection || (a.id.startsWith('local-') && !a.models?.includes(f.model))) continue;
      const group =
        familyFor(lists[a.id]?.items ?? [], f.model) ?? families([{ id: f.model, label: f.label }])[0];
      if ((a.name + ' ' + f.label + ' ' + f.model).toLowerCase().includes(q))
        rows.push({ ...group, provider: a.id, id: f.model });
    }
  } else {
    for (const p of allowed) {
      if (!q && p.id !== provider) continue;
      for (const row of lists[p.id]?.items ?? []) {
        if (
          !q ||
          [p.name, row.label, row.id, ...Object.values(row.levels)].join(' ').toLowerCase().includes(q)
        )
          rows.push({ ...row, provider: p.id });
      }
    }
  }
  return rows;
}
function levelName(level: Level) {
  return level === 'xhigh' ? tr('thinkingExtra') : level[0].toUpperCase() + level.slice(1);
}
export function TurnOptions({
  agents,
  agent,
  model,
  effort,
  running,
  locked,
  settings,
  ariaLabel,
  row,
  change,
  onOpen,
  favorites,
  saveFavorites,
}: Props) {
  const [open, toggle] = useState(false),
    [tab, show] = useState(''),
    [query, search] = useState(''),
    [detail, expand] = useState(false);
  const lists = useModels();
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null);
  const provider = agent?.id ?? '',
    starred = tab === 'stars';
  const canPick = !!agent?.matrix.modelSelection;
  const selected =
      familyFor(lists[provider]?.items ?? [], model) ??
      (provider !== 'pi' && model && /[-_](low|medium|high|xhigh)$/i.test(model)
        ? families([{ id: model, label: model }])[0]
        : undefined),
    level = levelOf(selected, model);
  const short = selected?.label ?? model?.split('/').at(-1);
  const strength = level ? levelName(level) : effort ? tr(effort) : undefined;
  const label = [agent?.name || tr('noAgent'), short ?? (settings ? undefined : tr('defaultModel'))]
    .filter(Boolean).join(' · ');
  const caption = [label, strength].filter(Boolean).join(' · ');
  const close = () => {
    toggle(false);
    trigger.current?.focus({ preventScroll: true });
  };
  function switchTab(next: string) {
    search('');
    expand(false);
    show(next === 'stars' ? next : '');
    if (next && next !== 'stars' && next !== provider)
      change({ agent: next, model: undefined, effort: undefined });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const box = panel.current!,
      button = trigger.current!,
      win = button.ownerDocument.defaultView!;
    const scroller = button.closest('.settingsScroll');
    if (win === window) {
      const pos = button.getBoundingClientRect();
      const width = Math.min(580, win.innerWidth - 20);
      box.style.width = width + 'px';
      const above = pos.top - 16, below = win.innerHeight - pos.bottom - 16;
      const up = above >= box.offsetHeight || above >= below;
      const left = scroller ? pos.right - width : pos.left;
      box.style.left = Math.max(10, Math.min(left, win.innerWidth - width - 10)) + 'px';
      if (up) box.style.bottom = win.innerHeight - pos.top + 6 + 'px';
      else box.style.top = pos.bottom + 6 + 'px';
      box.style.maxHeight = Math.floor(up ? above : below) + 'px';
    }
    input.current?.focus({ preventScroll: true });
    const hide = () => toggle(false);
    if (win === window) win.addEventListener('resize', hide);
    scroller?.addEventListener('scroll', hide);
    onOpen?.(true);
    return () => {
      win.removeEventListener('resize', hide);
      scroller?.removeEventListener('scroll', hide);
      onOpen?.(false);
    };
  }, [open, onOpen]);
  useLayoutEffect(() => {
    if (detail && open && input.current?.offsetParent === null)
      panel.current
        ?.querySelector<HTMLButtonElement>('.levelList button[aria-pressed=true]')
        ?.focus({ preventScroll: true });
  }, [detail, open]);
  const q = query.trim().toLowerCase();
  const allowed = locked ? agents.filter((p) => p.id === provider) : agents;
  const prefetch = allowed
    .filter((p) => p.matrix.modelSelection && p.runMode !== 'cli')
    .map((p) => p.id)
    .join(',');
  useEffect(() => {
    if (!open) return;
    for (const id of prefetch.split(',')) if (id) void preloadModels(id);
  }, [open, prefetch]);
  const rows = pickerRows(allowed, lists, favorites, tab, provider, q);
  function choose(row: Row) {
    if (locked) return;
    const same = row.provider === provider;
    const next = pickModel(row, !starred && same ? level : undefined, same ? effort : undefined);
    change({ agent: row.provider, ...next });
    if (starred) {
      close();
      return;
    }
    switchTab('');
    expand(true);
    input.current?.focus({ preventScroll: true });
  }
  const current = lists[provider];
  const pending = !starred && canPick && (!current || current.pending);
  const rail = (key: string, label: string, icon: React.ReactNode, active: boolean) => (
    <button
      type="button"
      key={key}
      role="tab"
      title={label}
      aria-label={label}
      aria-selected={active}
      data-provider={key}
      onClick={() => switchTab(key)}
    >
      {icon}
    </button>
  );
  const regular = !!provider && !starred;
  const order = ['codex', 'claude', 'opencode', 'antigravity', 'pi'];
  const position = (a: ProviderInfo) => (a.id.startsWith('local-') ? order.length : order.indexOf(a.id));
  const icons = [...allowed].sort((a, b) => position(a) - position(b));
  return (
    <div
      className="choice turnPicker"
      data-row={row}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false);
      }}
      onKeyDown={(e) => {
        if (!open || e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          close();
          return;
        }
        const index = shortcutIndex(e.key, (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey, rows.length);
        if (index >= 0) {
          e.preventDefault();
          e.stopPropagation();
          choose(rows[index]);
          return;
        }
        if (e.target === input.current && e.key === 'Enter' && rows.length) {
          e.preventDefault();
          choose(rows[0]);
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        if (
          (e.target as HTMLElement).tagName === 'INPUT' &&
          (e.target !== input.current || e.key === 'Home' || e.key === 'End')
        )
          return;
        e.preventDefault();
        const root =
          (e.target as HTMLElement).closest('.levelList,.pickerRail') ??
          panel.current!.querySelector('.pickerList');
        const items = Array.from(
          root?.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not(.starButton)') ?? [],
        );
        if (!items.length) return;
        const i = items.indexOf(e.target as HTMLButtonElement);
        const pos =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : e.key === 'ArrowDown'
                ? i + 1
                : i <= 0
                  ? items.length - 1
                  : i - 1;
        items[pos % items.length]?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={ariaLabel ?? 'Agent'}
        aria-description={caption}
        title={caption}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={running}
        onClick={() => {
          if (!open) switchTab('');
          toggle(!open);
        }}
      >
        {!row && <PickerIcon id={provider} />}
        <span>{label}</span>
        {strength && <small className="pickerDetail">{!row && ' · '}{strength}</small>}
        <ChevronDown />
      </button>
      {open && (
        <div
          ref={panel}
          className="menu turnPanel"
          role="dialog"
          aria-label={tr('pickModels')}
          data-levels={detail}
        >
          <div className="pickerRail" role="tablist" aria-label={tr('chatAgents')}>
            {!locked && rail('stars', tr('favorites'), <Star fill="currentColor" />, starred)}
            {icons.map((p) => rail(p.id, p.name, <PickerIcon id={p.id} />, regular && provider === p.id))}
            {settings && <button
              type="button"
              aria-label={tr('agentsPage')}
              title={tr('agentsPage')}
              onClick={() => {
                close();
                settings();
              }}
            >
              <Plus />
            </button>}
          </div>
          <div className="pickerTabs">
            <button aria-pressed={!detail} onClick={() => expand(false)}>
              {starred ? tr('favorites') : tr('model')}
            </button>
            <button aria-pressed={detail} onClick={() => expand(true)}>
              {tr('thinkingLevel')}
            </button>
          </div>
          <div className="pickerBody">
            <div className="modelSearch">
              <Search />
              <input
                ref={input}
                aria-label={tr('modelSearch')}
                placeholder={tr('modelSearch')}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {regular && canPick && (
                <button
                  type="button"
                  aria-label={tr('modelRefresh')}
                  title={tr('modelRefresh')}
                  aria-disabled={pending}
                  onClick={() => void preloadModels(provider, true)}
                >
                  <RefreshCw />
                </button>
              )}
            </div>
            <div className="pickerList" key={tab + provider + query} aria-busy={pending}>
              {regular && (
                <button
                  className="followDefault"
                  aria-pressed={!model}
                  disabled={locked}
                  onClick={() => {
                    change({ model: undefined, effort: undefined });
                    close();
                  }}
                >
                  <span>{tr('modelFollow')}</span>
                  {!model && <Check />}
                </button>
              )}
              {regular && current?.failed && current.items.length > 0 && (
                <small role="status">{tr('modelRetained')}</small>
              )}
              {regular && pending && !current?.items.length && <small role="status">{tr('loading')}</small>}
              {regular && !pending && current?.source === 'builtin' && <small>{tr('modelAlias')}</small>}
              {!pending && !rows.length && (canPick || starred) && (
                <small role="status">
                  {tr(
                    starred && !q
                      ? 'noFavorites'
                      : regular && current?.source === 'unavailable'
                        ? 'modelOffline'
                        : 'modelNone',
                  )}
                </small>
              )}
              {rows.map((r, i) => {
                const ids = starred ? [r.id] : [r.id, ...Object.values(r.levels)];
                const chosen = r.provider === provider && !!model && ids.includes(model);
                const id = chosen ? model : r.id;
                const favorite = favorites.find((f) => f.provider === r.provider && ids.includes(f.model));
                const name = allowed.find((a) => a.id === r.provider)?.name;
                return (
                  <div className="pickerRow" key={r.provider + ':' + r.id} data-selected={chosen}>
                    <button
                      className="family"
                      title={id}
                      disabled={locked}
                      aria-pressed={chosen}
                      onClick={() => choose(r)}
                    >
                      <PickerIcon id={r.provider} />
                      <span>{r.label}</span>
                      {chosen && <Check />}
                      {!Object.keys(r.levels).length && id !== r.label && <small>{id}</small>}
                    </button>
                    <button
                      type="button"
                      className="starButton"
                      aria-label={(favorite ? tr('unfavorite') : tr('favorite')) + ' ' + name + ' ' + r.label}
                      aria-pressed={!!favorite}
                      onClick={() => {
                        input.current?.focus({ preventScroll: true });
                        saveFavorites(
                          toggleFavorite(
                            favorites,
                            favorite ?? { provider: r.provider, model: id, label: r.label },
                          ),
                        );
                      }}
                    >
                      <Star fill={favorite ? 'currentColor' : 'none'} />
                    </button>
                    {i < 8 && <kbd>⌘{i + 1}</kbd>}
                  </div>
                );
              })}
            </div>
            {regular && canPick && !locked && !provider.startsWith('local-') && (
              <CustomModel
                key={provider + ':' + model}
                model={model}
                select={(id) => {
                  change({ model: id, effort: undefined });
                  close();
                }}
              />
            )}
          </div>
          <div className="levelList">
            <div>
              <span>{tr('thinkingLevel')}</span>
              <small title={short}>{short?.replace(/^Gemini /i, '') || agent?.name}</small>
            </div>
            {level && selected
              ? levels.map(
                  (key) =>
                    selected.levels[key] && (
                      <button
                        key={key}
                        data-level={key}
                        disabled={locked}
                        aria-pressed={level === key}
                        onClick={() => {
                          change(pickModel(selected, key));
                          close();
                        }}
                      >
                        {levelName(key)}
                        {level === key && <Check />}
                      </button>
                    ),
                )
              : provider
                ? (provider === 'pi'
                    ? [undefined, ...levels]
                    : ([undefined, 'low', 'medium', 'high'] as const)
                  ).map((value) => (
                    <button
                      key={value ?? 'default'}
                      data-level={value ?? 'default'}
                      aria-pressed={value === effort}
                      onClick={() => {
                        change({ effort: value });
                        close();
                      }}
                    >
                      {tr(value ?? 'default')}
                      {value === effort && <Check />}
                    </button>
                  ))
                : null}
          </div>
        </div>
      )}
    </div>
  );
}
