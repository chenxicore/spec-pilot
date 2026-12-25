import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanningRun } from "../../../src/domain/project/planning-progress";
import type { Deliverable, Project } from "../../../src/domain/project/types";
import { generateDeliverables, getPlanningProgress, getProjectDeliverables, ApiError } from "./api";

const pollMs = 1000;
const storageKey = (id: string) => `specpilot:active-plan:${id}`;
function remember(id: string, runId?: string) {
  try {
    if (runId) sessionStorage.setItem(storageKey(id), runId);
    else sessionStorage.removeItem(storageKey(id));
  } catch { /* Server progress can still be discovered without browser storage. */ }
}
function remembered(id: string) {
  try { return sessionStorage.getItem(storageKey(id)); } catch { return null; }
}

export function takeCompletedPlanningHandle(id: string) {
  if (!remembered(id)) return false;
  remember(id);
  return true;
}

/** POST owns generation. The read-only observer can reconnect after a refresh without issuing another POST. */
export function usePlanningProgress(projectId: string | undefined, onReady: (items: Deliverable[], updated?: Project) => void, observeLatest = false) {
  const [observedId, setObservedId] = useState<string>();
  const [run, setRun] = useState<PlanningRun | null>(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  const active = useRef(projectId);
  active.current = projectId;
  const attempt = useRef(0);
  const submitting = useRef<string | undefined>(undefined);
  const tracked = useRef<string | undefined>(undefined);

  useEffect(() => {
    const generation = ++attempt.current;
    submitting.current = undefined;
    tracked.current = undefined;
    setRun(null);
    setObservedId(undefined);
    if (!projectId) return;
    let disposed = false;
    const abort = new AbortController();
    void getPlanningProgress(projectId, abort.signal).then(({ run: snapshot }) => {
      if (disposed || generation !== attempt.current) return;
      if (!snapshot) {
        const lost = remembered(projectId);
        if (lost) setRun({ id: lost, projectId, startedAt: Date.now(), finishedAt: Date.now(), status: "failed", stage: "preparing", details: [], error: "这次生成的运行记录已中断。请重试以读取或生成方案。" });
        return;
      }
      if (snapshot.projectId !== projectId) return;
      if (!observeLatest && snapshot.status !== "running" && remembered(projectId) !== snapshot.id) return;
      tracked.current = snapshot.id;
      // Terminal success also goes through the observer to load the saved document.
      setRun(snapshot.status === "completed" ? { ...snapshot, status: "running" } : snapshot);
    }).catch(() => { /* An unavailable progress endpoint does not start generation. */ }).finally(() => {
      if (!disposed) setObservedId(projectId);
    });
    return () => { disposed = true; abort.abort(); };
  }, [projectId, observeLatest]);

  const start = useCallback(async (project: Project) => {
    const id = project.id;
    if (active.current !== id || submitting.current) return;
    const token = ++attempt.current;
    const runId = crypto.randomUUID();
    const initial: PlanningRun = { id: runId, projectId: id, startedAt: Date.now(), status: "running", stage: "preparing", details: [] };
    const current = () => active.current === id && attempt.current === token;
    submitting.current = runId;
    tracked.current = runId;
    remember(id, runId);
    setRun(initial);
    try {
      const result = await generateDeliverables(id, runId);
      if (!current()) return;
      remember(id);
      setRun(null);
      ready.current(result.deliverables, result.project);
    } catch (error) {
      if (!current()) return;
      const last = await getPlanningProgress(id).catch(() => null);
      if (!current()) return;
      const snapshot = last?.run;
      if (snapshot && snapshot.projectId === id && (snapshot.id === runId || (error instanceof ApiError && error.code === 'GENERATION_RUNNING'))) {
        tracked.current = snapshot.id;
        remember(id, snapshot.id);
        setRun(snapshot.status === 'completed' ? { ...snapshot, status: 'running' } : snapshot);
      } else {
        setRun({ ...initial, status: 'failed', finishedAt: Date.now(), error: error instanceof Error ? error.message : '方案生成请求未完成，请重试。' });
      }
    } finally {
      if (current()) submitting.current = undefined;
    }
  }, []);

  const watchedId = run?.projectId === projectId && run?.status === 'running' ? run.id : undefined;
  useEffect(() => {
    if (!projectId || !watchedId) return;
    let disposed = false;
    let timer: number | undefined;
    const abort = new AbortController();
    const current = () => !disposed && active.current === projectId && tracked.current === watchedId;
    async function poll() {
      try {
        const { run: snapshot } = await getPlanningProgress(projectId!, abort.signal);
        if (!current()) return;
        if (snapshot && snapshot.projectId === projectId && snapshot.id === watchedId) {
          if (snapshot.status === 'running') setRun(previous =>
            previous?.id === watchedId && previous?.status === 'running' ? snapshot : previous);
          // The originating POST supplies the final project and its documents atomically.
          else if (!submitting.current) {
            if (snapshot.status === 'failed') setRun(snapshot);
            else {
              const { deliverables } = await getProjectDeliverables(projectId!);
              if (!current()) return;
              if (deliverables.length) { remember(projectId!); setRun(null); ready.current(deliverables); return; }
            }
          }
        } else if (!submitting.current) {
          setRun(previous => previous && previous.id === watchedId ? { ...previous, status: 'failed', finishedAt: Date.now(), error: '本次生成记录已中断。请重试以读取或生成方案。' } : previous);
          return;
        }
      } catch { /* Keep the same observer across transient connection failures. */ }
      if (current()) timer = window.setTimeout(poll, pollMs);
    }
    void poll();
    return () => { disposed = true; abort.abort(); window.clearTimeout(timer); };
  }, [projectId, watchedId]);

  return { observing: Boolean(projectId && projectId !== observedId), run: run?.projectId === projectId ? run : null, start };
}
