import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, RefreshCw, Search, CornerDownLeft } from 'lucide-react';
import { families, validModel, type ModelOption as Option } from './model-families';
export { validModel } from './model-families';
import { api } from './index';
import { Choice } from './choice';
import { tr } from './i18n';

export type Catalog = { models: Option[]; source: 'builtin' | 'configured' | 'agent' | 'unavailable' };
export const endpoint = (provider: string) => 'providers/' + encodeURIComponent(provider) + '/models';
type Entry = Catalog & { items: ReturnType<typeof families>; pending: boolean; failed: boolean };
const empty: Entry = { models: [], items: [], pending: false, failed: false, source: 'unavailable' };

// One renderer session. A panel unmount must not abort another consumer's fetch.
export function modelStore(
  request = (url: string, signal: AbortSignal) => api<Catalog>(url, undefined, 'GET', signal),
  timeout = 20_000,
) {
  const listeners = new Set<() => void>();
  let snapshot: Record<string, Entry> = {};
  function publish(id: string, entry: Entry) {
    snapshot = { ...snapshot, [id]: entry };
    for (const notify of listeners) notify();
  }
  async function load(id: string, force = false) {
    const previous = snapshot[id] ?? empty;
    if (!id || previous.pending) return;
    publish(id, { ...previous, pending: true, failed: false });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const result = await request(endpoint(id) + (force ? '?refresh=1' : ''), controller.signal);
      if (controller.signal.aborted || result.source === 'unavailable' || !result.models.length)
        throw Error();
      publish(id, {
        ...result,
        items: id === 'pi' ? result.models.map((m) => ({ ...m, levels: {} })) : families(result.models),
        pending: false,
        failed: false,
      });
    } catch {
      publish(id, { ...previous, pending: false, failed: true });
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    load,
    get: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
const shared = modelStore();
export const preloadModels = shared.load;
export function useModels() {
  return useSyncExternalStore(shared.subscribe, shared.get, shared.get);
}
export function matching(items: Option[], query: string) {
  const q = query.trim().toLowerCase();
  return items.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q));
}
type Props = {
  provider: string;
  model?: string;
  label: string;
  change: (value?: string) => void;
  disabled?: boolean;
  onOpen?: (v: boolean) => void;
};
export function ModelChoice({ provider, model, label, change, disabled, onOpen }: Props) {
  return (
    <Choice
      key={provider}
      label={label}
      value={model ?? ''}
      display={model?.split('/').at(-1) || tr('defaultModel')}
      options={[]}
      disabled={disabled}
      change={(v) => change(v || undefined)}
      onOpenChange={onOpen}
      panel={(select) => <Models provider={provider} model={model} select={select} />}
    />
  );
}
function Models({
  provider,
  model,
  select,
}: {
  provider: string;
  model?: string;
  select: (v: string) => void;
}) {
  const catalog = useModels()[provider];
  const [query, search] = useState('');
  useEffect(() => {
    void preloadModels(provider);
  }, [provider]);
  const loading = !catalog || (catalog.pending && !catalog.models.length);
  const rows = matching(catalog?.models ?? [], query);
  return (
    <>
      <div className="modelSearch">
        <Search />
        <input
          data-search
          aria-label={tr('modelSearch')}
          placeholder={tr('modelSearch')}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === 'Enter' && query.trim() && rows.length) {
              e.preventDefault();
              select(rows[0].id);
            }
          }}
        />
        <button
          type="button"
          aria-label={tr('modelRefresh')}
          aria-disabled={catalog?.pending}
          onClick={() => void preloadModels(provider, true)}
        >
          <RefreshCw />
        </button>
      </div>
      <div className="modelRows" role="listbox" aria-label={tr('model')} aria-busy={catalog?.pending}>
        <button type="button" role="option" aria-selected={!model} onClick={() => select('')}>
          {tr('modelFollow')}
          {!model && <Check />}
        </button>
        {catalog?.failed && catalog.models.length > 0 && <small role="status">{tr('modelRetained')}</small>}
        {(loading || !rows.length || catalog?.source === 'builtin') && (
          <small role="status">
            {tr(
              loading
                ? 'loading'
                : catalog?.source === 'unavailable'
                  ? 'modelOffline'
                  : !rows.length
                    ? 'modelNone'
                    : 'modelAlias',
            )}
          </small>
        )}
        {rows.map(({ id, label }) => (
          <button
            type="button"
            role="option"
            key={id}
            title={id}
            aria-selected={model === id}
            onClick={() => select(id)}
          >
            <span>
              {label}
              {id !== label && <small>{id}</small>}
            </span>
            {model === id && <Check />}
          </button>
        ))}
      </div>
      {!provider.startsWith('local-') && <CustomModel model={model} select={select} />}
    </>
  );
}

export function CustomModel({ model, select }: { model?: string; select: (id: string) => void }) {
  const [custom, edit] = useState(model ?? '');
  const value = custom.trim(),
    invalid = !!value && !validModel(value);
  return (
    <div className="modelCustom">
      <input
        aria-label={tr('modelCustom')}
        placeholder={tr('modelCustom')}
        value={custom}
        maxLength={100}
        aria-invalid={invalid}
        title={invalid ? tr('modelInvalid') : undefined}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (value && !invalid) select(value);
          }
        }}
      />
      <button
        type="button"
        aria-label={tr('modelApply')}
        disabled={!value || invalid}
        onClick={() => select(value)}
      >
        <CornerDownLeft />
      </button>
    </div>
  );
}
