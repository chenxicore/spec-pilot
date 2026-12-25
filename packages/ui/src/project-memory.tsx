import { useEffect, useState } from 'react';
import type { ProjectDecision, MemoryScope } from '../../../src/domain/project/project-memory';
import { api, type Turn } from './index';
import { tr } from './i18n';
import { ConfirmRemoval } from './capabilities';

type Records = { space: string; decisions: ProjectDecision[] };
export function useProjectMemory(space: string, fail: (e: Error) => void) {
  const [records, set] = useState<Records>();
  const [revision, refresh] = useState(0);
  const base = 'workspaces/' + space + '/';
  useEffect(() => {
    if (!space) return;
    let current = true;
    api<{ decisions: ProjectDecision[] }>(base + 'decisions')
      .then(({ decisions }) => {
        if (current) set({ space, decisions });
      })
      .catch((e) => {
        if (current) fail(e);
      });
    return () => {
      current = false;
    };
  }, [space, revision]);
  const visible = records?.space === space ? records : undefined;
  async function change(path: string, body?: object, method?: string) {
    await api(base + path, body, method);
    refresh((n) => n + 1);
  }
  return {
    active: visible?.decisions.filter((d) => d.status === 'active') ?? [],
    history: visible?.decisions.filter((d) => d.status !== 'active') ?? [],
    change,
  };
}
export type ProjectMemoryUI = ReturnType<typeof useProjectMemory>;
const scopes = {
  project: 'wholeProject',
  prd: 'scopePrd',
  technical: 'scopeTech',
  plan: 'scopePlan',
  prototype: 'scopePrototype',
  task: 'scopeTask',
} as const;
const scopeKey = (scope: MemoryScope) => (scope.kind === 'project' ? 'project' : scope.id);
export function DecisionForm({
  memory,
  close,
  previous,
  source,
}: {
  memory: ProjectMemoryUI;
  close?: () => void;
  previous?: ProjectDecision;
  source?: Turn;
}) {
  const [quote, cite] = useState(source?.prompt.slice(0, 500) ?? '');
  const [text, set] = useState(previous?.text ?? quote.slice(0, 300));
  const [busy, lock] = useState(false),
    [error, warn] = useState('');
  return (
    <form
      className="memoryForm"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close?.();
        }
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        lock(true);
        warn('');
        try {
          await memory.change(
            'decisions',
            {
              text,
              scope: previous?.scope ?? { kind: 'project' },
              ...(source
                ? { fromNodeId: source.id, quote }
                : previous
                  ? { op: 'supersede', targetId: previous.id }
                  : {}),
            },
            previous ? 'PATCH' : 'POST',
          );
          set('');
          lock(false);
          close?.();
        } catch (e) {
          warn((e as Error).message);
          lock(false);
        }
      }}
    >
      {source && (
        <label>
          {tr('memoryQuote')}
          <input required value={quote} maxLength={500} onChange={(e) => cite(e.target.value)} />
        </label>
      )}
      <div className="memoryLine">
        <input
          aria-label={tr('memoryText')}
          placeholder={tr('memoryText')}
          autoFocus={!!source || !!previous}
          required
          maxLength={300}
          disabled={busy}
          value={text}
          onChange={(e) => set(e.target.value)}
        />
        {(source || previous) && (
          <button type="button" onClick={close}>
            {tr('cancel')}
          </button>
        )}
        <button type="submit" className="skillPrimary" disabled={busy || !text.trim()}>
          {tr(source || previous ? 'saveSkill' : 'memoryAdd')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </form>
  );
}
export function MemoryCards({ memory }: { memory: ProjectMemoryUI }) {
  const [edit, open] = useState(''),
    [error, warn] = useState('');
  const close = () => open('');
  const fail = (e: Error) => warn(e.message);
  const summary = (d: ProjectDecision) => (
    <div className="memorySummary">
      <div title={d.text}>
        {d.scope.kind !== 'project' && <span>{tr(scopes[scopeKey(d.scope)])}</span>} {d.text}
      </div>
      <small title={d.source.quote}>
        {d.source.id.startsWith('manual:')
          ? tr('memoryManual')
          : tr('memoryQuote') + ' · ' + d.source.quote.slice(0, 60)}{' '}
        · {new Date(d.createdAt).toLocaleString()}
      </small>
      {d.reason && <small>{d.reason}</small>}
    </div>
  );
  return (
    <>
      <section className="prefCard memoryCard">
        <div className="prefTitle">
          <h3>{tr('memoryTitle')}</h3>
        </div>
        <small>{tr('memoryReset')}</small>
        <DecisionForm memory={memory} />
        {memory.active.map((d) => (
          <div key={d.id} className="memoryItem">
            {summary(d)}
            {edit === d.id ? (
              <DecisionForm memory={memory} previous={d} close={close} />
            ) : (
              <div className="prefActions">
                <button onClick={() => open(d.id)}>{tr('memoryEdit')}</button>
                <ConfirmRemoval
                  disabled={false}
                  label={tr('memoryRevoke')}
                  confirm={tr('confirmRevoke')}
                  remove={() =>
                    memory.change('decisions', { op: 'revoke', targetId: d.id }, 'PATCH').catch(fail)
                  }
                />
              </div>
            )}
          </div>
        ))}
        {!!memory.history.length && (
          <details>
            <summary>
              {tr('memoryHistory')} ({memory.history.length})
            </summary>
            {memory.history.map((d) => (
              <div key={d.id} className="memoryItem">
                <small>
                  {tr(d.status === 'revoked' ? 'wasRevoked' : 'wasSuperseded')} ·{' '}
                  {new Date(d.invalidatedAt!).toLocaleString()}
                </small>
                {summary(d)}
              </div>
            ))}
          </details>
        )}
      </section>
      {error && <small role="alert">{error}</small>}
    </>
  );
}
