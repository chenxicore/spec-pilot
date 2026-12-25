import { useEffect, useState } from 'react';
import { api } from './index';
export type Tree = { entries: { path: string; directory: boolean }[]; truncated: boolean };
export type Changes = {
  files: { path: string; diff: string; id?: string; kind: string }[];
  truncated: boolean;
};
export function resource(
  space: string,
  kind: 'diff' | 'file' | 'tree',
  treeId?: string,
  params: Record<string, string> = {},
) {
  const query = new URLSearchParams(params);
  if (treeId) query.set('treeId', treeId);
  return `workspaces/${space}/${kind}?${query}`;
}
// Only one in-flight request per view. Never render data from a previous workspace.
export function useLive<T>(url: string, interval = 3000, paused = false): { data?: T; error?: string } {
  const [state, set] = useState<{ url: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!url || paused) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const data = await api<T>(url, undefined, 'GET', controller.signal);
        if (!controller.signal.aborted) set({ url, data });
      } catch (e) {
        if (!controller.signal.aborted) set({ url, error: (e as Error).message });
      }
      if (!controller.signal.aborted && interval) timer = window.setTimeout(load, interval);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, interval, paused]);
  return state?.url === url ? state : {};
}
export function fuzzy(path: string, query: string) {
  const value = path.toLowerCase();
  let i = 0;
  for (const c of query.toLowerCase()) {
    i = value.indexOf(c, i) + 1;
    if (!i) return false;
  }
  return true;
}
