import { TaskChangeDecision, taskCheckConclusion } from "./TaskChangeDecision";
import { Card, Listy, Spin, Tabs, Tag, Flex, Typography, Alert, Button } from "antd";
import "./antd-navigation.css";
import { DeferredPanel, confirmWorkbenchAction, WorkbenchButton, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchForm, WorkbenchInput, WorkbenchSelect, WorkbenchTextArea, WorkbenchSurface, WorkbenchEmpty } from "./antd-controls";
import { AgentCallRecords } from './AgentCallRecords';
import {
  ArrowRight,
  Bot,
  FileText,
  Play,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { lazy, useEffect, useRef, useState } from "react";
import { agentQueueGate } from "../../../src/domain/project/agent-task-readiness";
import type {
  AgentState,
  AgentTask,
  AgentTaskPage,
  AgentTaskQueryFilter,
  Deliverable,
  FileChange,
  Project,
  ProjectReleaseReadiness,
  ProjectRuntimeConfig,
  ProjectRuntimeProcess,
  RuntimeReadiness,
} from "../../../src/domain/project/types";
import { AgentTaskDetailCache } from "./agentTaskDetailCache";
import {
  cancelAgentTask,
  createAgentTask,
  getAgentStatus,
  getAgentTask,
  getAgentTaskChange,
  getAgentTaskChanges,
  getAgentTasks,
  getAgentTaskValidations,
  getProjectDeliverables,
  getProjectReleaseReadiness,
  getProjectRuntime,
  getProjectRuntimeProcess,
  getProjectRuntimeReadiness,
  getProjectWorkspacePreview,
  projectWorkspacePreviewFileUrl,
  retryAgentTask,
  reviewAgentTaskFile as reviewAgentTaskFileApi,
  rollbackAgent,
  runAgentTask,
  saveProjectRuntime,
  updateAgentTaskMaterials,
} from "./api";
import {
  implementationTargetLabel,
  materialDisplayName,
  materialPurposeLabel,
  prototypeCheckLabels,
  prototypeReviewLabel,
  summarizeUserFacingRequest,
  workflowLabel,
} from "./materialHelpers";
import type { PrototypeCompareMode, PrototypeCompareViewport } from "./PrototypeComparePanel";

const LazyPrototypeComparePanel = lazy(() => import("./PrototypeComparePanel").then(({ PrototypeComparePanel }) => ({ default: PrototypeComparePanel })));
export type AgentTaskFilter = AgentTaskQueryFilter;
export type ExecutionTab = "overview" | "tasks" | "compare";
export type AgentConversationFocus = { taskId?: string; filePath?: string; tab?: ExecutionTab };

type AgentCenterPageProps = {
  project: Project | null;
  focus: AgentConversationFocus | null;
  onBack: () => void;
  onConfigureAgent: () => void;
  onViewChange?: (focus: AgentConversationFocus) => void;
};

export function AgentCenterPageV2(props: AgentCenterPageProps) {
  // A new project owns a new UI lifetime, even for A → B → A navigation.
  return <ProjectAgentCenter key={props.project?.id || "no-project"} {...props} />;
}

function ProjectAgentCenter({ project, focus, onBack, onConfigureAgent, onViewChange }: AgentCenterPageProps) {
  const currentProjectIdRef = useRef<string | null>(project?.id || null);
  useEffect(() => { currentProjectIdRef.current = project?.id || null; return () => { currentProjectIdRef.current = null; }; }, [project?.id]);
  const executionEntryRef = useRef<HTMLElement>(null);
  const [state, setState] = useState<AgentState | null>(null);
  const [executionTab, setExecutionTab] = useState<ExecutionTab>(() => focus?.tab || (focus?.taskId ? "tasks" : "overview"));
  useEffect(() => { executionEntryRef.current?.scrollIntoView?.({ block: "start" }); }, [project?.id, executionTab]);
  const [compareMode, setCompareMode] = useState<PrototypeCompareMode>("split");
  const [compareViewport, setCompareViewport] = useState<PrototypeCompareViewport>("desktop");
  const [prototypeDeliverable, setPrototypeDeliverable] = useState<Deliverable | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState(focus?.taskId || "");
  const selectedTaskIdRef = useRef(focus?.taskId || "");
  const taskSelectionModeRef = useRef<"automatic" | "manual">(focus?.taskId ? "manual" : "automatic");
  const loadedOlderTaskIdsRef = useRef(new Set<string>());
  const [taskFilter, setTaskFilter] = useState<AgentTaskFilter>("all");
  const [taskTitleQuery, setTaskTitleQuery] = useState("");
  const [debouncedTaskTitleQuery, setDebouncedTaskTitleQuery] = useState("");
  const [taskQueryPage, setTaskQueryPage] = useState<AgentTaskPage | null>(null);
  const taskQueryRequestRef = useRef(0);
  const [isLoadingTaskQuery, setIsLoadingTaskQuery] = useState(false);
  const [isLoadingOlderTasks, setIsLoadingOlderTasks] = useState(false);
  const [selectedChangePath, setSelectedChangePath] = useState(focus?.filePath || "");
  const requestedFileRef = useRef({ taskId: focus?.taskId || "", path: focus?.filePath || "" });
  const [selectedTaskDetail, setSelectedTaskDetail] = useState<AgentTask | null>(null);
  useEffect(() => { setDiffOpen(false); }, [selectedTaskId, executionTab]);
  const [taskDetailUnavailable, setTaskDetailUnavailable] = useState("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffError, setDiffError] = useState(false);
  const [selectedChangeDetail, setSelectedChangeDetail] = useState<{ taskId: string; change: FileChange } | null>(null);
  const taskDetailCacheRef = useRef(new AgentTaskDetailCache<AgentTask>());
  const [newTask, setNewTask] = useState("");
  const [newTaskPaths, setNewTaskPaths] = useState("");
  const [newTaskCriteria, setNewTaskCriteria] = useState("");
  const [showMaintenanceForm, setShowMaintenanceForm] = useState(false);
  const [showTaskFormDetails, setShowTaskFormDetails] = useState(false);
  const maintenanceInputRef = useRef<HTMLInputElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [runtime, setRuntime] = useState<ProjectRuntimeConfig | null>(null);
  const [runtimeProcess, setRuntimeProcess] = useState<ProjectRuntimeProcess | null>(null);
  const [projectReadiness, setProjectReadiness] = useState<RuntimeReadiness | null>(null);
  const [releaseReadiness, setReleaseReadiness] = useState<ProjectReleaseReadiness | null>(null);
  const [workspacePreview, setWorkspacePreview] = useState<{ available: boolean; entryPath?: string; reason: string } | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState("");
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([]);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const statusRequestRef = useRef(0);
  const fullStatusRequestRef = useRef(0);
  const fullStatusPendingRef = useRef(false);
  const streamEpochRef = useRef(0);

  useEffect(() => {
    if (showMaintenanceForm && executionTab === "tasks") maintenanceInputRef.current?.focus();
  }, [showMaintenanceForm, executionTab]);

  useEffect(() => {
    if (!state?.tasks.some((task) => task.status === "running")) return;
    setClockNow(Date.now());
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state?.tasks.some((task) => task.status === "running")]);

  function applyAgentState(next: AgentState) {
    if (currentProjectIdRef.current !== next.projectId) return;
    setState((current) => mergeAgentStateWindow(current, next, loadedOlderTaskIdsRef.current));
    setTaskQueryPage((current) => current ? { ...current, tasks: current.tasks.map((task) => next.tasks.find((item) => item.id === task.id) || task) } : current);
    if (taskSelectionModeRef.current === "manual" && selectedTaskIdRef.current) return;
    const current = next.tasks.find((task) => task.id === selectedTaskIdRef.current);
    const preferred = preferredAgentTask(next.tasks);
    const selected = !current || preferred?.status === "running" && current.status !== "running" ? preferred?.id || "" : current.id;
    selectedTaskIdRef.current = selected;
    setSelectedTaskId(selected);
  }

  async function loadStatus(quiet = false, pollOnly = false) {
    if (!project || currentProjectIdRef.current !== project.id) return;
    // A status-only fallback must not invalidate the initial configuration
    // response; otherwise a slow settings request leaves this view empty.
    if (pollOnly && fullStatusPendingRef.current) return;
    const requestProjectId = project.id;
    const requestId = ++statusRequestRef.current;
    const fullRequestId = pollOnly ? 0 : ++fullStatusRequestRef.current;
    if (!pollOnly) fullStatusPendingRef.current = true;
    const requestTaskId = selectedTaskIdRef.current;
    if (!quiet) setIsBusy(true);
    setError("");
    try {
      if (pollOnly) {
        const next = await getAgentStatus(requestProjectId, requestTaskId);
        if (requestId !== statusRequestRef.current || currentProjectIdRef.current !== requestProjectId) return;
        applyAgentState(next);
        return;
      }
      const [next, nextRuntime, nextProcess, readiness, preview, deliverableResult, release] = await Promise.all([getAgentStatus(requestProjectId, requestTaskId), getProjectRuntime(requestProjectId), getProjectRuntimeProcess(requestProjectId), getProjectRuntimeReadiness(requestProjectId), getProjectWorkspacePreview(requestProjectId), getProjectDeliverables(requestProjectId), getProjectReleaseReadiness(requestProjectId).catch(() => null)]);
      if (requestId !== statusRequestRef.current || currentProjectIdRef.current !== requestProjectId) return;
      applyAgentState(next); setRuntime(nextRuntime); setRuntimeProcess(nextProcess); setProjectReadiness(readiness); setWorkspacePreview(preview); setPrototypeDeliverable(deliverableResult.deliverables.find((item) => item.id === "prototype") || null); setReleaseReadiness(release);
    }
    catch (requestError) { if (requestId === statusRequestRef.current && currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "执行状态加载失败"); }
    finally {
      if (!pollOnly && fullRequestId === fullStatusRequestRef.current) fullStatusPendingRef.current = false;
      if (!quiet && fullRequestId === fullStatusRequestRef.current && currentProjectIdRef.current === requestProjectId) setIsBusy(false);
    }
  }

  useEffect(() => { setRuntimeProcess(null); }, [project?.id]);
  useEffect(() => {
    if (!project || !runtimeProcess || !["starting", "running"].includes(runtimeProcess.status) && runtimeProcess.repair?.status !== "running") return;
    let active = true;
    let pending = false;
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void getProjectRuntimeProcess(project.id).then(next => {
        if (active && currentProjectIdRef.current === project.id) setRuntimeProcess(next);
      }).catch(() => undefined).finally(() => { pending = false; });
    }, 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [project?.id, runtimeProcess?.status, runtimeProcess?.repair?.status]);
  useEffect(() => {
    setTaskFilter("all"); setTaskTitleQuery(""); setDebouncedTaskTitleQuery(""); setTaskQueryPage(null);
    taskSelectionModeRef.current = focus?.taskId ? "manual" : "automatic";
    selectedTaskIdRef.current = focus?.taskId || "";
    requestedFileRef.current = { taskId: selectedTaskIdRef.current, path: focus?.filePath || "" };
    setExecutionTab(focus?.tab || (focus?.taskId ? "tasks" : "overview"));
    setSelectedTaskId(selectedTaskIdRef.current);
    setSelectedChangePath(requestedFileRef.current.path);
    setDiffOpen(false);
  }, [project?.id, focus]);
  useEffect(() => { statusRequestRef.current += 1; void loadStatus(); }, [project?.id]);
  useEffect(() => { setSelectedMaterialIds(project?.materials.flatMap((material) => material.id ? [material.id] : []) || []); }, [project?.id]);
  useEffect(() => { loadedOlderTaskIdsRef.current.clear(); taskDetailCacheRef.current.clear(); setState(null); setSelectedTaskDetail(null); setSelectedChangeDetail(null); setWorkspacePreview(null); setPrototypeDeliverable(null); setCompareMode("split"); setCompareViewport("desktop"); }, [project?.id]);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedTaskTitleQuery(taskTitleQuery.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [taskTitleQuery]);
  useEffect(() => {
    if (!project) return;
    const queryActive = taskFilter !== "all" || Boolean(debouncedTaskTitleQuery);
    const requestId = ++taskQueryRequestRef.current;
    if (!queryActive) { setTaskQueryPage(null); setIsLoadingTaskQuery(false); return; }
    setIsLoadingTaskQuery(true); setError("");
    void getAgentTasks(project.id, undefined, 20, taskFilter, debouncedTaskTitleQuery).then((page) => {
      if (requestId !== taskQueryRequestRef.current) return;
      setTaskQueryPage(page);
      const selected = page.tasks.some((task) => task.id === selectedTaskIdRef.current) ? selectedTaskIdRef.current : page.tasks[0]?.id || "";
      selectedTaskIdRef.current = selected;
      setSelectedTaskId(selected);
    }).catch((requestError) => { if (requestId === taskQueryRequestRef.current) { setTaskQueryPage(null); setError(requestError instanceof Error ? requestError.message : "任务查询失败"); } }).finally(() => { if (requestId === taskQueryRequestRef.current) setIsLoadingTaskQuery(false); });
  }, [project?.id, taskFilter, debouncedTaskTitleQuery]);
  useEffect(() => {
    const task = state?.tasks.find((item) => item.id === selectedTaskId) || taskQueryPage?.tasks.find((item) => item.id === selectedTaskId);
    if (!task || !project) return;
    setSelectedMaterialIds(task.materialIds !== undefined ? task.materialIds : project.materials.flatMap((material) => material.id ? [material.id] : []));
  }, [selectedTaskId, state?.tasks.find((task) => task.id === selectedTaskId)?.id, taskQueryPage?.tasks.find((task) => task.id === selectedTaskId)?.id]);
  useEffect(() => {
    if (!project || !selectedTaskId) { setSelectedTaskDetail(null); return; }
    let active = true;
    setTaskDetailUnavailable("");
    setSelectedTaskDetail((current) => current?.id === selectedTaskId ? current : null);
    const summary = state?.tasks.find((item) => item.id === selectedTaskId);
    const cacheKey = `${selectedTaskId}:${summary?.status || ""}:${summary?.progress ?? ""}`;
    const cached = taskDetailCacheRef.current.peek(cacheKey);
    function showTask(task: AgentTask) {
      setSelectedTaskDetail(task);
      const requested = requestedFileRef.current.taskId === task.id ? requestedFileRef.current.path : "";
      const path = (task.changes?.some(change => change.path === requested) ? requested : "") || task.changes?.find(change => !change.review || change.review === "pending")?.path || task.changes?.[0]?.path || "";
      setSelectedChangePath(path);
    }
    if (cached) {
      showTask(cached);
      return () => { active = false; };
    }
    const request = taskDetailCacheRef.current.get(cacheKey, () => Promise.all([getAgentTask(project.id, selectedTaskId), getAgentTaskChanges(project.id, selectedTaskId).catch(() => ({ changes: [] })), getAgentTaskValidations(project.id, selectedTaskId).catch(() => ({ validations: [] }))]).then(([detail, changes, validationData]) => {
      const taskChanges = changes?.changes?.length ? changes.changes : detail.task.changes;
      const taskValidations = validationData?.validations?.length ? validationData.validations : detail.task.validations;
      return { ...detail.task, changes: taskChanges, validations: taskValidations };
    }));
    void request.then((task) => {
      if (!active) return;
      showTask(task);
    }).catch(() => { if (active) { setSelectedTaskDetail(null); setTaskDetailUnavailable(selectedTaskId); } });
    return () => { active = false; };
  }, [project?.id, selectedTaskId, focus, state?.tasks.find((task) => task.id === selectedTaskId)?.status, state?.tasks.find((task) => task.id === selectedTaskId)?.progress]);
  useEffect(() => {
    setDiffError(false);
    if (!diffOpen || !project || !selectedTaskId || !selectedChangePath) { setSelectedChangeDetail(null); return; }
    let active = true;
    setSelectedChangeDetail(null);
    void getAgentTaskChange(project.id, selectedTaskId, selectedChangePath)
      .then(({ change }) => { if (active) setSelectedChangeDetail({ taskId: selectedTaskId, change }); })
      .catch(() => { if (active) setDiffError(true); });
    return () => { active = false; };
  }, [diffOpen, project?.id, selectedTaskId, selectedChangePath, selectedTaskDetail?.status]);
  useEffect(() => {
    if (!project) return;
    const requestProjectId = project.id;
    const streamEpoch = ++streamEpochRef.current;
    let fallbackTimer: number | undefined;
    let fallbackPending = false;
    const enablePollingFallback = () => {
      if (streamEpoch !== streamEpochRef.current || currentProjectIdRef.current !== requestProjectId || fallbackTimer !== undefined) return;
      fallbackTimer = window.setInterval(() => {
        if (fallbackPending) return;
        fallbackPending = true;
        void loadStatus(true, true).finally(() => { fallbackPending = false; });
      }, 2000);
    };
    if (typeof EventSource === "undefined") {
      enablePollingFallback();
      return () => { streamEpochRef.current += 1; if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer); };
    }
    const eventTaskId = selectedTaskId;
    const source = new EventSource(`/api/projects/${encodeURIComponent(requestProjectId)}/agent/events${eventTaskId ? `?taskId=${encodeURIComponent(eventTaskId)}` : ""}`);
    source.onmessage = (event) => {
      if (streamEpoch !== streamEpochRef.current || currentProjectIdRef.current !== requestProjectId) return;
      try { applyAgentState(JSON.parse(event.data) as AgentState); }
      catch { enablePollingFallback(); }
    };
    source.onerror = () => { source.close(); enablePollingFallback(); };
    return () => { streamEpochRef.current += 1; source.close(); if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer); };
  }, [project?.id, selectedTaskId]);

  async function addTask() {
    if (!project || !newTask.trim() || isBusy || project.role === "acceptance-fixture") return;
    const allowedPaths = taskFormLines(newTaskPaths);
    const acceptanceCriteria = taskFormLines(newTaskCriteria);
    if (allowedPaths.length > 50 || allowedPaths.some(path => path.length > 500 || /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path))) {
      setError("修改范围最多 50 条，每条使用工作区相对路径，最多 500 字符。");
      return;
    }
    if (acceptanceCriteria.length > 20 || acceptanceCriteria.some(line => line.length > 500)) {
      setError("验收条件最多 20 条，每条最多 500 字符。");
      return;
    }
    const requestProjectId = project.id;
    setIsBusy(true); setError("");
    try {
      const next = await createAgentTask(requestProjectId, {
        title: newTask.trim(), materialIds: selectedMaterialIds,
        ...(allowedPaths.length ? { allowedPaths } : {}),
        ...(acceptanceCriteria.length ? { acceptanceCriteria } : {})
      });
      if (currentProjectIdRef.current !== requestProjectId) return;
      applyAgentState(next);
      setTaskFilter("all"); setTaskTitleQuery(""); setDebouncedTaskTitleQuery("");
      openExecutionView("tasks", next.tasks[0]?.id || "");
      setNewTask(""); setNewTaskPaths(""); setNewTaskCriteria(""); setShowTaskFormDetails(false); setShowMaintenanceForm(false);
    }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务创建失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function executeNext() {
    if (!project) return;
    const requestProjectId = project.id;
    setIsBusy(true); setError("");
    try { const readiness = await getProjectRuntimeReadiness(requestProjectId); if (currentProjectIdRef.current !== requestProjectId) return; setProjectReadiness(readiness); if (!projectRuntimeReady(readiness)) { setError(projectReadinessReason(readiness)); return; } const next = await runAgentTask(requestProjectId); if (currentProjectIdRef.current !== requestProjectId) return; taskSelectionModeRef.current = "automatic"; applyAgentState(next); const selected = preferredAgentTask(next.tasks)?.id || ""; selectedTaskIdRef.current = selected; setSelectedTaskId(selected); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "Agent 执行失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function rollback() {
    if (!project) return;
    const requestProjectId = project.id;
    if (!await confirmWorkbenchAction("恢复执行前文件会撤销该检查点之后的工作区修改，并将关联任务转为可重新执行。是否继续？")) return;
    setIsBusy(true); setError("");
    try { const next = await rollbackAgent(requestProjectId); if (currentProjectIdRef.current !== requestProjectId) return; applyAgentState(next); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "回滚失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function saveRuntime() {
    if (!project || !runtime) return;
    const requestProjectId = project.id;
    setIsBusy(true); setRuntimeStatus("正在保存项目执行配置…"); setError("");
    try { const saved = await saveProjectRuntime(requestProjectId, runtime); if (currentProjectIdRef.current !== requestProjectId) return; setRuntime(saved); const [readiness, preview] = await Promise.all([getProjectRuntimeReadiness(requestProjectId), getProjectWorkspacePreview(requestProjectId)]); if (currentProjectIdRef.current !== requestProjectId) return; setProjectReadiness(readiness); setWorkspacePreview(preview); setRuntimeStatus("项目执行配置已保存"); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) { setError(requestError instanceof Error ? requestError.message : "项目执行配置保存失败"); setRuntimeStatus(""); } }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function retry(taskId: string) {
    if (!project) return;
    const requestProjectId = project.id;
    if (state?.tasks.find((task) => task.id === taskId)?.stale) { setError("该任务使用的实施上下文已经过期，请从最新任务包重新开始。"); return; }
    setIsBusy(true); setError("");
    try {
      const next = await retryAgentTask(requestProjectId, taskId);
      if (currentProjectIdRef.current !== requestProjectId) return;
      applyAgentState(next);
      openExecutionView("tasks", taskId);
    }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务重试失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function cancel(taskId: string) {
    if (!project) return;
    const requestProjectId = project.id;
    setIsBusy(true); setError("");
    try { const next = await cancelAgentTask(requestProjectId, taskId); if (currentProjectIdRef.current !== requestProjectId) return; applyAgentState(next); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务取消失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function saveQueuedTaskMaterials(taskId: string) {
    if (!project) return;
    const requestProjectId = project.id;
    setIsBusy(true); setError("");
    try { const next = await updateAgentTaskMaterials(requestProjectId, taskId, selectedMaterialIds); if (currentProjectIdRef.current !== requestProjectId) return; applyAgentState(next); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务素材范围保存失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function reviewChange(decision: "accepted" | "rejected") {
    if (!project || executionPaused || selectedTask?.status !== "awaiting-review" || !selectedChange || (selectedChange.review && selectedChange.review !== "pending")) return;
    const requestProjectId = project.id;
    if (selectedTask.stale || selectedChange.stale) return;
    if (decision === "rejected" && !await confirmWorkbenchAction(`撤回后，${selectedChange.path} 会恢复到任务执行前的状态，其他文件不受影响。是否继续？`)) return;
    setIsBusy(true); setError("");
    try { const next = await reviewAgentTaskFileApi(requestProjectId, selectedTask.id, selectedChange.path, decision); if (currentProjectIdRef.current !== requestProjectId) return; applyAgentState(next); taskDetailCacheRef.current.invalidateTask(selectedTask.id); const [detail, changes, validationData] = await Promise.all([getAgentTask(requestProjectId, selectedTask.id), getAgentTaskChanges(requestProjectId, selectedTask.id), getAgentTaskValidations(requestProjectId, selectedTask.id)]); if (currentProjectIdRef.current !== requestProjectId || selectedTaskIdRef.current !== selectedTask.id) return; setSelectedTaskDetail({ ...detail.task, changes: changes.changes, validations: validationData.validations }); setSelectedChangePath(changes.changes.find(item => !item.review || item.review === "pending")?.path || selectedChange.path); setDiffOpen(false); }
    catch (requestError) { if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "文件审阅失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  async function loadOlderTasks() {
    if (!project) return;
    const queryActive = taskFilter !== "all" || Boolean(debouncedTaskTitleQuery);
    const cursor = queryActive ? taskQueryPage?.nextCursor : state?.taskNextCursor;
    const hasMore = queryActive ? taskQueryPage?.hasMore : state?.hasMoreTasks;
    if (!hasMore || !cursor) return;
    const requestProjectId = project.id;
    const queryRequestId = taskQueryRequestRef.current;
    const isCurrent = () => currentProjectIdRef.current === requestProjectId && queryRequestId === taskQueryRequestRef.current;
    setIsLoadingOlderTasks(true); setError("");
    try {
      const page = await getAgentTasks(project.id, cursor, 20, taskFilter, debouncedTaskTitleQuery);
      if (!isCurrent()) return;
      if (queryActive) setTaskQueryPage((current) => current ? { ...page, tasks: mergeAgentTasks(current.tasks, page.tasks) } : page);
      else {
        page.tasks.forEach((task) => loadedOlderTaskIdsRef.current.add(task.id));
        setState((current) => current ? { ...current, tasks: mergeAgentTasks(current.tasks, page.tasks), taskNextCursor: page.nextCursor, hasMoreTasks: page.hasMore, taskStats: current.taskStats ? { ...current.taskStats, total: page.total } : current.taskStats } : current);
      }
    } catch (requestError) { if (isCurrent()) setError(requestError instanceof Error ? requestError.message : "更早任务加载失败"); }
    finally { if (currentProjectIdRef.current === requestProjectId) setIsLoadingOlderTasks(false); }
  }

  if (!project) return <section className="empty-agent"><div className="empty-agent-icon"><Bot size={28} /></div><div className="eyebrow">执行中心</div><Typography.Title level={1}>执行中心</Typography.Title><p>还没有正在执行的项目。先在工作台生成一套交付物，再把任务交给 Agent。</p><WorkbenchButton type="button" className="primary-button large" onClick={onBack}>返回工作台 <ArrowRight size={17} /></WorkbenchButton></section>;
  const tasks = state?.tasks || [];
  const taskStats = state?.taskStats;
  const taskTotal = taskStats?.total ?? tasks.length;
  const runningCount = taskStats?.status.running ?? tasks.filter((task) => task.status === "running").length;
  const doneCount = taskStats?.status.done ?? tasks.filter((task) => task.status === "done").length;
  const queuedCount = taskStats?.status.queued ?? tasks.filter((task) => task.status === "queued").length;
  const reviewCount = taskStats?.status["awaiting-review"] ?? tasks.filter((task) => task.status === "awaiting-review").length;
  const queueGate = agentQueueGate(tasks, { stats: taskStats });
  const attentionCount = taskStats ? taskStats.status.failed + taskStats.status.interrupted + taskStats.status.cancelled : tasks.filter((task) => ["failed", "interrupted", "cancelled"].includes(task.status)).length;
  const taskQueryActive = taskFilter !== "all" || Boolean(debouncedTaskTitleQuery);
  const filteredTasks = taskQueryActive ? taskQueryPage?.tasks || [] : tasks;
  const visibleTaskTotal = taskQueryActive ? taskQueryPage?.total || 0 : taskTotal;
  const taskWindowHasMore = taskQueryActive ? Boolean(taskQueryPage?.hasMore) : Boolean(state?.hasMoreTasks);
  const selectedTaskSummary = (taskQueryActive && executionTab === "tasks" ? filteredTasks : tasks).find(task => task.id === selectedTaskId);
  const selectedTask = selectedTaskSummary && selectedTaskDetail?.id === selectedTaskSummary.id ? {
    ...selectedTaskDetail,
    ...selectedTaskSummary,
    changes: selectedTaskDetail.changes,
    validations: (selectedTaskSummary.validations ?? selectedTaskDetail.validations)?.map((validation, index) => {
      const indexedDetail = selectedTaskDetail.validations?.[index];
      const detail = indexedDetail?.kind === validation.kind && indexedDetail.command === validation.command
        ? indexedDetail
        : selectedTaskDetail.validations?.find((item) => item.kind === validation.kind && item.command === validation.command);
      return { ...validation, output: detail?.output || [] };
    }),
    materialSnapshots: selectedTaskDetail.materialSnapshots,
    prototypeArtifact: selectedTaskDetail.prototypeArtifact
  } : selectedTaskSummary || (selectedTaskDetail?.id === selectedTaskId ? selectedTaskDetail : undefined);
  const selectedTaskUsesCurrentMaterials = selectedTask?.status === "queued";
  const selectedTaskMaterials = selectedTask?.materialSnapshots || (selectedTaskUsesCurrentMaterials ? (selectedTask.materialIds !== undefined ? project.materials.filter((material) => material.id && selectedTask.materialIds?.includes(material.id)) : project.materials) : []);
  const selectedTaskChanges = selectedTask?.changes || [];
  const selectedChangeMetadata = selectedChangePath ? selectedTaskChanges.find(change => change.path === selectedChangePath) : selectedTaskChanges[0];
  const loadedChange = selectedChangeDetail?.taskId === selectedTaskId ? selectedChangeDetail?.change : undefined;
  const selectedChange = selectedChangeMetadata && loadedChange?.path === selectedChangeMetadata.path
    ? { ...loadedChange, ...selectedChangeMetadata, diff: loadedChange.diff }
    : selectedChangeMetadata;
  const conclusion = selectedTask && taskCheckConclusion(selectedTask);
  const selectedTaskObservation = selectedTask ? agentTaskObservation(selectedTask, clockNow) : undefined;
  const workspaceHealth = projectReadiness?.workspace;
  const workspaceUnavailable = Boolean(workspaceHealth && ["missing", "not-directory"].includes(workspaceHealth.status));
  const runtimeReady = Boolean(projectReadiness && projectRuntimeReady(projectReadiness));
  const rollbackReady = Boolean(state?.rollback.canRollback && state.rollback.checkpointId && state.rollback.workspacePath);
  const executionPaused = project.role === "acceptance-fixture";
  const updateRuntime = (key: keyof ProjectRuntimeConfig, value: string | number | undefined) => setRuntime((current) => current ? { ...current, [key]: value } : current);
  const previewUrl = workspacePreview?.available && workspacePreview.entryPath ? projectWorkspacePreviewFileUrl(project.id, workspacePreview.entryPath) : "";
  const prototypeReferenceTask = (selectedTask?.prototypeArtifact ? selectedTask : undefined) || tasks.find((task) => task.prototypeArtifact);
  const liveProductUrl = runtimeProcess && ["starting", "running"].includes(runtimeProcess.status) && runtimeProcess.url ? runtimeProcess.url : previewUrl;
  const liveProductLabel = runtimeProcess && ["starting", "running"].includes(runtimeProcess.status) && runtimeProcess.url ? "真实运行进程" : previewUrl ? "当前工作区预览" : "尚无可预览成品";

  const canContinueQueue = !executionPaused && !isBusy && runtimeReady && (queueGate.kind === "ready" || (queueGate.kind === "unknown" && queuedCount > 0));

  function openExecutionView(tab: ExecutionTab, taskId = selectedTaskIdRef.current, filePath?: string) {
    const changingTask = taskId !== selectedTaskIdRef.current;
    if (taskId) taskSelectionModeRef.current = "manual";
    selectedTaskIdRef.current = taskId;
    if (changingTask) setSelectedTaskId(taskId);
    const path = filePath ?? (changingTask ? "" : selectedChangePath);
    requestedFileRef.current = { taskId, path };
    setSelectedChangePath(path);
    setExecutionTab(tab);
    onViewChange?.({ tab, taskId: taskId || undefined, filePath: tab === "tasks" && filePath ? filePath : undefined });
  }

  function openTaskReview(task: AgentTask) {
    setTaskFilter("all"); setTaskTitleQuery(""); setDebouncedTaskTitleQuery("");
    const pending = task.changes?.find(change => !change.review || change.review === "pending");
    openExecutionView("tasks", task.id, pending?.path || "");
  }

  async function openPendingReview() {
    const current = tasks.find(task => task.id === queueGate.taskId && task.status === "awaiting-review");
    if (current) { openTaskReview(current); return; }
    const requestProjectId = project?.id;
    if (!requestProjectId) return;
    setIsBusy(true); setError("");
    try {
      const page = await getAgentTasks(requestProjectId, undefined, 1, "review");
      if (currentProjectIdRef.current !== requestProjectId) return;
      if (page.tasks[0]) openTaskReview(page.tasks[0]);
      else setError("待审阅任务已更新，请刷新并查看当前状态。");
    } catch (requestError) {
      if (currentProjectIdRef.current === requestProjectId) setError(requestError instanceof Error ? requestError.message : "待审阅任务读取失败");
    } finally { if (currentProjectIdRef.current === requestProjectId) setIsBusy(false); }
  }

  function getNextAction(): { title: string; detail: string; taskTitle?: string; label?: string; action?: () => void } {
    if (queueGate.kind === "running") return { title: "查看正在运行的任务", detail: queueGate.message, label: "查看运行进度", action: () => openVerificationTask(queueGate.taskId || selectedTaskIdRef.current) };
    if (queueGate.kind === "review") return { title: "本次修改需要你确认", detail: `${reviewCount} 项待审阅${queuedCount ? ` · ${queuedCount} 项排队任务等待审阅结束` : ""}`, label: "确认本次修改", action: () => void openPendingReview() };
    if (executionPaused) return { title: "这个项目已暂停", detail: "已有的成果仍可查看。", label: "返回项目", action: onBack };
    if (queueGate.kind === "stale" || queueGate.kind === "dependency") return { title: "处理队列阻塞", detail: queueGate.message, label: "查看任务", action: () => openVerificationTask(queueGate.taskId || "") };
    if (attentionCount > 0) {
      const needsAttention = (task: AgentTask) => ["failed", "interrupted", "cancelled"].includes(task.status);
      const issue = selectedTask && needsAttention(selectedTask) ? selectedTask : tasks.find(needsAttention);
      return {
        title: `${attentionCount} 项任务需处理`,
        taskTitle: issue && taskListTitle(issue.title),
        detail: issue ? issue.failure?.message || taskStateLabel(issue) : "在任务列表中查看异常记录。",
        label: "查看异常任务",
        action: () => {
          openVerificationTask(issue?.id || "");
          setTaskFilter("attention");
        }
      };
    }
    if (queuedCount > 0 && !projectReadiness) return { title: "正在检查执行环境", detail: "检查完成后会显示可执行操作。" };
    if (queuedCount > 0 && !runtimeReady) return { title: "检查执行配置", detail: projectReadinessReason(projectReadiness!), label: workspaceUnavailable ? undefined : "设置 Agent", action: workspaceUnavailable ? undefined : onConfigureAgent };
    if (queuedCount > 0) return { title: "继续执行任务队列", detail: queueGate.kind === "unknown" ? queueGate.message : `还有 ${queuedCount} 个任务等待执行。`, label: "继续执行", action: () => void executeNext() };
    if (!taskTotal) return {
      title: "还没有实施任务", detail: "先写下要做的改动，再决定是否执行。", label: "新建维护任务",
      action: () => {
        setTaskFilter("all");
        setTaskTitleQuery("");
        setDebouncedTaskTitleQuery("");
        setShowMaintenanceForm(true);
        openExecutionView("tasks");
      }
    };
    const blocker = releaseReadiness?.items?.find(item => item.status === "blocked");
    if (blocker || (runtimeProcess?.checks?.status === "failed" && !runtimeProcess.staleChecks)) {
      return { title: "成果还没有通过检查", detail: blocker?.detail || "本次运行检查未通过，成果尚未确认。", label: "返回项目", action: onBack };
    }
    return { title: "任务进度已更新", detail: "回到项目查看当前成果，或在任务列表中查看各项进度。", label: "返回项目", action: onBack };
  }
  const nextAction = getNextAction();

  function openVerificationTask(taskId: string) {
    setTaskFilter("all"); setTaskTitleQuery(""); setDebouncedTaskTitleQuery("");
    openExecutionView("tasks", taskId);
  }

  function renderTaskMaterials(taskId?: string) {
    return <div className="task-material-options">
      <Flex className="agent-material-tags">{project?.materials.map(material => {
        const id = material.id;
        return id ? 
          <WorkbenchCheckbox key={id} checked={selectedMaterialIds.includes(id)} onChange={() => setSelectedMaterialIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])} >
          {materialDisplayName(material)} <small>{materialPurposeLabel(material.purpose)}</small>
        </WorkbenchCheckbox> : <span key={`${material.type}-${material.label}`}>{materialDisplayName(material)} <small>{materialPurposeLabel(material.purpose)}</small></span>;
      })}</Flex>
      {taskId && <WorkbenchButton type="button" className="ghost-button" disabled={isBusy} onClick={() => void saveQueuedTaskMaterials(taskId)}>保存任务素材范围</WorkbenchButton>}
    </div>;
  }

  return <section ref={executionEntryRef} className="agent-page" data-execution-tab={executionTab}>
    <div className="execution-toolbar">
      <div className="agent-head">
        <div><WorkbenchButton type="button" className="back-link" onClick={onBack}>← 返回完整项目</WorkbenchButton><h1 className="sr-only">项目执行</h1></div>
        <div className="agent-head-actions">
          <span className={`running-pill${projectReadiness && !runtimeReady ? " unavailable" : ""}`}><span className="status-dot" />{executionPaused ? "验收样本已暂停" : runningCount > 0 ? "后台执行中" : reviewCount > 0 ? "等待审阅" : !projectReadiness ? "检查 Agent…" : projectReadiness.status !== "ready" ? "Agent 不可用" : workspaceUnavailable ? "工作区不可用" : "执行空闲"}</span>
          {((executionTab !== "overview" && (queuedCount > 0 || queueGate.kind === "review") && !(executionTab === "tasks" && selectedTask?.status === "awaiting-review" && queueGate.kind === "review")) || (canContinueQueue && nextAction.label !== "继续执行")) && (queueGate.kind === "review" ? (
            <WorkbenchButton type="button" className="primary-button" disabled={isBusy} onClick={() => void openPendingReview()}><FileText size={15} />审阅变更</WorkbenchButton>
          ) : (
            <WorkbenchButton type="button" className="primary-button" title={queueGate.message} onClick={() => void executeNext()} disabled={!canContinueQueue}><Play size={15} />{executionPaused ? "队列已暂停" : "继续执行队列"}</WorkbenchButton>
          ))}
          <WorkbenchButton type="button" className="ghost-button" onClick={() => void loadStatus()} disabled={isBusy}><RotateCcw size={15} />刷新</WorkbenchButton>
        </div>
      </div>
      <nav className="execution-tabs" aria-label="项目执行视图">
        <Tabs activeKey={executionTab} tabBarGutter={4}
          items={[
            { key: "overview", label: "总览" },
            { key: "tasks", label: `任务${taskTotal > 0 ? ` (${taskTotal})` : ""}` },
            ...(executionTab === "compare" ? [{ key: "compare", label: "原型对照" }] : [])
          ]}
          onTabClick={key => {
            if (key === "tasks") {
              setTaskFilter("all");
              setTaskTitleQuery("");
              setDebouncedTaskTitleQuery("");
            }
            openExecutionView(key as ExecutionTab);
          }} />
      </nav>
    </div>
    {error && <Alert className="error-message" type="error" title={<>{error}</>} />}
    {executionTab === "compare" && <h2>查看原型与当前成品</h2>}
    {projectReadiness && projectReadiness.status !== "ready" && !workspaceUnavailable && <Alert type="warning" title="项目 Agent 当前不可用" description={projectReadinessReason(projectReadiness)} action={<Button onClick={onConfigureAgent}>配置 Agent</Button>} />}
    {workspaceHealth?.status === "empty" && doneCount > 0 && <Alert type="warning" title="历史产物待确认" description="完成任务的产物当前不在工作区中。" />}
    {workspaceUnavailable && runtime && <WorkbenchDisclosure summary="项目工作区不可用 · 设置项目目录">
      <Typography.Paragraph>{projectReadinessReason(projectReadiness!)}</Typography.Paragraph>
      <WorkbenchInput aria-label="项目工作区路径" value={runtime.workspacePath} onChange={event => updateRuntime("workspacePath", event.target.value)} />
      <Button onClick={() => void saveRuntime()} disabled={isBusy}>保存项目目录</Button>
      {runtimeStatus && <span role="status">{runtimeStatus}</span>}
    </WorkbenchDisclosure>}
    {executionPaused && <div className="execution-readiness acceptance-fixture-note panel-surface"><div><strong>验收样本已暂停</strong><span>当前仅保留历史任务、文件和验证记录；排队任务不会继续自动执行。</span></div></div>}
    {executionTab === "overview" && <section className="execution-overview" aria-label="执行概况">
      <Card size="small" className="execution-next-step">
        <Flex vertical align="start" gap={12}>
          <Flex align="center" wrap gap={12}>
            <Typography.Title level={2} style={{ margin: 0, fontSize: 20 }}>{state ? nextAction.title : "正在读取任务"}</Typography.Title>
            {taskTotal > 0 && <Tag>已完成 {doneCount}/{taskTotal}</Tag>}
          </Flex>
          {state && <>
            {nextAction.taskTitle && <Typography.Text strong>{nextAction.taskTitle}</Typography.Text>}
            <Typography.Text type="secondary">{nextAction.detail}</Typography.Text>
            {nextAction.action && <Button type="primary" onClick={nextAction.action}
              disabled={isBusy || (nextAction.label === "继续执行" && !canContinueQueue)}>{nextAction.label}<ArrowRight size={15} /></Button>}
          </>}
        </Flex>
      </Card>
    </section>}
    {executionTab === "compare" && <DeferredPanel label="正在加载原型对照面板…"><LazyPrototypeComparePanel projectId={project.id} task={prototypeReferenceTask} currentPrototype={prototypeDeliverable} productUrl={liveProductUrl} productLabel={liveProductLabel} mode={compareMode} viewport={compareViewport} onModeChange={setCompareMode} onViewportChange={setCompareViewport} /></DeferredPanel>}
    {executionTab === "overview" && rollbackReady && !taskTotal && !executionPaused && <WorkbenchDisclosure summary="项目恢复">
      <Button danger disabled={isBusy} onClick={() => void rollback()}>恢复项目检查点</Button>
    </WorkbenchDisclosure>}
    {executionTab === "tasks" && <div className="agent-grid">
      <WorkbenchSurface className="task-panel panel-surface">
        <Flex className="panel-heading">
          <strong>任务列表</strong>
          {!executionPaused && <WorkbenchButton type="button" className="ghost-button" aria-expanded={showMaintenanceForm} aria-controls="new-maintenance-task"
            onClick={() => setShowMaintenanceForm(value => !value)}>
            {showMaintenanceForm ? "收起维护表单" : <><Plus size={13} />新建维护任务</>}
          </WorkbenchButton>}
        </Flex>
        <div className="task-list-tools">
          <div className="task-search" role="search">
            <Search size={14} /><WorkbenchInput aria-label="搜索任务标题" value={taskTitleQuery} onChange={event => setTaskTitleQuery(event.target.value)} placeholder="搜索任务…" />
            {taskTitleQuery && <WorkbenchButton type="button" aria-label="清除任务搜索" title="清除任务搜索" onClick={() => setTaskTitleQuery("")}><X size={13} /></WorkbenchButton>}
          </div>
          <WorkbenchSelect aria-label="任务状态筛选" value={taskFilter} onChange={event => {
            setTaskFilter(event.target.value as AgentTaskFilter);
            taskSelectionModeRef.current = "manual";
          }}>
            <option value="all">全部任务</option>
            <option value="running">执行中 {runningCount}</option>
            <option value="review">待审阅 {reviewCount}</option>
            <option value="attention">需处理 {attentionCount}</option>
            <option value="queued">待执行 {queuedCount}</option>
            <option value="done">已完成 {doneCount}</option>
          </WorkbenchSelect>
        </div>
        <div className="task-window-summary"><span>{taskQueryActive ? `已加载 ${filteredTasks.length} / ${visibleTaskTotal} 个匹配任务` : `已加载 ${tasks.length} / ${taskTotal} 个任务`}</span></div>
        {filteredTasks.length > 0 ? <Listy className="task-list-scroll" items={filteredTasks} rowKey="id" virtual={false}
          styles={{ item: { padding: 0, border: 0 } }}
          itemRender={task => <AgentTaskRow task={task} selected={selectedTaskId === task.id}
            onSelect={() => openExecutionView("tasks", task.id)} />} />
          : <WorkbenchEmpty className="task-list-scroll task-filter-empty" description={<>{isLoadingTaskQuery ? <><Spin size="small" /> 正在加载任务…</> : "没有匹配任务"}</>} />}
        {taskWindowHasMore && <WorkbenchButton type="button" className="task-page-more" disabled={isLoadingOlderTasks} onClick={() => void loadOlderTasks()}>{isLoadingOlderTasks ? "加载中…" : taskQueryActive ? "加载更多匹配任务" : "加载更早任务"}</WorkbenchButton>}
        <WorkbenchForm className="new-agent-task" id="new-maintenance-task" hidden={!showMaintenanceForm || executionPaused} onSubmit={event => { event.preventDefault(); void addTask(); }}>
          <Flex className="new-agent-task-row">
            <WorkbenchInput ref={maintenanceInputRef} aria-label="已有项目维护任务" value={newTask} maxLength={500} onChange={event => setNewTask(event.target.value)} placeholder="输入简短的维护任务标题…" disabled={executionPaused} />
            <WorkbenchButton type="submit" className="primary-button" disabled={executionPaused || !newTask.trim() || isBusy}>添加维护任务</WorkbenchButton>
          </Flex>
          {!executionPaused && <WorkbenchDisclosure className="maintenance-details-disclosure" summary="修改范围与验收"
            open={showTaskFormDetails} onToggle={event => setShowTaskFormDetails(event.currentTarget.open)}>
            <div className="maintenance-task-details">
              <label>修改范围<WorkbenchTextArea value={newTaskPaths} onChange={event => setNewTaskPaths(event.target.value)} placeholder="例如 src/components/**" rows={2} /><small>每行一条工作区相对路径。留空时使用整个工作区。</small></label>
              <label>验收条件<WorkbenchTextArea value={newTaskCriteria} onChange={event => setNewTaskCriteria(event.target.value)} placeholder="例如 保存优先级后，刷新仍保留新值" rows={2} /><small>每行一条可验证的结果。</small></label>
            </div>
          </WorkbenchDisclosure>}
          {project.materials.length > 0 && <WorkbenchDisclosure className="task-detail-disclosure" summary={<>本次任务素材</>}>{renderTaskMaterials()}</WorkbenchDisclosure>}
        </WorkbenchForm>
      </WorkbenchSurface>
      <WorkbenchSurface role="region" className="timeline-panel panel-surface" aria-label="当前任务">
        <div className="task-detail-scroll">
          {selectedTask ? (() => {
            const staleInfo = selectedTask.stale ? summarizeUserFacingRequest(selectedTask.stale.reason) : undefined;
            const failureInfo = selectedTask.failure ? summarizeUserFacingRequest(selectedTask.failure.message) : undefined;
            const detailInfo = selectedTask.detail ? summarizeUserFacingRequest(selectedTask.detail) : undefined;
            const titleInfo = summarizeUserFacingRequest(selectedTask.title);
            const rawInstruction = titleInfo.rawPayload || staleInfo?.rawPayload || detailInfo?.rawPayload || failureInfo?.rawPayload;
            return <div key={selectedTask.id}>
            <header className="task-summary-heading">
              <Tag variant="filled" color={selectedTask.stale ? "warning" : selectedTask.status === "failed" ? "error" : selectedTask.status === "running" ? "processing" : selectedTask.status === "done" ? "success" : "default"} className={`task-summary-status status-${selectedTask.stale ? "stale" : selectedTask.status}`}>{taskStateLabel(selectedTask)}</Tag>
              <h2>{taskListTitle(selectedTask.title)}</h2>
              {staleInfo ? <p>{staleInfo.summary} 请按最新任务包创建任务。</p>
                : failureInfo ? <p>{failureInfo.summary}</p>
                : selectedTask.status === "awaiting-review" ? <p>请确认哪些变更应保留在工作区。</p>
                : detailInfo?.summary && <p>{detailInfo.summary}</p>}
              {selectedTask.status === "running" && <p role="status">{selectedTaskObservation?.stage || "执行中"} · {selectedTask.progress}%</p>}
              {selectedTaskObservation && selectedTaskObservation.tone !== "healthy" && <p role="status">{selectedTaskObservation.summary}</p>}
            </header>
            {conclusion && <Typography.Text>检查结论：{conclusion}</Typography.Text>}
            <div className="task-summary-actions">
              {selectedTask.status === "awaiting-review" && !selectedChange && <Typography.Text type="secondary">{taskDetailUnavailable === selectedTask.id ? "修改内容读取失败，请刷新后再确认。" : selectedTaskDetail?.id === selectedTask.id ? "尚无可确认的修改。" : "正在读取需要确认的修改…"}</Typography.Text>}
              {selectedTask.status === "awaiting-review" && selectedChange && <TaskChangeDecision
                changes={selectedTaskChanges} selected={selectedChange} busy={isBusy || executionPaused || Boolean(selectedTask.stale || selectedChange.stale)}
                onSelect={path => openExecutionView("tasks", selectedTask.id, path)} onDecide={decision => void reviewChange(decision)}
                onShowDiff={setDiffOpen} diffOpen={diffOpen} diff={loadedChange?.path === selectedChange.path ? loadedChange.diff : undefined} diffError={diffError} />}
              {["failed", "interrupted", "cancelled"].includes(selectedTask.status) && !selectedTask.stale && <WorkbenchButton type="button" className="primary-button" disabled={executionPaused || isBusy}
                onClick={() => void retry(selectedTask.id)}>{selectedTask.resumeFrom && selectedTask.resumeFrom !== "implementation" ? `从${agentResumeStageLabel(selectedTask.resumeFrom)}继续` : "重新执行"}</WorkbenchButton>}
              {["queued", "running"].includes(selectedTask.status) && <WorkbenchButton type="button" className="ghost-button danger" disabled={isBusy}
                onClick={() => void cancel(selectedTask.id)}>{selectedTask.status === "running" ? "停止执行" : "取消任务"}</WorkbenchButton>}

            </div>
            <WorkbenchDisclosure className="task-detail-disclosure" summary={<>任务细节</>}>
              {selectedTask.securityReview && <section aria-label="代码安全审查">
                <Typography.Text strong>代码安全审查</Typography.Text>
                <p>{selectedTask.securityReview.summary}</p>
                {selectedTask.securityReview.findings.length > 0 && <ul>{selectedTask.securityReview.findings.map((finding, index) =>
                  <li key={index}>{finding.path}{finding.line ? ` · 第 ${finding.line} 行` : ""} · {finding.message}</li>)}</ul>}
              </section>}
              {taskTitleNeedsExpansion(selectedTask.title) && <p className="task-full-description">{titleInfo.summary}</p>}
              {rawInstruction && <WorkbenchDisclosure className="task-raw-payload" summary={<>查看完整指令</>}><pre>{rawInstruction}</pre></WorkbenchDisclosure>}
              {rollbackReady && <Button danger disabled={isBusy || executionPaused} onClick={() => void rollback()}>恢复项目检查点</Button>}
              {selectedTask?.allowedPaths?.length ? <div className="task-source"><span>修改范围</span><strong>{selectedTask.allowedPaths.join("、")}</strong></div> : null}{selectedTask?.acceptanceCriteria?.length ? <div className="acceptance-criteria"><span>验收标准</span><ul>{selectedTask.acceptanceCriteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul></div> : null}
              {selectedTask?.prototypeReview && <div className={`prototype-review-summary ${selectedTask.prototypeReview.overall}`}><div><span>原型一致性</span><strong>{prototypeReviewLabel(selectedTask.prototypeReview.overall)} · v{selectedTask.sourcePrototypeVersion || 1}</strong></div><div className="prototype-review-checks">{prototypeCheckLabels.map(([id, label]) => <span key={id}>{label} · {prototypeReviewLabel(selectedTask.prototypeReview!.checks?.[id]?.status || "attention")}</span>)}</div>{selectedTask.prototypeReview.issues.length > 0 && <ul>{selectedTask.prototypeReview.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}</div>}
              {!selectedTask.allowedPaths?.length && !selectedTask.acceptanceCriteria?.length && !selectedTask.verificationStatus && !selectedTask.securityReview && !selectedTask.prototypeReview && !taskTitleNeedsExpansion(selectedTask.title) && !rawInstruction
                && <p className="task-full-description">暂无补充的任务说明或验收证据。</p>}
            </WorkbenchDisclosure>
            <WorkbenchDisclosure className="task-detail-disclosure task-context-disclosure" summary={<>执行上下文</>}>
              {selectedTaskObservation && <div className={`task-live-observation ${selectedTaskObservation.tone}`} role="status"><div><span>当前阶段</span><strong>{selectedTaskObservation.stage}</strong></div><div><span>执行心跳</span><strong>{selectedTaskObservation.heartbeat}</strong></div><div><span>最近输出</span><strong>{selectedTaskObservation.activity}</strong></div><div><span>阶段预算</span><strong>{selectedTaskObservation.deadline}</strong></div><small>{selectedTaskObservation.summary}</small></div>}
              {selectedTask.failure && <div className="task-failure-detail"><span>{selectedTask.failure.code} · {agentExecutionStageLabel(selectedTask.failure.stage)}</span><small>{formatAgentTimestamp(selectedTask.failure.occurredAt)}</small></div>}
              {selectedTask.resumeFrom && ["failed", "interrupted", "cancelled"].includes(selectedTask.status) && <div className="task-source"><span>继续位置</span><strong>{agentResumeStageLabel(selectedTask.resumeFrom)}</strong></div>}
              {selectedTask?.sourceDeliverableId && <div className="task-source"><span>来源</span><strong>Agent 任务包 v{selectedTask.sourceDeliverableVersion || 1} · {implementationTargetLabel(selectedTask.implementationTarget)}</strong></div>}{selectedTask && <div className="task-source"><span>任务类型</span><strong>{selectedTask.mode === "maintenance" ? "已有项目维护" : "完整项目实施"} · {selectedTask.reviewMode === "automatic" ? "验证后自动纳入工作区" : "人工文件审阅"}</strong></div>}{selectedTask && <div className="task-source"><span>工作流</span><strong>{workflowLabel(selectedTask)}</strong></div>}{selectedTask?.workflow?.selectedSkills?.length ? <div className="task-source"><span>本次专项技能</span><strong>{selectedTask.workflow.selectedSkills.map((skill) => `${skill.id} v${skill.version}（${skill.reason}）`).join("、")}</strong></div> : null}{selectedTask?.dependsOnTaskIds?.length ? <div className="task-source"><span>前置任务</span><strong>{selectedTask.dependsOnTaskIds.length} 项，完成后执行</strong></div> : null}{selectedTask && <div className="task-run-meta"><span><small>Provider</small><strong>{selectedTask.providerName || (selectedTask.status === "queued" ? "执行时确定" : "历史未记录")}{selectedTask.providerId ? ` (${selectedTask.providerId})` : ""}{selectedTask.model ? ` · ${selectedTask.model}` : ""}</strong></span><span><small>开始时间</small><strong>{formatAgentTimestamp(selectedTask.startedAt)}</strong></span><span><small>结束时间</small><strong>{formatAgentTimestamp(selectedTask.finishedAt)}</strong></span><span><small>执行耗时</small><strong>{formatAgentDuration(selectedTask.durationMs)}</strong></span></div>}{selectedTask?.process && <div className={`task-process-state ${selectedTask.process.status}`} role="status"><span><small>Agent 进程</small><strong>{selectedTask.process.status === "running" ? selectedTask.process.adoptedAt ? "重启后已恢复日志与控制" : "执行中" : "进程已退出"}</strong></span><span><small>PID</small><strong>{selectedTask.process.pid}</strong></span><span><small>监督进程心跳</small><strong>{formatAgentTimestamp(selectedTask.process.lastProbedAt || selectedTask.lastHeartbeatAt)}</strong></span></div>}{selectedTask && <Flex className="task-material-summary"><span>{selectedTask.materialSnapshots ? "执行素材快照" : selectedTaskUsesCurrentMaterials ? "当前绑定素材" : "执行素材记录"} {selectedTaskMaterials.length} 项</span>{selectedTaskMaterials.map((material) => { const materialId = "materialId" in material ? material.materialId : material.id; const currentMaterial = materialId ? project.materials.find((item) => item.id === materialId) : undefined; const snapshotState = selectedTask.materialSnapshots ? !currentMaterial ? { label: "项目中已删除", tone: "deleted" } : (currentMaterial.version || 1) === (material.version || 1) ? { label: "与当前一致", tone: "same" } : { label: `当前 v${currentMaterial.version || 1}`, tone: "changed" } : undefined; const displayName = materialDisplayName(material); const label = <>{displayName} · v{material.version || 1}{snapshotState && <Tag variant="filled" className={`snapshot-state ${snapshotState.tone}`}>{snapshotState.label}</Tag>}</>; return selectedTask.materialSnapshots && materialId ? <a className="task-material" key={materialId} href={`/api/projects/${project.id}/agent/tasks/${selectedTask.id}/materials/${materialId}/download`} download={material.name || material.label}>{label}</a> : <small className="task-material" key={materialId || material.label}>{label}</small>; })}{!selectedTask.materialSnapshots && !selectedTaskUsesCurrentMaterials && <small className="legacy-record-note">该历史任务未保留执行素材快照。</small>}</Flex>}
              {selectedTask.status === "queued" && project.materials.length > 0 && <WorkbenchDisclosure className="task-detail-disclosure" summary={<>调整执行素材</>}>{renderTaskMaterials(selectedTask.id)}
              </WorkbenchDisclosure>}
              {selectedTask && <AgentCallRecords key={`${project.id}/${selectedTask.id}`} projectId={project.id} task={selectedTask} />}
            </WorkbenchDisclosure>
          </div>; })() : <WorkbenchEmpty className="execution-empty" description={<>{selectedTaskId && taskDetailUnavailable !== selectedTaskId
            ? "正在读取所选任务…" : selectedTaskId ? "未找到所选任务。" : "选择一项任务，查看状态和可用操作。"}</>} />}
        </div>
      </WorkbenchSurface>
    </div>}
  </section>;
}

export function preferredAgentTask(tasks: AgentTask[]) {
  return tasks.find((task) => task.status === "running")
    || tasks.find((task) => task.status === "awaiting-review")
    || tasks.find((task) => ["failed", "interrupted", "cancelled"].includes(task.status))
    || tasks.find((task) => task.status === "queued")
    || tasks.find((task) => task.status === "done");
}

function taskFormLines(value: string) {
  return [...new Set(value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
}

function taskListTitle(title: string) {
  const cleaned = summarizeUserFacingRequest(title).summary;
  return cleaned.split(/\s*[|｜]\s*(?:上下文|验收|验证|回滚|目标模块)\s*[:：]/, 1)[0] || cleaned;
}

function taskTitleNeedsExpansion(title: string) {
  return title.length > 35 || taskListTitle(title) !== title;
}

function taskStateLabel(task: AgentTask) {
  if (task.stale) return "上下文已过期";
  if (task.status === "done") return task.verificationStatus === "passed" ? "已验证完成" : "已实现 · 有验证缺口";
  return { running: "执行中", "awaiting-review": "待审阅", failed: "失败", cancelled: "已取消", interrupted: "已中断", queued: "待执行" }[task.status];
}

export function AgentTaskRow({ task, selected, onSelect }: { task: AgentTask; selected: boolean; onSelect: () => void }) {
  const stateLabel = taskStateLabel(task);
  return <WorkbenchButton type="button" className={selected ? "agent-task selected" : "agent-task"} onClick={onSelect} aria-pressed={selected}>
    <div className="task-row-copy">
      <strong title={task.title}>{taskListTitle(task.title)}</strong>
    </div>
    <Tag variant="filled" className={`task-progress status-${task.stale ? "stale" : task.status}`}>{task.status === "running" ? `${stateLabel} · ${task.progress}%` : stateLabel}</Tag>
  </WorkbenchButton>;
}
export function mergeAgentTasks(current: AgentTask[] = [], next: AgentTask[] = []) {
  const nextIds = new Set(next.map((task) => task.id));
  return [...next, ...current.filter((task) => !nextIds.has(task.id))];
}

export function mergeAgentStateWindow(current: AgentState | null, next: AgentState, retainedTaskIds: Set<string>) {
  const retainedTasks = current?.tasks.filter((task) => retainedTaskIds.has(task.id)) || [];
  const nextWithTasks = {
    ...next,
    tasks: mergeAgentTasks(next.tasks || [], retainedTasks),
    ...(retainedTasks.length && current?.taskNextCursor ? { taskNextCursor: current.taskNextCursor, hasMoreTasks: current.hasMoreTasks } : {})
  };
  if (!current || current.projectId !== next.projectId || current.logStart === undefined || current.logTotal === undefined || next.logStart === undefined || next.logTotal === undefined || next.logTotal < current.logTotal) return nextWithTasks;
  const retainedFrom = next.logOffset || 0;
  const currentEnd = current.logStart + current.logs.length;
  const nextEnd = next.logStart + next.logs.length;
  if (currentEnd < next.logStart || nextEnd < Math.max(current.logStart, retainedFrom)) return nextWithTasks;
  const start = Math.max(retainedFrom, Math.min(current.logStart, next.logStart));
  const end = Math.max(currentEnd, nextEnd);
  const entries = new Map<number, string>();
  current.logs.forEach((entry, index) => { const position = current.logStart! + index; if (position >= retainedFrom) entries.set(position, entry); });
  next.logs.forEach((entry, index) => entries.set(next.logStart! + index, entry));
  const logs = Array.from({ length: end - start }, (_, index) => entries.get(start + index));
  if (logs.some((entry) => entry === undefined)) return nextWithTasks;
  return { ...nextWithTasks, logs: logs as string[], logStart: start, hasEarlierLogs: start > retainedFrom };
}
export function taskMatchesFilter(task: AgentTask, filter: AgentTaskFilter) { return filter === "all" || filter === "running" && task.status === "running" || filter === "review" && task.status === "awaiting-review" || filter === "attention" && ["failed", "interrupted", "cancelled"].includes(task.status) || filter === "queued" && task.status === "queued" || filter === "done" && task.status === "done"; }
export function agentResumeStageLabel(stage: NonNullable<AgentTask["resumeFrom"]>) { return stage === "implementation" ? "Agent 实现阶段" : stage === "test" ? "测试" : stage === "lint" ? "Lint" : stage === "typecheck" ? "类型检查" : "构建"; }
export function agentRoleLabelText(role?: AgentTask["routingRole"]) { return role === "thinking" ? "思考模型" : role === "execution" ? "执行模型" : role === "review" ? "审查模型" : "未记录"; }
export function formatAgentTimestamp(value?: string) { return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "未记录"; }
export function formatAgentDuration(value?: number) { if (value === undefined) return "未记录"; if (value < 1000) return `${value} 毫秒`; const seconds = value / 1000; return seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒`; }
export function agentExecutionStageLabel(stage?: AgentTask["executionStage"]) { return stage === "implementation" ? "Agent 实现" : stage === "test" ? "测试" : stage === "lint" ? "Lint" : stage === "typecheck" ? "类型检查" : stage === "build" ? "构建" : stage === "prototype-review" ? "原型一致性检查" : "准备中"; }
export function formatRelativeDuration(milliseconds: number) { const seconds = Math.max(0, Math.floor(milliseconds / 1000)); return seconds < 60 ? `${seconds} 秒` : seconds < 3600 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分`; }
export function agentTaskObservation(task: AgentTask, now: number) {
  if (task.status !== "running") return undefined;
  const heartbeatTime = task.lastHeartbeatAt ? new Date(task.lastHeartbeatAt).getTime() : NaN;
  const activityTime = task.lastActivityAt ? new Date(task.lastActivityAt).getTime() : NaN;
  const deadlineTime = task.deadlineAt ? new Date(task.deadlineAt).getTime() : NaN;
  const heartbeatAge = Number.isFinite(heartbeatTime) ? Math.max(0, now - heartbeatTime) : undefined;
  const activityAge = Number.isFinite(activityTime) ? Math.max(0, now - activityTime) : undefined;
  const deadlineRemaining = Number.isFinite(deadlineTime) ? deadlineTime - now : undefined;
  const heartbeatHealthy = heartbeatAge !== undefined && heartbeatAge <= 30_000;
  const deadlineExceeded = deadlineRemaining !== undefined && deadlineRemaining <= 0;
  const tone = deadlineExceeded ? "overdue" : heartbeatHealthy ? "healthy" : "attention";
  const heartbeat = heartbeatAge === undefined ? "尚未记录" : `${heartbeatHealthy ? "正常" : "延迟"} · ${formatRelativeDuration(heartbeatAge)}前`;
  const activity = activityAge === undefined ? "尚未记录" : `${formatRelativeDuration(activityAge)}前`;
  const deadline = deadlineRemaining === undefined ? "尚未记录" : deadlineExceeded ? `已到时 ${formatRelativeDuration(-deadlineRemaining)}` : `剩余 ${formatRelativeDuration(deadlineRemaining)}`;
  const summary = deadlineExceeded ? "阶段预算已到，执行器正在结束当前进程；结束后可按记录的阶段继续。" : !heartbeatHealthy ? "执行心跳延迟，正在等待状态同步；可刷新确认，必要时停止执行。" : activityAge !== undefined && activityAge > 60_000 ? "执行器心跳正常，但暂时没有新输出；任务仍受阶段截止时间约束。" : "执行器心跳正常，任务正在受控运行。";
  return { tone, stage: agentExecutionStageLabel(task.executionStage), heartbeat, activity, deadline, summary };
}
export function projectRuntimeReady(readiness: RuntimeReadiness) { return readiness.status === "ready" && (!readiness.workspace || !["missing", "not-directory"].includes(readiness.workspace.status)); }
export function projectReadinessReason(readiness: RuntimeReadiness) { if (readiness.workspace && ["missing", "not-directory"].includes(readiness.workspace.status)) return `${readiness.workspace.message}：${readiness.workspace.path || "未配置"}`; const provider = readiness.providers.find((item) => item.enabled && !item.available) || readiness.providers.find((item) => !item.available); return provider ? `${provider.name}：${provider.reason || provider.diagnostics.find((item) => item.status === "failed")?.detail || "连接检查未通过"}` : "尚未配置可用 Agent"; }
