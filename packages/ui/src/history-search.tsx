import { useEffect, useState } from 'react';
import { api } from './index';
export type Hit = {
  graphId: string;
  nodeId?: string;
  workspaceId: string;
  workspace: string;
  agent: string;
  snippet: string;
  terms: string[];
  time: number;
};
export function useHits(q: string) {
  const [state, set] = useState<{ q: string; hits: Hit[] }>();
  useEffect(() => {
    if (!q || q.length > 100) return;
    let active = true;
    const timer = setTimeout(
      () =>
        api<Hit[]>('search?q=' + encodeURIComponent(q))
          .then((hits) => {
            if (active) set({ q, hits });
          })
          .catch(() => {
            if (active) set(undefined);
          }),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q]);
  return state?.q === q ? state.hits : [];
}
export function Highlight({ hit }: { hit: Hit }) {
  const parts = hit.snippet.split(
    new RegExp('(' + hit.terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'ig'),
  );
  return <span className="searchSnippet">{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</span>;
}
