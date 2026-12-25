import { useState, useEffect } from 'react';
import { Search, ChevronRight, Check } from 'lucide-react';
import { tr } from './i18n';
import { Highlight, useHits, type Hit } from './history-search';
export type Command = { hit?: Hit; title: string; group?: string; shortcut?: string; run: () => void };
function score(text: string, q: string) {
  const s = text.toLowerCase();
  if (!q || s === q) return 0;
  if (s.includes(q)) return 1 + s.indexOf(q);
  let n = 0;
  for (const c of q) {
    n = s.indexOf(c, n) + 1;
    if (!n) return Infinity;
  }
  return 100 + n;
}
export function Palette({
  commands,
  close,
  jump,
}: {
  commands: Command[];
  close: () => void;
  jump: (hit: Hit) => void;
}) {
  const [query, search] = useState(''),
    [index, select] = useState(0);
  const q = query.trim().toLowerCase();
  const hits = useHits(q);
  const items = commands
    .map((c) => ({ c, rank: Math.min(score(c.title, q), score((c.group ?? '') + ' ' + c.title, q) + 10) }))
    .filter((r) => isFinite(r.rank))
    .sort((a, b) => a.rank - b.rank);
  for (const hit of hits)
    items.push({
      rank: 200,
      c: { hit, title: hit.snippet, group: hit.agent || hit.workspace, run: () => jump(hit) },
    });
  useEffect(() => {
    document.getElementById('action-' + index)?.scrollIntoView({ block: 'nearest' });
  }, [index, query]);
  function choose(item: Command) {
    close();
    item.run();
  }
  return (
    <div
      className="scrim commandLayer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div role="dialog" className="palette" aria-label={tr('palette')} aria-modal="true">
        <div className="bar">
          <Search />
          <input
            aria-label={tr('findCommand')}
            role="combobox"
            aria-controls="commands"
            aria-expanded="true"
            aria-activedescendant={items.length ? 'action-' + index : undefined}
            autoFocus
            placeholder={tr('findCommand')}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !items.length) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                select((index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length);
              }
              if (e.key === 'Enter' && items[index]) {
                e.preventDefault();
                choose(items[index].c);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div role="listbox" id="commands">
          {!items.length && <p>{tr('noMatches')}</p>}
          {items.map(({ c }, i) => (
            <button
              key={i}
              id={'action-' + i}
              role="option"
              aria-selected={index === i}
              onClick={() => choose(c)}
            >
              <ChevronRight />
              {c.hit ? <Highlight hit={c.hit} /> : <span>{c.title}</span>}
              <small className="end">{c.group}</small>
              {c.shortcut && <kbd>{c.shortcut}</kbd>}
              {i === index && <Check />}
            </button>
          ))}
        </div>
        <small>
          <kbd>↑ ↓</kbd> {tr('navigate')}　<kbd>↵</kbd> {tr('runAction')}
        </small>
      </div>
    </div>
  );
}
