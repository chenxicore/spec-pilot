import { useDurableConversation } from "./use-durable-conversation";
import { ConversationControls } from "./ConversationControls";
import type { ConversationInput } from "../../../src/domain/project/conversation-input";
import { workspaceAgentCapabilities } from "../../../src/domain/project/workspace-agent-capabilities";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { NativeWorkspaceArtifacts } from "./NativeWorkspaceArtifacts";
import { MessageComposer } from "./MessageComposer";
import { explicitlyDiscusses } from "../../../src/domain/project/message-intent";
import { resolveMessageIntent } from "./api";
import { Tag, Alert, Breadcrumb, Button, Card, Dropdown, Flex, Layout, Menu, Modal, Spin, Steps, Tabs, type MenuProps, Typography } from "antd";
import "./antd-navigation.css";
import { WorkbenchButton, WorkbenchCheckbox, WorkbenchDisclosure, WorkbenchSelect, WorkbenchUpload, openWorkbenchDisclosure, WorkbenchSurface, WorkbenchEmpty } from "./antd-controls";
import { useConversationDrafts } from "./use-conversation-drafts";
import { conversationFailureStatus } from "./conversation-recovery";
import { mergeRecoveryTurns, RecoveredConversationReply, useConversationRecoveryHistory } from "./conversation-recovery-history";
import { applyConversationActivity, type ConversationRun } from "../../../src/domain/project/conversation-run";
import { ConversationRunCard } from "./ConversationRunCard";
import { ComposerResourceActions, type ComposerResource } from "./ComposerResourceActions";
import { ProjectFileComposer } from "./ProjectFileComposer";
import { UnderstandingConfirmation } from "./UnderstandingConfirmation";
import { ProposalStageActions, type ProposalNextStep } from "./ProposalStageActions";
import { PlanningProgressMessage } from "./PlanningProgressMessage";
import { takeCompletedPlanningHandle, usePlanningProgress } from "./use-planning-progress";
import { ProjectDecisionCard } from "./ProjectDecisionCard";
import { ProjectHandoffExport } from "./ProjectHandoffExport";
import { NavigationToggle } from "./NavigationToggle";
import { useConversationScroll } from "./use-conversation-scroll";
import { useSessionViewState } from "./use-session-view-state";
import { MarkdownContent } from "./MarkdownContent";
import { deliveryCapabilityLabels, isPrototypeFirst, profileExcludesUi, projectDeliveryProfile, projectHasUi, projectNeedsImplementation, projectNeedsPrototype, projectOutcomeLabels, projectOutcome, projectWantsProposal, type ProjectOutcome, type DeliveryProfile } from "../../../src/domain/project/delivery-profile";
import { updateDeliveryProfile, sendProjectMessage, sendProjectMessageStream, resumeProjectMessageStream, getConversationRun, getActiveConversationRun, cancelConversationRun, getDeliverableVersions } from "./api";
import { ConversationMessageCopy } from "./ConversationMessageCopy";
import { ProjectDiscussion, PendingProjectReply, ProjectStageLayout, type ProjectMessageComposerProps, type ProjectMessageMode, type ProjectMessageStatus } from "./ProjectDiscussion";
import { WorkspaceSplitResizer, useWorkspaceSplit } from "./WorkspaceSplitResizer";
import {
  ArrowDown,
  ArrowRight,
  Bot,
  Check,
  ChevronRight,
  CircleHelp,
  FileText,
  FolderKanban,
  GitBranch,
  Image,
  LayoutTemplate,
  LibraryBig,
  Palette,
  Play,
  Send,
  Settings,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { loadUnderstandingDraft, saveUnderstandingDraft } from "./understanding-draft";
import { understandingQuestion } from "./understanding-question";
import { readRoute, routeHash, type AgentExecutionView, type NavigationRoute, type Page, type Stage, type SettingsSection } from "./navigation";
import {
  createDraftProject, createAgentTask, runWorkbenchTurn, enableNativeWorkspace,
  continueFromProposal,
  ApiError,
  approveDeliverable,
  cancelPrototypeGeneration,
  createAgentTasksFromDeliverable,
  generateDeliverables,
  getAgentStatus,
  getMcpEvidence,
  getCompanyTemplates,
  getDeliverableComments,
  getProjectAcceptanceAudit,
  getProjectDeliverables,
  getProjectEvaluation,
  getProjectReview,
  getProjectRevisions,
  getProjectTraceability,
  getProjectTruth,
  getProjectWorkspacePreview,
  getPrototypeGenerationJob,
  getActivePrototypeGeneration,
  getRuntimeReadiness,
  listProjects,
  projectWorkspacePreviewFileUrl,
  rebuildTaskPackage,
  recoverPrototypeGeneration,
  retryPrototypeGeneration,
  saveDeliverable,
  startProjectImplementation,
  startPrototypeGeneration,
  submitProjectRevision,
} from "./api";
import type { PrototypeGenerationJob } from "./api";
import type {
  AgentState,
  AppSettings,
  AgentTask,
  CompanyTemplate,
  Deliverable,
  DeliverableComment,
  ImplementationTarget,
  McpCallEvidence,
  MaterialPurpose,
  Project,
  ProjectEvaluation,
  ProjectEvaluationStatus,
  ProjectImplementationMode,
  ProjectReview,
  ProjectRevision,
  ProjectRevisionCascadeAdvisory,
  ProjectRevisionTarget,
  ProjectTraceability,
  ProjectTruth,
  PrototypeGenerationInput,
  RuntimeReadiness
} from "../../../src/domain/project/types";
import { PROJECT_REVIEW_ITEMS } from "../../../src/domain/project/types";
import { prototypeApprovalReadiness } from "../../../src/domain/project/prototypeReviewPolicy";
import { PrototypeGenerationPicker, type PrototypeGenerationSelectionSummary } from "./PrototypeGenerationPicker";
import { ANALYSIS_IMAGE_MAX_BYTES, ANALYSIS_IMAGE_MAX_COUNT, analysisImageMimeType } from "../../../src/domain/material/analysisImage";
import {
  deliverableStatusLabel,
  fileToBase64,
  fileToText,
  formatBytes,
  formatElapsed,
  intakeSourceForFile,
  isReadableProjectInput,
  materialDisplayName,
  materialPurposeLabel,
  materialSourceLabel,
  materialTypeForIntakeSource,
  officialCategoryLabel,
  projectIntakeAccept,
  prototypeCheckLabels,
  prototypeReviewLabel,
  summarizeUserFacingRequest,
  userFacingScope,
  type IntakeSourceKind
} from "./materialHelpers";
import { MaterialsPage } from "./MaterialsPage";
import { ProjectEntryPage, ProjectsPageV2, ReviewPage, SettingsPageV2, type DeliveryTab } from "./SettingsAndProjectsPages";
import { AgentCenterPageV2, preferredAgentTask, type AgentConversationFocus } from "./AgentCenterPage";
import {
  acceptanceEvidenceLabel,
  DeliverableReviewPanel,
  EmptyArtifact,
  PendingProposalReader,
  PrototypeArtifact,
  TaskPackageArtifact,
  TextArtifact
} from "./DeliverableArtifacts";

type UploadedFile = { id: string; name: string; type: string; size: number; content: string; contentBase64: string; sourceKind: IntakeSourceKind; purpose: MaterialPurpose };
type ProjectConversationTarget = DeliveryTab | "agent" | "review";
type ProjectConversationEvent = { id: string; actor: "user" | "agent" | "system"; title: string; body: string; copyText?: string; meta: string; run?: ConversationRun; occurredAt?: string; target?: ProjectConversationTarget; actionLabel?: string; buttonLabel?: string; deliverableVersion?: number; cascadeAdvisory?: ProjectRevisionCascadeAdvisory; sourceRevision?: ProjectRevision; taskId?: string; filePath?: string; executionTab?: AgentExecutionView["tab"] };

type PrototypeGate = {
  status: "missing" | "review" | "ready" | "approved";
  label: string;
  value: string;
};

function prototypeGate(deliverable: Deliverable | undefined): PrototypeGate {
  if (!deliverable?.artifact) return { status: "missing", label: "待生成", value: "待生成" };
  const readiness = prototypeApprovalReadiness(deliverable);
  if (readiness.status !== "ready") return { status: "review", label: "待验收", value: `v${deliverable.version || 1} · 已生成 · 待验收` };
  if (deliverable.status !== "approved") return { status: "ready", label: "待批准", value: `v${deliverable.version || 1} · 交互验收通过 · 待批准` };
  return { status: "approved", label: "已批准", value: `v${deliverable.version || 1} · 已批准` };
}

function isDirectIntake(project?: Project | null) {
  return project?.analysis.source.providerId === "user-input";
}

function resumeProjectStage(deliverables: Deliverable[], job: PrototypeGenerationJob | null, project: Project): Stage {
  return project.nativeWorkspace || deliverables.length ? "delivery" : job || isPrototypeFirst(project) ? "preparation" : isDirectIntake(project) ? "delivery" : "understanding";
}

function preferredDeliveryTab(project: Project, deliverables: Deliverable[]): DeliveryTab {
  if (project.nativeWorkspace) return "overview";
  if (project.agentWorkspace) return deliverables.at(-1)?.id || "overview";
  if (projectWantsProposal(project)) return "prd";
  const prototype = deliverables.find((item) => item.id === "prototype");
  const task = deliverables.find((item) => item.id === "task");
  // Once real implementation has started, the useful entry is the execution
  // context/overview rather than reopening an earlier prototype gate.
  if (task?.linkedTaskIds?.length || ["running", "queued", "completed", "awaiting-review", "blocked"].includes(task?.executionStatus || "")) return "overview";
  if (projectNeedsPrototype(project)) {
    const gate = prototypeGate(prototype);
    if (gate.status !== "approved") return "prototype";
  }
  // Headless projects have no prototype gate. Keep the first landing page as
  // the project truth/plan overview until the user explicitly starts work.
  // The task package remains available from the overview and the conversation.
  if (projectOutcome(project) === "plan" && deliverables.some(item => item.id === "prd")) return "prd";
  if (!projectHasUi(project)) return "overview";
  if (projectNeedsImplementation(project) && task && task.lines.length > 0 && !task.linkedTaskIds?.length && ["draft", "review", "changes-requested"].includes(task.status || "draft")) return "task";
  return "overview";
}

function userFacingEvaluationText(value: string) {
  return value
    .replace(/\bFloor\b/g, "基础质量检查")
    .replace(/\b[a-f0-9]{8,}(?:-[a-f0-9]{4,}){1,}\b/gi, "任务记录")
    .replace(/\bT\d{2,}\b/g, (match) => `任务 ${Number(match.slice(1))}`);
}

const generationJobStorageKey = (projectId: string) => `specpilot:prototype-generation:${projectId}`;
const navigationPreferenceStorageKey = "specpilot:ui:navigation-collapse:v1";
const draftStarterStorageKey = (projectId: string) => `specpilot:draft-starter:${projectId}`;

function readDraftStarterId(projectId: string) {
  try { return window.localStorage.getItem(draftStarterStorageKey(projectId)) || undefined; }
  catch { return undefined; }
}

function readNavigationPreferences(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(navigationPreferenceStorageKey) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === "boolean")) as Record<string, boolean>;
  } catch { return {}; }
}

function isMissingGenerationJob(error: unknown) {
  return error instanceof ApiError && (error.status === 404 || error.code === "PROTOTYPE_GENERATION_JOB_NOT_FOUND");
}

function hasPrototypeResultAfter(deliverables: Deliverable[], startedAt: string) {
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs)) return false;
  const prototype = deliverables.find((item) => item.id === "prototype");
  if (!prototype) return false;
  return [prototype.updatedAt, prototype.artifact?.generatedAt]
    .some((timestamp) => Boolean(timestamp) && Date.parse(timestamp!) > startedMs);
}


export function App() {
  const [page, updatePage] = useState<Page>(() => readRoute().page);
  const [projectStage, setStage] = useState<Stage>(() => readRoute().stage || "start");
  const stage = page === "home" ? "start" : projectStage;
  const [idea, setIdea] = useState("");
  const [draftResources, setDraftResources] = useState<ComposerResource[]>([]);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [preferredPrototypeStarterId, setPreferredPrototypeStarterId] = useState("");
  const [preferredPrototypeStarterLabel, setPreferredPrototypeStarterLabel] = useState("");
  const [preferredCompanyTemplateId, setPreferredCompanyTemplateId] = useState("");
  const [intakeError, setIntakeError] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [collapsedNavigation, setCollapsedNavigation] = useState<Record<string, boolean>>(readNavigationPreferences);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<DeliveryTab>("overview");
  const [messageDrafts, setMessageDrafts] = useConversationDrafts();
  const routingLocks = useRef(new Set<string>());
  const [routing, setRouting] = useState<Record<string, boolean>>({});
  const [composerNotices, setComposerNotices] = useState<Record<string, string>>({});
  const clarifications = useRef<Record<string, { original: string; question: string }>>({});
  const retryEdits = useRef<Record<string, { instruction: string; target: ProjectRevisionTarget; original: string }>>({});
  const retryUnderstanding = useRef<Record<string, string>>({});
  const [messagePending, setMessagePending] = useState<Record<string, boolean>>({});
  const [messageInFlight, setMessageInFlight] = useState<Record<string, string>>({});
  const [messageErrors, setMessageErrors] = useState<Record<string, string>>({});
  const [messageStatuses, setMessageStatuses] = useState<Record<string, ProjectMessageStatus>>({});
  const [messageStreams, setMessageStreams] = useState<Record<string, string>>({});
  const durableConversation = useDurableConversation(project?.id);
  const [conversationInputs, setConversationInputs] = useState<Record<string, ConversationInput>>({});
  const submittingFollowups = useRef(new Set<string>());
  const stoppedAttempts = useRef<Record<string, number>>({});
  const [messageRuns, setMessageRuns] = useState<Record<string, ConversationRun>>({});
  const messageLocks = useRef(new Set<string>());
  const messageAttempts = useRef<Record<string, number>>({});
  const currentProjectId = useRef(project?.id); currentProjectId.current = project?.id;
  const draftVersion = useRef<Record<string, number>>({});
  const draftRef = useRef(messageDrafts); draftRef.current = messageDrafts;
  const revision = project ? messageDrafts[project.id] || "" : "";
  function setRevision(value: string) { if (project) { draftVersion.current[project.id] = (draftVersion.current[project.id] || 0) + 1; setMessageDrafts(items => ({ ...items, [project.id]: value })); } }

  const [revisions, setRevisions] = useState<ProjectRevision[]>([]);
  const [deliverables, setDeliverables] = useState<Deliverable[]>([]);
  const [deliverableFocus, setDeliverableFocus] = useState<{ id: Deliverable["id"]; version: number } | null>(null);
  const [agentFocus, setAgentFocus] = useState<AgentConversationFocus | null>(null);
  const [agentRoute, setAgentRoute] = useState<AgentExecutionView>();
  useEffect(() => {
    try { window.localStorage.setItem(navigationPreferenceStorageKey, JSON.stringify(collapsedNavigation)); } catch { /* Optional browser preference storage. */ }
  }, [collapsedNavigation]);
  const [liveAgentState, setLiveAgentState] = useState<AgentState | null>(null);
  const [generationJob, setGenerationJob] = useState<PrototypeGenerationJob | null>(null);
  const navigationEpoch = useRef(0);
  const settingsReturnPage = useRef<Page>("home");
  const settingsDraft = useRef<AppSettings | null>(null);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (settingsDraft.current) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() => readRoute().section || "execution");
  const [openingProject, setOpeningProject] = useState("");
  const [navigationError, setNavigationError] = useState("");
  const [failedProjectRoute, setFailedProjectRoute] = useState<NavigationRoute | null>(null);
  const restoringRoute = useRef(false);
  const restoredHash = useRef<string | null>(null);
  const routeReady = useRef(false);
  function setAgentEntryFocus(focus?: AgentConversationFocus) {
    // Entry/navigation focus is distinct from a view change reported inside the execution page.
    // Feeding view changes back as focus would reset the user's local selection and filters.
    setAgentFocus({ ...focus });
    setAgentRoute(focus);
  }

  function setPage(next: Page) {
    navigationEpoch.current += 1;
    restoringRoute.current = false;
    restoredHash.current = null;
    setOpeningProject("");
    setNavigationError("");
    setFailedProjectRoute(null);
    if (next === "settings" && page !== "settings") {
      settingsReturnPage.current = page;
      if (page === "agent") setAgentFocus({ ...agentRoute });
    }
    updatePage(next);
  }
  const handleLiveAgentState = useCallback((next: AgentState) => setLiveAgentState(next), []);
  function resetPageScroll() {
    const scroller = document.scrollingElement || document.documentElement;
    scroller.scrollTop = 0;
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const main = document.querySelector<HTMLElement>(".main-shell");
    if (main) main.scrollTop = 0;
  }
  useLayoutEffect(resetPageScroll, [page]);

  async function restoreRoute(route: NavigationRoute) {
    const epoch = ++navigationEpoch.current;
    restoringRoute.current = true;
    restoredHash.current = window.location.hash;
    setNavigationError("");
    setFailedProjectRoute(null);
    updatePage(route.page);
    if (route.page === "agent") setAgentEntryFocus(route.execution);
    if (route.section) setSettingsSection(route.section);
    if (route.tab) setTab(route.tab as DeliveryTab);
    if (route.stage) setStage(route.stage);
    try {
      if (route.projectId && route.projectId !== project?.id) {
        setOpeningProject("项目");
        const [result, history, library, activeGeneration] = await Promise.all([
          getProjectDeliverables(route.projectId),
          getProjectRevisions(route.projectId),
          listProjects(),
          getActivePrototypeGeneration(route.projectId).catch(() => ({ job: null }))
        ]);
        if (epoch !== navigationEpoch.current) return;
        const restoredProject = library.projects.find((item) => item.id === route.projectId);
        if (!restoredProject) throw new ApiError("项目不存在或已被删除", 404, "PROJECT_NOT_FOUND");
        setProject(restoredProject); setDeliverables(result.deliverables); setRevisions(history.revisions || []);
        setGenerationJob(activeGeneration.job);
        const activeGenerationRunning = Boolean(activeGeneration.job && ["queued", "running"].includes(activeGeneration.job.status));
        setIsBusy(activeGenerationRunning);
        if (activeGenerationRunning) window.localStorage.setItem(generationJobStorageKey(route.projectId), activeGeneration.job!.id);
        const finishedWhileAway = route.stage === "understanding" && result.deliverables.length > 0 && takeCompletedPlanningHandle(route.projectId);
        setStage(restoredProject.nativeWorkspace || finishedWhileAway ? "delivery" : route.stage || resumeProjectStage(result.deliverables, activeGeneration.job, restoredProject));
        setTab((!finishedWhileAway && route.tab as DeliveryTab) || preferredDeliveryTab(restoredProject, result.deliverables));
        setLiveAgentState(null);
      } else if (route.page === "project" && !route.projectId) {
        updatePage("home");
      } else if (route.page === "agent" && !route.projectId) {
        setProject(null);
      }
    } catch (error) {
      if (epoch === navigationEpoch.current) {
        setNavigationError(error instanceof Error ? error.message : "项目读取失败");
        if (route.page === "project" && route.projectId && !(error instanceof ApiError && error.code === "PROJECT_NOT_FOUND")) setFailedProjectRoute(route);
        else updatePage("projects");
      }
    } finally {
      if (epoch === navigationEpoch.current) { restoringRoute.current = false; setOpeningProject(""); }
    }
  }
  const restoreRouteRef = useRef(restoreRoute);
  restoreRouteRef.current = restoreRoute;
  useEffect(() => {
    routeReady.current = true;
    void restoreRouteRef.current(readRoute());
    const onHistory = () => { void restoreRouteRef.current(readRoute()); };
    window.addEventListener("popstate", onHistory);
    return () => { navigationEpoch.current += 1; window.removeEventListener("popstate", onHistory); };
  }, []);
  useEffect(() => {
    if (!routeReady.current || restoringRoute.current || failedProjectRoute) return;
    const target = routeHash({ page: page === "project" && stage === "start" ? "home" : page,
      projectId: page !== "home" && (stage !== "start" || page === "agent") ? project?.id : undefined,
      stage, tab, section: settingsSection, execution: page === "agent" ? agentRoute : undefined });
    const restored = restoredHash.current;
    restoredHash.current = null;
    if (window.location.hash === target) return;
    if (window.location.hash === restored) window.history.replaceState(null, "", target);
    else window.history.pushState(null, "", target);
  }, [page, stage, tab, settingsSection, project?.id, openingProject, agentRoute, failedProjectRoute]);

  const creatingDraft = useRef(false);
  const [draftCreationPending, setDraftCreationPending] = useState(false);
  const firstProposalRequest = useRef<string | null>(null);
  const firstNativeRequest = useRef<{ id: string; message: string } | null>(null);
  async function startProjectTurn() {
    const names = [...uploadedFiles.map(file => file.name), ...draftResources.map(item => item.label)];
    const effectiveIdea = idea.trim() || (names.length ? `基于所选资料 ${names.join("、")} 整理并交付项目` : "");
    if (!effectiveIdea || creatingDraft.current) return;
    creatingDraft.current = true;
    const epoch = navigationEpoch.current;
    setDraftCreationPending(true);
    setIntakeError("");
    try {
      const uploadedMaterials = uploadedFiles.map((file) => ({ type: materialTypeForIntakeSource(file.sourceKind), purpose: file.purpose, sourceKind: file.sourceKind, label: file.name, name: file.name, size: file.size, mimeType: file.type, content: file.content, contentBase64: file.contentBase64 }));
      const nextProject = await createDraftProject({ idea: effectiveIdea, agentWorkspace: true, nativeWorkspace: true, ...(preferredPrototypeStarterId && !preferredCompanyTemplateId ? { starterId: preferredPrototypeStarterId } : {}), projectType: "auto", materials: uploadedMaterials, ...(draftResources.length ? { resources: draftResources.map(({ id, kind }) => ({ id, kind })) } : {}), ...(preferredCompanyTemplateId ? { companyTemplateId: preferredCompanyTemplateId } : {}) });
      if (epoch !== navigationEpoch.current) return;
      const prototype = isPrototypeFirst(nextProject);
      firstProposalRequest.current = nextProject.agentWorkspace || prototype ? null : nextProject.id;
      if (preferredPrototypeStarterId && !preferredCompanyTemplateId) {
        try { window.localStorage.setItem(draftStarterStorageKey(nextProject.id), preferredPrototypeStarterId); } catch { /* Optional browser preference. */ }
      }
      setIdea("");
      setUploadedFiles([]); setDraftResources([]);
      setPreferredCompanyTemplateId("");
      setPreferredPrototypeStarterId("");
      setPreferredPrototypeStarterLabel("");
      setError("");
      setIsBusy(false);
      setProject(nextProject);
      setDeliverables([]); setRevisions([]); setGenerationJob(null);
      setLiveAgentState(null);
      setStage(prototype ? "preparation" : "delivery"); setTab(nextProject.agentWorkspace ? "overview" : prototype ? "prototype" : "prd");
      setPage("project");
      if (nextProject.nativeWorkspace) {
        firstNativeRequest.current = { id: nextProject.id, message: effectiveIdea };
      } else if (nextProject.agentWorkspace) {
        setComposerNotices(items => ({ ...items, [nextProject.id]: "当前 Agent 使用按需交付模式。" }));
        await executeTurn(nextProject, effectiveIdea);
      } else if (prototype) {
        await generate({ ...(preferredPrototypeStarterId && !preferredCompanyTemplateId ? { starterId: preferredPrototypeStarterId } : {}) }, nextProject);
      }
    } catch (requestError) {
      if (epoch === navigationEpoch.current) setIntakeError(requestError instanceof Error ? requestError.message : "项目创建失败");
    } finally {
      creatingDraft.current = false;
      setDraftCreationPending(false);
    }
  }

  const confirmingProjects = useRef(new Set<string>());
  const directDraft = !!project && !project.agentWorkspace && projectWantsProposal(project) && isDirectIntake(project) && stage === "delivery" && !deliverables.length;
  const planningProjectId = page === "project" && (stage === "understanding" || directDraft) && !deliverables.length && !openingProject ? project?.id : undefined;
  const planning = usePlanningProgress(planningProjectId, (items, updated) => {
    const owner = updated || project;
    if (!owner || owner.id !== currentProjectId.current) return;
    if (updated) setProject(updated);
    setDeliverables(items);
    setDeliverableFocus(null);
    setStage("delivery");
    if (!directDraft) setTab(preferredDeliveryTab(owner, items));
  }, directDraft);
  useEffect(() => {
    // Only the action that created the project starts this POST. Restoring a route only observes it.
    if (!project || planningProjectId !== project.id || firstProposalRequest.current !== project.id) return;
    firstProposalRequest.current = null;
    void planning.start(project);
  }, [project, planningProjectId, planning.start]);
  async function confirmProjectUnderstanding(profile: DeliveryProfile) {
    if (!project || !canRefineUnderstanding || isBusy || messageLocks.current.has(project.id) || routingLocks.current.has(project.id) || confirmingProjects.current.has(project.id)) return;
    confirmingProjects.current.add(project.id);
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const updated = JSON.stringify(profile) === JSON.stringify(projectDeliveryProfile(project)) ? project : await updateDeliveryProfile(requestProjectId, profile);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return;
      if (updated !== project) setProject(updated);
      if (projectNeedsPrototype(updated)) setStage("preparation");
      else await planning.start(updated);
    } catch (error) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(error instanceof Error ? error.message : "方案生成失败"); }
    finally { confirmingProjects.current.delete(requestProjectId); if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function generate(prototypeInput?: PrototypeGenerationInput, owner = project) {
    if (!owner) return;
    const requestProjectId = owner.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true);
    setError("");
    let background = false;
    try {
      if (prototypeInput) {
        const { job } = await startPrototypeGeneration(requestProjectId, prototypeInput);
        if (epoch !== navigationEpoch.current) return;
        setGenerationJob(job);
        window.localStorage.setItem(generationJobStorageKey(requestProjectId), job.id);
        background = true;
        return;
      }
      const result = await generateDeliverables(requestProjectId);
      if (epoch !== navigationEpoch.current) return;
      setDeliverables(result.deliverables); setStage("delivery"); setTab(preferredDeliveryTab(result.project, result.deliverables));
    } catch (requestError) {
      if (epoch === navigationEpoch.current) setError(requestError instanceof Error ? requestError.message : "交付物生成失败");
    } finally {
      if (!background && epoch === navigationEpoch.current) setIsBusy(false);
    }
  }

  async function cancelGeneration() {
    if (!project || !generationJob || !["queued", "running"].includes(generationJob.status)) return;
    const requestProjectId = project.id;
    const requestJobId = generationJob.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const { job } = await cancelPrototypeGeneration(requestProjectId, requestJobId);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId || generationJob?.id !== requestJobId) return;
      setGenerationJob(job);
      window.localStorage.removeItem(generationJobStorageKey(requestProjectId));
    } catch (requestError) {
      if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "停止原型生成失败");
    } finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function retryGeneration() {
    if (!project || !generationJob || !["failed", "cancelled", "interrupted"].includes(generationJob.status)) return;
    const requestProjectId = project.id;
    const requestJobId = generationJob.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const { job } = await retryPrototypeGeneration(requestProjectId, requestJobId);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId || generationJob?.id !== requestJobId) return;
      setGenerationJob(job);
      window.localStorage.setItem(generationJobStorageKey(requestProjectId), job.id);
    } catch (requestError) {
      if (epoch === navigationEpoch.current && project?.id === requestProjectId) { setError(requestError instanceof Error ? requestError.message : "重试原型生成失败"); setIsBusy(false); }
    }
  }

  async function recoverGeneration() {
    if (!project || !generationJob?.workspace || !["failed", "cancelled", "interrupted"].includes(generationJob.status)) return;
    const requestProjectId = project.id;
    const requestJobId = generationJob.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      await recoverPrototypeGeneration(requestProjectId, requestJobId, generationJob.workspace);
      const result = await getProjectDeliverables(requestProjectId);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId || generationJob?.id !== requestJobId) return;
      setDeliverables(result.deliverables);
      setGenerationJob(null);
      window.localStorage.removeItem(generationJobStorageKey(project.id));
      setStage("delivery"); setTab(preferredDeliveryTab(project, result.deliverables));
    } catch (requestError) {
      if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "恢复原型生成现场失败");
    } finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  function editGenerationConfig() {
    if (!project) return;
    setError("");
    setPage("project");
    setStage("preparation");
    window.requestAnimationFrame(() => {
      const picker = document.querySelector(".prototype-generation-picker");
      const details = picker?.querySelector(".prototype-advanced-options[data-workbench-disclosure]") as HTMLDivElement | null;
      openWorkbenchDisclosure(details);
      picker?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
  }

  useEffect(() => {
    if (!project || !generationJob?.id || !["queued", "running"].includes(generationJob.status)) return;
    let active = true;
    const poll = async () => {
      try {
        const { job } = await getPrototypeGenerationJob(project.id, generationJob.id);
        if (!active) return;
        setGenerationJob(job);
        if (job.status === "completed" && job.result) {
          setDeliverables(job.result.deliverables); setStage("delivery"); setTab(preferredDeliveryTab(project, job.result.deliverables)); setIsBusy(false);
          window.localStorage.removeItem(`specpilot:prototype-generation:${project.id}`);
        } else if (job.status === "failed" || job.status === "interrupted") {
          setError(job.error?.message || "原型生成失败"); setIsBusy(false);
        } else if (job.status === "cancelled") {
          setIsBusy(false);
          window.localStorage.removeItem(generationJobStorageKey(project.id));
        }
      } catch { if (active) setError("生成任务状态暂时无法读取，系统会继续重试"); }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [project?.id, generationJob?.id, generationJob?.status]);

  useEffect(() => {
    if (!project || generationJob || openingProject) return;
    let active = true;
    const key = generationJobStorageKey(project.id);
    const jobId = window.localStorage.getItem(key);
    void (async () => {
      // A newer server job takes precedence over a stale handle in this browser.
      let job: PrototypeGenerationJob | null = null;
      try { job = (await getActivePrototypeGeneration(project.id)).job; } catch { /* Keep local recovery available during a discovery failure. */ }
      if (!active) return;
      if (!job && jobId) {
        try { job = (await getPrototypeGenerationJob(project.id, jobId)).job; }
        catch (error) {
          if (active && error instanceof ApiError && error.status === 404 && window.localStorage.getItem(key) === jobId) window.localStorage.removeItem(key);
        }
      }
      if (!active || !job || job.projectId !== project.id) return;
      setGenerationJob(job);
      const running = ["queued", "running"].includes(job.status);
      setIsBusy(running);
      if (running) window.localStorage.setItem(key, job.id);
      else if (job.status === "completed") {
        if (job.result) { setDeliverables(job.result.deliverables); setStage("delivery"); setTab(preferredDeliveryTab(project, job.result.deliverables)); }
        window.localStorage.removeItem(key);
      } else if (job.status === "cancelled") window.localStorage.removeItem(key);
      else if (job.status === "failed" || job.status === "interrupted") setError(job.error?.message || "原型生成失败");
    })();
    return () => { active = false; };
  }, [project?.id, generationJob, openingProject]);

  useEffect(() => {
    const id = project?.id;
    if (!id || messageLocks.current.has(id) && (!(durableConversation.view?.activeRunId || durableConversation.view?.latestRunId) || (durableConversation.view?.activeRunId || durableConversation.view?.latestRunId) === messageRuns[id]?.id)) return;
    let current = true;
    const knownRunId = durableConversation.view?.activeRunId || durableConversation.view?.latestRunId;
    if (knownRunId && knownRunId === messageRuns[id]?.id) return;
    void (knownRunId ? getConversationRun(knownRunId).then(run => ({ run })) : getActiveConversationRun(id)).then(async ({ run }) => {
      if (!current || !run || messageLocks.current.has(id) && run.runId === messageRuns[id]?.id) return;
      const attempt = (messageAttempts.current[id] || 0) + 1;
      messageAttempts.current[id] = attempt;
      const currentAttempt = () => messageAttempts.current[id] === attempt;
      messageLocks.current.add(id);
      setMessagePending(items => ({ ...items, [id]: true }));
      setMessageInFlight(items => ({ ...items, [id]: run.message }));
      const startedAt = Date.parse(run.createdAt);
      setMessageRuns(items => ({ ...items, [id]: { id: run.runId, interruptedMessages: run.interruptedMessages, startedAt, steps: [{ kind: "status", text: "请求已发送", at: startedAt }], tools: [] } }));
      setMessageStatuses(items => ({ ...items, [id]: run.status === "canceling" ? "stopping" : run.status === "queued" ? (run.blockedByRunId ? "switching" : "starting") : "replying" }));
      setMessageStreams(items => ({ ...items, [id]: "" }));
      setMessageErrors(items => ({ ...items, [id]: "" }));
      try {
        const result = await resumeProjectMessageStream(run.runId, event => {
          if (!currentAttempt()) return;
          if (event.type === "status" && event.status !== "sent") setMessageStatuses(items => ({ ...items, [id]: stoppedAttempts.current[id] === attempt || event.status === "canceling" ? "stopping" : "replying" }));
          if (event.type === "delta") setMessageStreams(items => ({ ...items, [id]: event.replace ? event.text : `${items[id] || ""}${event.text}` }));
          if (event.type === "usage" || event.type === "context" || event.type === "file" || event.type === "provider" || event.type === "step" || event.type === "tool" || event.type === "progress") setMessageRuns(items => ({ ...items, [id]: applyConversationActivity(items[id] || { id: run.runId, interruptedMessages: run.interruptedMessages, startedAt, steps: [{ kind: "status", text: "请求已发送", at: startedAt }], tools: [] }, event) }));
        });
        if (!currentAttempt()) return;
        if (currentProjectId.current === id) setRevisions(items => [result.revision, ...items.filter(item => item.id !== result.revision.id)]);
        setMessageStatuses(items => ({ ...items, [id]: "completed" }));
        setMessageInFlight(items => { const next = { ...items }; delete next[id]; return next; });
        setMessageStreams(items => { const next = { ...items }; delete next[id]; return next; });
      } catch (error) {
        if (!currentAttempt()) return;
        setMessageStatuses(items => ({ ...items, [id]: conversationFailureStatus(error) }));
        setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "回复连接中断，请刷新查看" }));
        setMessageRuns(items => ({ ...items, [id]: { ...items[id], finishedAt: Date.now() } }));
      } finally { if (currentAttempt()) { messageLocks.current.delete(id); setMessagePending(items => ({ ...items, [id]: false })); } }
    }).catch(() => undefined);
    return () => { current = false; };
  }, [project?.id, durableConversation.view?.activeRunId, durableConversation.view?.latestRunId]);

  useEffect(() => { setDeliverableFocus(null); }, [project?.id]);

  function resetProject() {
    if (project?.id && generationJob && !["queued", "running"].includes(generationJob.status)) window.localStorage.removeItem(generationJobStorageKey(project.id));
    setPage("project"); setStage("start"); setIsBusy(false); setProject(null); setIdea(""); setUploadedFiles([]); setDraftResources([]); setPreferredPrototypeStarterId(""); setPreferredPrototypeStarterLabel(""); setPreferredCompanyTemplateId(""); setRevisions([]); setDeliverables([]); setDeliverableFocus(null); setGenerationJob(null); setError(""); setAgentEntryFocus(); setLiveAgentState(null);
    setIntakeError("");
    resetPageScroll();
  }

  function returnToIntakeForTemplate() {
    if (project?.id && generationJob && !["queued", "running"].includes(generationJob.status)) window.localStorage.removeItem(generationJobStorageKey(project.id));
    setPage("project"); setStage("start"); setIsBusy(false); setProject(null); setRevisions([]); setDeliverables([]); setDeliverableFocus(null); setGenerationJob(null); setError(""); setAgentEntryFocus(); setLiveAgentState(null);
    resetPageScroll();
  }

  async function submitRevision(value: string, target: ProjectRevisionTarget, original: string) {
    if (!value || !project) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true);
    setError("");
    try { const result = await submitProjectRevision(requestProjectId, value, undefined, target, "target-only", undefined, original.trim()); if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return; if (Array.isArray(result.deliverables)) setDeliverables(result.deliverables); setDeliverableFocus(null); setRevisions((items) => [result.revision, ...items]); setMessageDrafts(items => items[requestProjectId] === original ? { ...items, [requestProjectId]: "" } : items); }
    catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "修改提交失败"); throw requestError; }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function syncRevisionCascade(sourceRevision: ProjectRevision) {
    if (!project || isBusy || sourceRevision.cascadeAdvisory?.syncedRevisionId) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    const syncTarget: ProjectRevisionTarget | undefined = sourceRevision.target
      ? { deliverableId: sourceRevision.target.deliverableId, version: sourceRevision.resultVersion ?? sourceRevision.target.version }
      : undefined;
    setIsBusy(true);
    setError("");
    try {
      const result = await submitProjectRevision(requestProjectId, sourceRevision.request, undefined, syncTarget, "cascade", sourceRevision.id);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return;
      if (Array.isArray(result.deliverables)) setDeliverables(result.deliverables);
      setDeliverableFocus(null);
      setRevisions((items) => [
        result.revision,
        ...items.map((item) => item.id === sourceRevision.id && item.cascadeAdvisory
          ? { ...item, cascadeAdvisory: { ...item.cascadeAdvisory, syncedRevisionId: result.revision.id } }
          : item)
      ]);
    } catch (requestError) {
      if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "同步更新失败");
    } finally {
      if (epoch === navigationEpoch.current) setIsBusy(false);
    }
  }

  const expansionLocks = useRef(new Set<string>());
  const continueProposal: ProposalNextStep = async (nextOutcome, capabilities, prototypeVersion) => {
    if (!project || isBusy || expansionLocks.current.has(project.id)) return;
    const proposal = deliverables.find(item => item.id === "prd");
    if (!proposal) return;
    const id = project.id;
    const epoch = navigationEpoch.current;
    expansionLocks.current.add(id);
    setIsBusy(true);
    setError("");
    try {
      const starterId = !prototypeVersion && capabilities.includes("ui") && !project.companyTemplate ? project.selectedStarter?.id || readDraftStarterId(id) : undefined;
      const result = await continueFromProposal(id, { nextOutcome, capabilities, proposalVersion: proposal.version || 1, prototypeVersion, starterId });
      if (epoch !== navigationEpoch.current || currentProjectId.current !== id) return;
      setProject(result.project);
      setDeliverables(result.deliverables);
      setRevisions(items => [result.revision, ...items]);
      setDeliverableFocus(null);
      setTab(nextOutcome === "prototype" ? "prototype" : "task");
    } catch (error) {
      if (epoch === navigationEpoch.current) setError(error instanceof Error ? error.message : "生成未完成，请重试");
    } finally {
      expansionLocks.current.delete(id);
      if (epoch === navigationEpoch.current) setIsBusy(false);
    }
  };

  async function expandCurrentProposal() {
    if (!project || isBusy || !projectWantsProposal(project)) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const result = await submitProjectRevision(requestProjectId, "在当前主方案基础上展开详细需求、技术方案与开发计划，保留原始范围，本阶段不实施。", true);
      if (epoch !== navigationEpoch.current || project.id !== requestProjectId) return;
      setDeliverables(result.deliverables);
      setProject(current => current?.id === requestProjectId ? { ...current, updatedAt: result.revision.createdAt, analysis: { ...current.analysis, deliveryProfile: { ...projectDeliveryProfile(current), planningDepth: "detailed" } } } : current);
      setRevisions(items => [result.revision, ...items]); setTab("technical");
    } catch (error) { if (epoch === navigationEpoch.current) setError(error instanceof Error ? error.message : "展开方案失败，原方案已保留"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function sendScopedRevision(instruction: string, target: ProjectRevisionTarget, original: string) {
    if (!project || isBusy || messageLocks.current.has(project.id)) return;
    const id = project.id;
    messageLocks.current.add(id);
    retryEdits.current[id] = { instruction, target, original };
    setMessageRuns(items => { const next = { ...items }; delete next[id]; return next; });
    setMessageStreams(items => ({ ...items, [id]: "" }));
    setMessageErrors(items => ({ ...items, [id]: "" }));
    setMessageInFlight(items => ({ ...items, [id]: original }));
    setMessagePending(items => ({ ...items, [id]: true }));
    setMessageStatuses(items => ({ ...items, [id]: "replying" }));
    setComposerNotices(items => ({ ...items, [id]: `正在修改${revisionTargetDisplay(target, deliverables, project)}…` }));
    try {
      await submitRevision(instruction, target, original);
      delete retryEdits.current[id];
      setMessageStatuses(items => ({ ...items, [id]: "completed" }));
      setMessageInFlight(items => ({ ...items, [id]: "" }));
    } catch (error) {
      setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "修改失败" }));
      setMessageStatuses(items => ({ ...items, [id]: "failed" }));
    } finally {
      messageLocks.current.delete(id);
      setComposerNotices(items => ({ ...items, [id]: "" }));
      setMessagePending(items => ({ ...items, [id]: false }));
    }
  }

  async function sendConversationMessage(mode: Exclude<ProjectMessageMode, "revision">, retryMessage?: string, historicalRunId?: string, instruction?: string) {
    if (!project) return;
    const id = project.id;
    const baseProjectFingerprint = JSON.stringify(project);
    const retryRunId = historicalRunId || (retryMessage !== undefined ? messageRuns[id]?.id : undefined);
    const text = (retryMessage ?? draftRef.current[id] ?? "").trim();
    const original = draftRef.current[id];
    if (!text || messageLocks.current.has(id)) return;
    delete stoppedAttempts.current[id];
    const submittedInput = conversationInputs[id] || {};
    const attempt = (messageAttempts.current[id] || 0) + 1;
    messageAttempts.current[id] = attempt;
    const currentAttempt = () => messageAttempts.current[id] === attempt;
    messageLocks.current.add(id);
    setMessagePending(items => ({ ...items, [id]: true }));
    setMessageInFlight(items => ({ ...items, [id]: text }));
    setMessageStatuses(items => ({ ...items, [id]: "sending" }));
    setMessageStreams(items => ({ ...items, [id]: "" }));
    const startedAt = Date.now();
    setMessageRuns(items => ({ ...items, [id]: { id: retryRunId, startedAt, steps: [{ kind: "status", text: "请求已发送", at: startedAt }], tools: [] } }));
    setMessageDrafts(items => items[id] === (retryMessage ?? original) ? { ...items, [id]: "" } : items);
    setMessageErrors(items => ({ ...items, [id]: "" }));
    if (mode === "understanding") setIsBusy(true);
    try {
      setMessageStatuses(items => ({ ...items, [id]: mode === "discussion" ? "sending" : "replying" }));
      const receive = (event: import("./api").ProjectConversationStreamEvent) => {
          if (!currentAttempt()) return;
          if (event.type === "run") {
            setConversationInputs(items => JSON.stringify(items[id] || {}) === JSON.stringify(submittedInput) ? { ...items, [id]: { ...submittedInput, attachments: undefined, freshContext: undefined, forkFromRunId: undefined } } : items);
            if (stoppedAttempts.current[id] === attempt) {
              stoppedAttempts.current[id] = attempt;
              void cancelConversationRun(event.runId).catch(() => {
                if (!currentAttempt()) return;
                delete stoppedAttempts.current[id];
                setMessageStatuses(items => ({ ...items, [id]: "replying" }));
                setMessageErrors(items => ({ ...items, [id]: "停止请求未确认，请再次停止本轮回复" }));
              });
            }
          }
          if (event.type === "run") setMessageRuns(items => ({ ...items, [id]: { ...(items[id] || { startedAt, steps: [{ kind: "status", text: "请求已发送", at: startedAt }], tools: [] }), id: event.runId, interruptedMessages: event.interruptedMessages } }));
          if (event.type === "run") setMessageStatuses(items => ({ ...items, [id]: stoppedAttempts.current[id] === attempt ? "stopping" : event.phase || "replying" }));
          if (event.type === "delta") setMessageStreams(items => ({ ...items, [id]: event.replace ? event.text : `${items[id] || ""}${event.text}` }));
          if (event.type === "usage" || event.type === "context" || event.type === "file" || event.type === "provider" || event.type === "step" || event.type === "tool" || event.type === "progress") setMessageRuns(items => ({ ...items, [id]: applyConversationActivity(items[id] || { startedAt, steps: [{ kind: "status", text: "请求已发送", at: startedAt }], tools: [] }, event) }));
          if (event.type === "status" && event.status !== "sent") setMessageStatuses(items => ({ ...items, [id]: stoppedAttempts.current[id] === attempt || event.status === "canceling" ? "stopping" : "replying" }));
      };
      const reconnectOnly = !historicalRunId && retryMessage !== undefined && messageStatuses[id] === "disconnected" && retryRunId;
      const result = mode === "discussion"
        ? reconnectOnly ? await resumeProjectMessageStream(retryRunId!, receive) : await sendProjectMessageStream(id, text, receive, undefined, retryRunId, undefined, visibleTarget, undefined, project.nativeWorkspace ? submittedInput : undefined)
        : await sendProjectMessage(id, instruction || text, mode);
      if (currentAttempt() && currentProjectId.current === id) {
        if (result.revision.workspaceTurn?.files.length) { setStage("delivery"); setTab("overview"); }
        setRevisions(items => [result.revision, ...items.filter(item => item.id !== result.revision.id)]);
        if (result.project) setProject(current => current?.id === id && JSON.stringify(current) === baseProjectFingerprint ? result.project! : current);
      }
      if (currentAttempt()) {
        delete retryUnderstanding.current[id];
        setMessageStatuses(items => ({ ...items, [id]: "completed" }));
        setMessageStreams(items => { const next = { ...items }; delete next[id]; return next; });
        setMessageInFlight(items => { const next = { ...items }; delete next[id]; return next; });
      }
    } catch (requestError) {
      if (currentAttempt()) {
        if (project.nativeWorkspace && currentProjectId.current === id) {
          void getProjectRevisions(id).then(({ revisions }) => {
            if (currentAttempt() && currentProjectId.current === id && Array.isArray(revisions)) {
              setRevisions(items => [...revisions, ...items.filter(item => !revisions.some(saved => saved.id === item.id))]);
            }
          }).catch(() => {});
        }
        setMessageDrafts(items => !items[id] ? { ...items, [id]: retryMessage === undefined ? original || text : items[id] || "" } : items);
        setMessageErrors(items => ({ ...items, [id]: requestError instanceof Error ? requestError.message : "消息发送失败，请重试" }));
        setMessageStatuses(items => ({ ...items, [id]: conversationFailureStatus(requestError) }));
        setMessageRuns(items => ({ ...items, [id]: { ...items[id], finishedAt: Date.now() } }));
      }
    } finally {
      if (currentAttempt()) {
        messageLocks.current.delete(id);
        setMessagePending(items => ({ ...items, [id]: false }));
        if (mode === "understanding" && currentProjectId.current === id) setIsBusy(false);
      }
    }
  }

  useEffect(() => {
    const initial = firstNativeRequest.current;
    if (!initial || initial.id !== project?.id || page !== "project") return;
    firstNativeRequest.current = null;
    void sendConversationMessage("discussion", initial.message);
    // Only a newly created project queues its first message. Opening a project
    // or restoring a route observes the existing run.
  }, [project?.id, page]);

  async function enqueueConversationFollowup() {
    if (!project) return;
    const id = project.id, original = draftRef.current[id] || '';
    const input = conversationInputs[id] || {};
    const version = draftVersion.current[id] || 0;
    const key = JSON.stringify([id, original, input, version]);
    if (!original.trim() || submittingFollowups.current.has(key)) return;
    submittingFollowups.current.add(key);
    setMessageErrors(items => ({ ...items, [id]: '' }));
    try {
      await durableConversation.enqueue(id, original, input, version);
      setMessageDrafts(items => (draftVersion.current[id] || 0) === version && items[id] === original ? { ...items, [id]: '' } : items);
      setConversationInputs(items => JSON.stringify(items[id] || {}) === JSON.stringify(input) ? { ...items, [id]: { ...input, attachments: undefined, freshContext: undefined, forkFromRunId: undefined } } : items);
    } catch (error) { setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : '消息尚未确认保存，请保留草稿并重试' })); }
    finally { submittingFollowups.current.delete(key); }
  }

  async function editDeliverable(deliverableId: Deliverable["id"], input: { title: string; lines: string[] }) {
    if (!project) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try { const updated = await saveDeliverable(requestProjectId, deliverableId, input); if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return; setDeliverables((items) => items.map((item) => item.id === updated.id ? updated : item)); }
    catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "交付物保存失败"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function approveProjectDeliverable(deliverableId: Deliverable["id"], version?: number) {
    if (!project || isBusy) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try { const updated = await approveDeliverable(requestProjectId, deliverableId, version ?? (deliverables.find(item => item.id === deliverableId)?.version || 1)); if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return; setDeliverables((items) => items.map((item) => item.id === updated.id ? updated : item)); }
    catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "交付物批准失败"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function rebuildCurrentTaskPackage() {
    if (!project) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    const prototype = deliverables.find((item) => item.id === "prototype");
    const prototypeVersion = prototype ? prototype.version || 1 : undefined;
    setIsBusy(true); setError("");
    try {
      const result = await rebuildTaskPackage(requestProjectId, prototypeVersion);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return;
      setDeliverables((items) => items.map((item) => item.id === result.deliverable.id ? result.deliverable : item));
      setTab("task");
    } catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务包重建失败"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function createTasksFromTaskPackage(implementationTarget: ImplementationTarget) {
    if (!project) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const result = await createAgentTasksFromDeliverable(requestProjectId, "task", implementationTarget);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return;
      setDeliverables((items) => items.map((item) => item.id === result.deliverable.id ? result.deliverable : item));
      setAgentEntryFocus(); setIsBusy(false); setPage("agent");
    } catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "任务包创建任务失败"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function startCompleteImplementation(implementationTarget: ImplementationTarget, implementationMode: ProjectImplementationMode = "explore") {
    if (!project) return;
    const requestProjectId = project.id;
    const epoch = navigationEpoch.current;
    setIsBusy(true); setError("");
    try {
      const result = await startProjectImplementation(requestProjectId, implementationTarget, implementationMode);
      if (epoch !== navigationEpoch.current || project?.id !== requestProjectId) return;
      setDeliverables((items) => items.map((item) => item.id === result.deliverable.id ? result.deliverable : item));
      setLiveAgentState(result.state); setAgentEntryFocus(); setIsBusy(false); setPage("agent");
    } catch (requestError) { if (epoch === navigationEpoch.current && project?.id === requestProjectId) setError(requestError instanceof Error ? requestError.message : "完整项目实施启动失败"); }
    finally { if (epoch === navigationEpoch.current) setIsBusy(false); }
  }

  async function openSavedProject(savedProject: Project, destination: Page = "project") {
    const epoch = ++navigationEpoch.current;
    setOpeningProject(savedProject.name);
    setNavigationError("");
    try {
      const [result, revisionResult, activeGeneration] = await Promise.all([
        getProjectDeliverables(savedProject.id),
        getProjectRevisions(savedProject.id),
        getActivePrototypeGeneration(savedProject.id).catch(() => ({ job: null }))
      ]);
      if (epoch !== navigationEpoch.current) return;
      setProject(savedProject);
      setDeliverables(result.deliverables || []);
      setRevisions(Array.isArray(revisionResult.revisions) ? revisionResult.revisions : []);
      setGenerationJob(activeGeneration.job);
      const activeGenerationRunning = Boolean(activeGeneration.job && ["queued", "running"].includes(activeGeneration.job.status));
      setIsBusy(activeGenerationRunning);
      if (activeGenerationRunning) window.localStorage.setItem(generationJobStorageKey(savedProject.id), activeGeneration.job!.id);
      setAgentEntryFocus(); setLiveAgentState(null); setPage(destination);
      setStage(resumeProjectStage(result.deliverables, activeGeneration.job, savedProject));
      setTab(preferredDeliveryTab(savedProject, result.deliverables || []));
      resetPageScroll();
    } catch (requestError) {
      if (epoch === navigationEpoch.current) setNavigationError(requestError instanceof Error ? requestError.message : "项目读取失败");
    } finally {
      if (epoch === navigationEpoch.current) setOpeningProject("");
    }
  }

  const canRefineUnderstanding = Boolean(project && planning.run?.status !== "running" && !deliverables.length && !liveAgentState?.tasks.length && !(generationJob && ["queued", "running"].includes(generationJob.status)));
  const currentTabId = deliverables.find(item => page === "project" && stage === "delivery" && item.id === tab)?.id;
  const [pageFocus, setPageFocus] = useState({ key: "", page: "" });
  const tabTarget = currentTabId ? targetFor(currentTabId) : undefined;
  const focusKey = JSON.stringify([project?.id, currentTabId, tabTarget?.version]);
  const focusedPage = focusKey === pageFocus.key ? pageFocus.page : "";
  const visibleTarget = focusedPage.trim() && (currentTabId === "prototype" || !currentTabId && project?.nativeWorkspace)
    ? { deliverableId: "prototype" as const, ...tabTarget, page: focusedPage.trim() } : tabTarget;
  function targetFor(id: Deliverable["id"]): ProjectRevisionTarget | undefined {
    const item = deliverables.find(candidate => candidate.id === id);
    return item && { deliverableId: id, version: deliverableFocus?.id === id ? deliverableFocus.version : item.version || 1 };
  }

  const activeTurns = useRef(new Map<string, AbortController>());
  async function executeTurn(owner: Project, text: string, viewed?: ProjectRevisionTarget) {
    const id = owner.id;
    if (activeTurns.current.has(id)) return;
    const controller = new AbortController();
    const epoch = navigationEpoch.current;
    activeTurns.current.set(id, controller);
    setRouting(items => ({ ...items, [id]: true }));
    setMessageErrors(items => ({ ...items, [id]: "" }));
    setMessageDrafts(items => items[id]?.trim() === text ? { ...items, [id]: "" } : items);
    try {
      const starterId = !owner.selectedStarter && !owner.companyTemplate ? readDraftStarterId(id) : undefined;
      const result = await runWorkbenchTurn(id, text, viewed, controller.signal, starterId);
      if (navigationEpoch.current !== epoch) return;
      setProject(result.project);
      setDeliverables(result.deliverables);
      setRevisions(items => [result.revision, ...items.filter(item => item.id !== result.revision.id)]);
      setDeliverableFocus(null);
      if (result.job) {
        setGenerationJob(result.job);
        setStage("preparation"); setTab("prototype");
        window.localStorage.setItem(generationJobStorageKey(id), result.job.id);
        setIsBusy(true);
      } else if (result.maintenance) {
        const task = result.maintenance;
        Modal.confirm({ title: "加入实施任务", content: <><p>{task.title}</p><p>工作区：{result.project.runtimeConfig?.workspacePath || result.project.workspacePath}</p><ul>{task.acceptanceCriteria.map((line, index) => <li key={index}>{line}</li>)}</ul></>,
          okText: "创建待执行任务", cancelText: "留在对话",
          onOk: async () => {
            if (navigationEpoch.current !== epoch) return;
            try {
              const state = await createAgentTask(id, task);
              if (navigationEpoch.current !== epoch) return;
              setLiveAgentState(state); setAgentEntryFocus({ taskId: state.tasks[0]?.id }); setPage("agent");
            } catch (error) {
              setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "创建任务失败" }));
              throw error;
            }
          } });
      } else if (result.targetId) {
        setStage("delivery"); setTab(result.targetId);
      }
    } catch (error) {
      setMessageErrors(items => ({ ...items, [id]: controller.signal.aborted ? "本轮已停止。" : error instanceof Error ? error.message : "请求失败" }));
      setMessageDrafts(items => items[id] ? items : { ...items, [id]: text });
    } finally {
      activeTurns.current.delete(id);
      setRouting(items => ({ ...items, [id]: false }));
    }
  }

  async function sendFromComposer() {
    if (!project) return;
    const id = project.id;
    const original = draftRef.current[id] || "";
    const message = original.trim();
    if (!message || confirmingProjects.current.has(id) || routingLocks.current.has(id) || messageLocks.current.has(id)) return;
    if (project.nativeWorkspace) { void sendConversationMessage("discussion"); return; }
    if (project.agentWorkspace || stage === "delivery" && isDirectIntake(project)) {
      if (!isBusy && !routing[id]) await executeTurn(project, message, visibleTarget);
      return;
    }
    const epoch = navigationEpoch.current;
    routingLocks.current.add(id);
    setRouting(items => ({ ...items, [id]: true }));
    setMessageErrors(items => ({ ...items, [id]: "" }));
    delete retryEdits.current[id];
    delete retryUnderstanding.current[id];
    try {
      const intent = explicitlyDiscusses(message) ? { action: "discussion" as const }
        : await resolveMessageIntent(id, { message, viewed: visibleTarget, clarification: clarifications.current[id] });
      if (epoch !== navigationEpoch.current || currentProjectId.current !== id || draftRef.current[id] !== original) return;
      if (intent.action === "clarify") {
        clarifications.current[id] = { original: clarifications.current[id]?.original || message, question: intent.question };
        setComposerNotices(items => ({ ...items, [id]: intent.question }));
        setMessageDrafts(items => ({ ...items, [id]: "" }));
        return;
      }
      delete clarifications.current[id];
      setComposerNotices(items => ({ ...items, [id]: "" }));
      if (intent.action === "discussion") {
        void sendConversationMessage("discussion");
      } else if (isBusy || (intent.action === "understanding" && !canRefineUnderstanding)) {
        setComposerNotices(items => ({ ...items, [id]: "当前成果正在处理，请稍后再发送修改要求。" }));
      } else if (intent.action === "understanding") {
        retryUnderstanding.current[id] = intent.instruction;
        void sendConversationMessage("understanding", undefined, undefined, intent.instruction);
      } else {
        const target = targetFor(intent.deliverableId);
        if (!target) throw new Error("目标成果已变化，请重新选择要修改的成果。");
        void sendScopedRevision(intent.instruction, target, original);
      }
    } catch (error) {
      setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "消息处理失败，请重试。" }));
    } finally {
      routingLocks.current.delete(id);
      setRouting(items => ({ ...items, [id]: false }));
    }
  }
  const recoveryHistory = useConversationRecoveryHistory(project?.id, Boolean(project && messagePending[project.id]), project ? messageRuns[project.id]?.id : undefined);
  const messageComposer: ProjectMessageComposerProps = {
    value: revision, onChange: setRevision,
    pageFocus: currentTabId === "prototype" || !currentTabId && project?.nativeWorkspace
      ? { value: focusedPage, onChange: value => setPageFocus({ key: focusKey, page: value }) } : undefined,
    blocked: Boolean(project && (confirmingProjects.current.has(project.id) || planning.run?.status === "running")),
    placeholder: page === "project" && stage === "understanding" && canRefineUnderstanding ? "哪里理解得不对？直接告诉我…" : undefined,
    busy: isBusy, routing: Boolean(project && routing[project.id]),
    notice: project ? routing[project.id] ? "正在处理你的请求…" : durableConversation.error || composerNotices[project.id] : undefined,
    pending: Boolean(project && messagePending[project.id]),
    pendingMessage: project ? messageInFlight[project.id] : "",
    error: project ? messageErrors[project.id] || "" : "",
    status: project ? messageStatuses[project.id] || "idle" : "idle",
    failedMessage: project ? messageInFlight[project.id] || "" : "",
    streamReply: project ? messageStreams[project.id] || "" : "",
    run: project ? messageRuns[project.id] : undefined,
    onRetry: () => {
      if (!project) return;
      const edit = retryEdits.current[project.id];
      if (edit) void sendScopedRevision(edit.instruction, edit.target, edit.original);
      else if (retryUnderstanding.current[project.id]) void sendConversationMessage("understanding", messageInFlight[project.id], undefined, retryUnderstanding.current[project.id]);
      else void sendConversationMessage("discussion", messageInFlight[project.id]);
    },
    recoveryItems: recoveryHistory.items, recoveryControls: recoveryHistory.controls,
    onRetryRun: item => { void sendConversationMessage("discussion", item.message, item.runId); },
    input: project ? conversationInputs[project.id] || {} : {},
    onInputChange: input => { if (project) setConversationInputs(items => ({ ...items, [project.id]: input })); },
    controls: project && <ConversationControls key={project.id} project={project} revisions={revisions} input={conversationInputs[project.id] || {}} onChange={input => setConversationInputs(items => ({ ...items, [project.id]: input }))}
      onDraft={setRevision} run={messageRuns[project.id]} inbox={durableConversation.view}
      onQueueAction={(itemId, body) => durableConversation.mutate(project.id, itemId, body.action === 'edit' ? { action: 'edit', revision: body.revision, message: body.message || '' } : { action: body.action, revision: body.revision })}
      onResume={() => durableConversation.pause(project.id, false)} onPause={() => durableConversation.pause(project.id, true)}
      onRollback={async runId => {
        const response = await fetch(`/api/projects/${encodeURIComponent(project.id)}/conversation/runs/${encodeURIComponent(runId)}/rollback`, { method: 'POST' });
        if (!response.ok) { const error = await response.json(); throw new Error(error.message || '撤回未完成'); }
        const result = await getProjectRevisions(project.id); if (currentProjectId.current === project.id) setRevisions(result.revisions);
      }} />,
    onStop: project && activeTurns.current.has(project.id) ? () => activeTurns.current.get(project.id)?.abort() : project && (messagePending[project.id] || durableConversation.view?.items.some(item => item.status === "sending")) ? () => {
      const id = project.id;
      const attempt = messageAttempts.current[id];
      stoppedAttempts.current[id] = attempt;
      void durableConversation.pause(id, true, true).catch(error => setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "队列暂停未确认" })));
      setMessageStatuses(items => ({ ...items, [id]: "stopping" }));
      if (!messageRuns[id]?.id) return; // Late creation ACK is fenced above.
      void cancelConversationRun(messageRuns[id]!.id!).catch(error => {
        if (messageAttempts.current[id] !== attempt || !messageLocks.current.has(id)) return;
        delete stoppedAttempts.current[id];
        setMessageStatuses(items => ({ ...items, [id]: "replying" }));
        setMessageErrors(items => ({ ...items, [id]: error instanceof Error ? error.message : "停止失败，请重试" }));
      });
    } : undefined,
    onSteer: project && messagePending[project.id] && messageStatuses[project.id] !== "stopping" ? () => { void enqueueConversationFollowup(); } : undefined,
    onSend: () => { if (project && (conversationInputs[project.id]?.delivery === 'next' || project.nativeWorkspace && conversationInputs[project.id]?.attachments?.length || durableConversation.view?.items.some(item => ['queued', 'sending', 'received', 'failed'].includes(item.status)))) void enqueueConversationFollowup(); else void sendFromComposer(); }
  };
  const planningChangeKey = planning.run
    ? [planning.run.id, planning.run.stage, planning.run.status, planning.run.preview, planning.run.details.length].join("|")
    : undefined;
  const withConversation = (content: ReactNode, decision?: ReactNode) => project
    ? <ProjectStageLayout previewLabel={decision ? stage === "preparation" ? "生成摘要" : "项目理解" : undefined} execution={page === "agent"} projectName={project.name} conversationPending={messageComposer.pending} conversation={<ProjectDiscussion key={project.id} project={project} records={revisions} decision={decision && stage === "understanding" && planning.run
      ? <PlanningProgressMessage run={planning.run} onRetry={() => { if (!isBusy) void planning.start(project); }} /> : decision}
      decisionChangeKey={planningChangeKey} composer={messageComposer} input={<ProjectFileComposer project={project} messageComposer={messageComposer}
        agentRunning={liveAgentState?.projectId === project.id && liveAgentState.tasks.some(task => task.status === "running")}
        onProjectChange={updated => { if (currentProjectId.current === updated.id) setProject(updated); }} />} />}>{content}</ProjectStageLayout>
    : content;

  const switchToNative = () => {
    if (!project || isBusy || messageComposer.pending) return;
    const epoch = navigationEpoch.current;
    const id = project.id;
    void enableNativeWorkspace(id).then(({ project }) => {
      if (epoch !== navigationEpoch.current || currentProjectId.current !== id) return;
      setProject(project);
      setStage("delivery");
      setTab("overview");
    }).catch(error => setNavigationError(error instanceof Error ? error.message : "切换工作区会话失败"));
  };

  const projectFocused = Boolean(project && ["project", "agent", "review"].includes(page));
  const intake = stage === "start" && (page === "home" || page === "project" && !openingProject && !failedProjectRoute);
  const navigationContext = projectFocused ? project!.id : "global";
  const navigationIsCollapsed = collapsedNavigation[navigationContext] ?? (projectFocused || intake);
  const navigation = <Sidebar page={page} deliveryMode={page === "project" && stage !== "start"} onNavigate={setPage} />;
  return (
    <Layout hasSider={!navigationIsCollapsed} className={`app-shell${projectFocused ? " project-focus-shell" : ""}${navigationIsCollapsed ? " navigation-collapsed" : ""}${intake ? " intake-shell" : ""}`}>
      {!navigationIsCollapsed && navigation}
      <Layout.Content className="main-shell">
        <Header project={project} stage={stage} page={page} intake={intake} onHome={() => setPage("home")} workspaceAction={page === "project" && project && !project.nativeWorkspace && project.role !== "acceptance-fixture" ? <Button type="text" disabled={isBusy || messageComposer.pending} onClick={switchToNative}>使用工作区会话</Button> : undefined} navigation={<NavigationToggle collapsed={navigationIsCollapsed} onToggle={() => setCollapsedNavigation(items => ({ ...items, [navigationContext]: !navigationIsCollapsed }))} />} />
        {openingProject && <div className="navigation-feedback" role="status">正在打开{openingProject}…</div>}
        {navigationError && <Alert className="navigation-feedback error-message" type="error" title={<>{navigationError}</>} action={failedProjectRoute && <Button onClick={() => void restoreRoute(failedProjectRoute)}>重新打开项目</Button>} />}
        {project && generationJob && stage !== "understanding" && !(page === "project" && stage === "preparation") && generationJob.status !== "completed" && <GenerationJobStatus job={generationJob} onCancel={() => void cancelGeneration()} onRetry={() => void retryGeneration()} onEditConfig={editGenerationConfig} onRecover={() => void recoverGeneration()} busy={isBusy} />}
        {page === "projects" && <ProjectsPageV2 onOpen={(savedProject) => void openSavedProject(savedProject)} onProjectChange={(savedProject) => { if (project?.id === savedProject.id) setProject(savedProject); }} onProjectDelete={(projectId) => { if (project?.id !== projectId) return; setProject(null); setIdea(""); setUploadedFiles([]); setDraftResources([]); setRevisions([]); setDeliverables([]); setStage("start"); }} />}
        {page === "materials" && <MaterialsPage key="materials" kind="materials" project={project} onProjectChange={setProject} onCreateProject={resetProject} />}
        {page === "design-systems" && <MaterialsPage key="design-systems" kind="design-systems" project={project} onProjectChange={setProject} onCreateProject={resetProject} onConfigureAgent={() => setPage("settings")} />}
        {page === "templates" && <MaterialsPage key="templates" kind="templates" project={project} currentStarterId={deliverables.find((item) => item.id === "prototype")?.artifact?.generationContext?.starter?.id} onProjectChange={setProject} onOpenProject={(savedProject) => void openSavedProject(savedProject)} onCreateProject={resetProject} onConfigureAgent={() => setPage("settings")} onUseOfficialTemplate={(template) => { returnToIntakeForTemplate(); setPreferredCompanyTemplateId(""); setPreferredPrototypeStarterId(template.id); setPreferredPrototypeStarterLabel(template.label); }} onUseCompanyTemplate={(template) => { returnToIntakeForTemplate(); setPreferredPrototypeStarterId(""); setPreferredPrototypeStarterLabel(""); setPreferredCompanyTemplateId(template.id); }} onUseProjectTemplate={(template) => { returnToIntakeForTemplate(); setPreferredPrototypeStarterId(""); setPreferredPrototypeStarterLabel(""); setPreferredCompanyTemplateId(""); setIdea(template.starterPrompt); }} />}
        {page === "review" && (project ? <ReviewPage project={project} deliverables={deliverables} onBack={() => { setPage("project"); setStage("delivery"); }} onOpenDeliverable={(target) => { setPage("project"); setStage("delivery"); setTab(target); }} onOpenAgent={() => { setAgentEntryFocus(); setPage("agent"); }} /> : <ProjectEntryPage title="选择评审项目" action="进入评审" onOpen={(savedProject) => void openSavedProject(savedProject, "review")} />)}
        {page === "settings" && <SettingsPageV2 draft={settingsDraft.current} onDraftChange={(draft, savedDraft) => { if (!savedDraft || settingsDraft.current === savedDraft) settingsDraft.current = draft; }} section={settingsSection} onSectionChange={setSettingsSection} onClose={() => setPage(settingsReturnPage.current)} onOpenResources={(target) => setPage(target === "design-systems" ? "design-systems" : target === "templates" ? "templates" : "materials")} />}
        {page === "agent" && !openingProject && (project ? withConversation(<AgentCenterPageV2 project={project} focus={agentFocus} onViewChange={setAgentRoute} onConfigureAgent={() => setPage("settings")} onBack={() => { void getProjectDeliverables(project.id).then((result) => setDeliverables(result.deliverables)); setPage("project"); setStage("delivery"); }} />) : <ProjectEntryPage title="选择执行项目" action="进入执行中心" onOpen={(savedProject) => void openSavedProject(savedProject, "agent")} />)}
        {(page === "home" || (page === "project" && !openingProject && !failedProjectRoute)) && (
          <>
            {intake && <StartPageA resources={draftResources} onResources={setDraftResources} idea={idea} setIdea={setIdea} uploadedFiles={uploadedFiles} onFiles={setUploadedFiles} companyTemplateId={preferredCompanyTemplateId} officialStarterId={preferredPrototypeStarterId} officialStarterLabel={preferredPrototypeStarterLabel} onClearTemplate={() => { setPreferredCompanyTemplateId(""); setPreferredPrototypeStarterId(""); setPreferredPrototypeStarterLabel(""); }} onCreateProposal={startProjectTurn} onNavigate={setPage} isBusy={draftCreationPending} error={intakeError} />}
            {stage === "understanding" && project && <UnderstandingPage renderStage={withConversation} key={project.id} project={project} confirming={confirmingProjects.current.has(project.id)} confirmationBlocked={!canRefineUnderstanding || messageComposer.pending || !!messageComposer.routing} onReturnToDelivery={() => { setStage("delivery"); setTab("overview"); }} locked={deliverables.length > 0 || Boolean(liveAgentState?.tasks.length)} onContinue={(profile) => void confirmProjectUnderstanding(profile)} isBusy={isBusy} error={error} generationJob={generationJob} onCancelGeneration={() => void cancelGeneration()} onRetryGeneration={() => void retryGeneration()} onEditGenerationConfig={editGenerationConfig} onRecoverGeneration={() => void recoverGeneration()} />}
            {stage === "preparation" && project && <PrototypePreparationPage renderStage={withConversation} project={project} initialStarterId={project.companyTemplate?.id || project.selectedStarter?.id || readDraftStarterId(project.id)} onBack={() => setStage("understanding")} onGenerate={generate} isBusy={isBusy} error={error} generationJob={generationJob} onCancelGeneration={() => void cancelGeneration()} onRetryGeneration={() => void retryGeneration()} onEditGenerationConfig={editGenerationConfig} onRecoverGeneration={() => void recoverGeneration()} />}
            {stage === "delivery" && project && <DeliveryPage onWorkspaceRevisionChange={revision => setRevisions(items => items.map(item => item.id === revision.id ? revision : item))} firstProposalProgress={directDraft ? {
              changeKey: planningChangeKey,
              content: planning.run
                ? <PlanningProgressMessage directDraft run={planning.run} onRetry={() => { if (!isBusy) void planning.start(project); }} />
                : planning.observing || firstProposalRequest.current
                  ? <Spin size="small" aria-label="正在读取生成状态" />
                  : <WorkbenchButton type="button" onClick={() => void planning.start(project)}>生成首版方案</WorkbenchButton>
            } : undefined} onContinueProposal={continueProposal} onExpandProposal={() => void expandCurrentProposal()} onSyncCascade={(item) => void syncRevisionCascade(item)} messageComposer={messageComposer} project={project} deliverables={deliverables} deliverableFocus={deliverableFocus} onDeliverableFocusChange={setDeliverableFocus} liveAgentState={liveAgentState} generationActive={Boolean(generationJob && ["queued", "running"].includes(generationJob.status))} tab={tab} setTab={setTab} revisions={revisions} isBusy={isBusy} error={error} onProjectChange={updated => { if (currentProjectId.current === updated.id) setProject(updated); }} onAgentStateChanged={handleLiveAgentState} onSaveDeliverable={(id, input) => void editDeliverable(id, input)} onApproveDeliverable={(id, version) => void approveProjectDeliverable(id, version)} onRebuildTaskPackage={() => void rebuildCurrentTaskPackage()} onDeliverableUpdated={(updated) => setDeliverables((items) => items.map((item) => item.id === updated.id ? updated : item))} onCreateTasks={(implementationTarget) => void createTasksFromTaskPackage(implementationTarget)} onStartImplementation={(implementationTarget, implementationMode) => void startCompleteImplementation(implementationTarget, implementationMode)} onBack={() => setStage("understanding")} onOpenPreparation={() => setStage("preparation")} onOpenAgent={(focus) => { setAgentEntryFocus(focus); setPage("agent"); }} onOpenReview={() => setPage("review")} />}
          </>
        )}
      </Layout.Content>
    </Layout>
  );
}

function GenerationJobStatus({ job, onCancel, onRetry, onEditConfig, onRecover, busy = false }: { job: PrototypeGenerationJob; onCancel?: () => void; onRetry?: () => void; onEditConfig?: () => void; onRecover?: () => void; busy?: boolean }) {
  const [, setTick] = useState(0);
  const [failureDetailsJobId, setFailureDetailsJobId] = useState<string | null>(null);
  const active = ["queued", "running"].includes(job.status);
  const terminal = ["failed", "cancelled", "interrupted"].includes(job.status);
  const showFailureDetails = terminal && failureDetailsJobId === job.id;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active, job.id]);
  const label = job.phase === "queued" ? "原型生成已排队" : job.phase === "failed" ? "原型生成失败" : job.phase === "interrupted" ? "原型生成被服务重启中断" : job.phase === "cancelled" ? "原型生成已停止" : "正在生成原型、截图和视觉评审";
  const statusBadge = job.status === "queued" ? "当前状态：排队中" : job.status === "running" ? "当前状态：生成中" : job.status === "failed" ? "当前状态：生成失败" : job.status === "interrupted" ? "当前状态：服务重启中断" : "当前状态：已停止";
  const stageDetail = job.phase === "queued"
    ? "等待执行队列分配"
    : job.phase === "planning"
      ? "正在整理项目 Brief 与交付规划"
      : job.phase === "prototype"
        ? "正在生成原型文件与交互契约"
        : job.phase === "review"
          ? "正在执行浏览器截图与视觉评审"
          : job.phase === "interrupted"
            ? "Bridge 重启中断了本次生成，可重试冻结配置或恢复保留工作区"
            : job.phase === "cancelled"
            ? "已由用户主动停止，当前制品版本保持不变"
            : "生成任务中断，可重试本次配置或调整参数";
  const provider = job.provider;
  const route = provider ? `思考 ${provider.thinking || "未配置"} · 执行 ${provider.execution || "未配置"} · 复评 ${provider.review || "未配置"}` : "等待读取 Agent 路由";
  const model = provider?.models?.execution || provider?.models?.thinking;
  return <div className={`generation-job-status global-generation-job status-${job.status}${terminal ? " failed" : ""}`} role={terminal ? "alert" : "status"}>
    <Flex className="generation-job-heading">
      <div><strong>{label}</strong><Tag variant="filled" color={active ? "processing" : "warning"} className="generation-job-badge">{statusBadge}</Tag></div>
      <span>{job.phase === "cancelled" ? "当前制品版本保持不变" : route}{model && job.phase !== "cancelled" ? ` · ${model}` : ""}</span>
    </Flex>
    <small>阶段：{stageDetail} · 已运行 {formatElapsed(job.startedAt, job.finishedAt)} · 最近更新 {new Date(job.updatedAt).toLocaleTimeString("zh-CN")} · 任务 {job.id}{job.retryOf ? ` · 重试自 ${job.retryOf}` : ""}</small>
    {job.error && <em>原因：{job.error.code} · {job.error.message}</em>}
    {job.workspace && <small>保留工作区：{job.workspace}</small>}
    {(onCancel || onRetry || onEditConfig || onRecover || terminal) && <Flex className="generation-job-actions">
      {active && onCancel && <WorkbenchButton type="button" className="ghost-button danger" disabled={false} onClick={onCancel}>停止生成</WorkbenchButton>}
      {terminal && onRetry && <WorkbenchButton type="button" className="ghost-button" disabled={busy} onClick={onRetry}>重试本次配置</WorkbenchButton>}
      {terminal && onEditConfig && <WorkbenchButton type="button" className="ghost-button" disabled={busy} onClick={onEditConfig}>修改配置</WorkbenchButton>}
      {terminal && job.workspace && onRecover && <WorkbenchButton type="button" className="ghost-button" disabled={busy} onClick={onRecover}>恢复失败现场</WorkbenchButton>}
    </Flex>}
    {terminal && <WorkbenchDisclosure
      key={job.id}
      className="generation-job-failure-disclosure"
      open={showFailureDetails}
      onToggle={event => setFailureDetailsJobId(event.currentTarget.open ? job.id : null)}
      summary={showFailureDetails ? "收起失败详情" : "查看失败详情"}
    >
      <section className="generation-job-failure-details" aria-label="生成失败详情">
        <div><span>错误代码</span><strong>{job.error?.code || "UNKNOWN"}</strong></div>
        <div><span>详细原因</span><strong>{job.error?.message || "未记录详细错误信息"}</strong></div>
        <div><span>保留工作区</span><strong>{job.workspace || "未保留候选工作区（规划阶段中断或已清理）"}</strong></div>
        <div><span>执行路由</span><strong>{route}{model ? ` · ${model}` : ""}</strong></div>
        {job.input && <div><span>本次冻结参数</span><strong>{`候选数 ${job.input.variantCount || 2} · 构图 ${job.input.visualMode || "auto"}${job.input.starterId ? ` · 样板 ${job.input.starterId}` : ""}${job.input.designSystem ? ` · 设计体系 ${job.input.designSystem.id}` : ""}`}</strong></div>}
      </section>
    </WorkbenchDisclosure>}
  </div>;
}

function Sidebar({ page, deliveryMode, onNavigate }: { page: Page; deliveryMode: boolean; onNavigate: (page: Page) => void }) {
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const menuRef = useRef<HTMLElement>(null);
  const resourcePages = ["materials", "design-systems", "templates"];
  const keys = [
    page === "home" || page === "project" && !deliveryMode ? "home"
      : page === "projects" || deliveryMode || page === "review" || page === "agent" ? "projects" : page
  ];
  useEffect(() => {
    setResourcesOpen(window.innerWidth > 768 && ["materials", "design-systems", "templates"].includes(page));
  }, [page]);
  useEffect(() => {
    if (!resourcesOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (window.innerWidth <= 768 && !menuRef.current?.contains(event.target as Node)) setResourcesOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [resourcesOpen]);

  const items: MenuProps["items"] = [
    { key: "home", label: <span aria-label="工作台">首页</span>, icon: <Sparkles size={16} />, className: "nav-item" },
    { key: "projects", label: <span aria-label="项目库">项目库</span>, icon: <FolderKanban size={16} />, className: "nav-item" },
    {
      key: "resources", label: "资源与工具", icon: <LibraryBig size={16} />,
      className: "sidebar-antd-resources",
      children: [
        { key: "materials", label: "素材库", icon: <FileText size={15} />, className: "nav-item" },
        { key: "design-systems", label: "设计体系", icon: <Palette size={15} />, className: "nav-item" },
        { key: "templates", label: "模板库", icon: <LayoutTemplate size={15} />, className: "nav-item" }
      ]
    }
  ];
  return <Layout.Sider id="main-navigation" className="sidebar" aria-label="主导航" width="var(--sp-sidebar-width)" theme="light" trigger={null}>
    <Flex className="brand-row" align="center" gap={8}>
      <WorkbenchButton className="brand" type="button" onClick={() => onNavigate("home")} aria-label="SpecPilot 首页"><span>S</span></WorkbenchButton>
      <div className="brand-name">SpecPilot</div>
      <WorkbenchButton className="mobile-settings-button" type="button" aria-label="打开设置" title="设置" onClick={() => onNavigate("settings")}><Settings size={17} /></WorkbenchButton>
    </Flex>
    <nav ref={menuRef} onKeyDown={event => { if (event.key === "Escape") setResourcesOpen(false); }}>
      <Menu mode="inline" inlineIndent={12} items={items} selectedKeys={keys} openKeys={resourcesOpen ? ["resources"] : []}
        onOpenChange={openKeys => setResourcesOpen(openKeys.includes("resources"))}
        onClick={({ key }) => {
          if (resourcePages.includes(key) && window.innerWidth <= 768) setResourcesOpen(false);
          onNavigate(key as Page);
        }} className="sidebar-antd-menu" />
    </nav>
    <div className="sidebar-bottom">
      <WorkbenchButton aria-label="设置" aria-current={page === "settings" ? "page" : undefined} className={page === "settings" ? "nav-item active" : "nav-item"} type="button" onClick={() => onNavigate("settings")}><Settings size={16} /><span>设置</span></WorkbenchButton>
    </div>
  </Layout.Sider>;
}

function Header({ project, stage, page, intake, onHome, navigation, workspaceAction }: { project: Project | null; stage: Stage; page: Page; intake: boolean; onHome?: () => void; navigation?: ReactNode; workspaceAction?: ReactNode }) {
  if (intake) return <header className="header intake-header">
    <div className="intake-header-leading">{navigation}<span className="intake-wordmark">SpecPilot</span></div>
    <div className="intake-local-mode"><span className="status-dot" aria-hidden="true" />本地模式</div>
  </header>;
  const isGlobalLibraryPage = ["projects", "materials", "design-systems", "templates", "settings", "review"].includes(page);
  if (isGlobalLibraryPage) return <header className="header intake-header global-top-header">
    <div className="intake-header-leading">{navigation}<span className="intake-wordmark">SpecPilot</span></div>
    <div className="intake-local-mode"><span className="status-dot" aria-hidden="true" />本地模式</div>
  </header>;
  const pageLabel = page === "home" ? "首页" : page === "agent" ? "项目执行" : stage === "start" ? "首页" : stage === "understanding" ? "项目理解" : "项目工作台";
  return <header className={page === "project" && stage === "delivery" ? "header delivery-header" : "header"}><div className="breadcrumb">{navigation}{onHome && <WorkbenchButton type="button" className="project-navigation-toggle" aria-label="返回首页" title="返回首页" onClick={onHome}><Sparkles size={15} /></WorkbenchButton>}<Breadcrumb separator={<ChevronRight size={14} />} items={[{ title: "SpecPilot" }, { title: <strong>{page === "project" ? project?.name || pageLabel : pageLabel}</strong> }]} /></div><Flex className="header-status" align="center">{workspaceAction}<span className="status-dot" />本地模式</Flex></header>;
}

const workflowStageLabels: Record<Stage, string> = { start: "输入项目", understanding: "项目理解", preparation: "原型准备", delivery: "交付与实现" };

function workflowSteps(hasUi?: boolean, outcome?: ProjectOutcome) {
  // Before analysis there is no reliable project shape or target outcome. Keep
  // the entry path neutral instead of implying that every project needs a
  // prototype and implementation.
  if (hasUi === undefined && outcome === undefined) return [{ id: "start" as Stage, label: "输入项目" }, { id: "understanding" as Stage, label: "项目理解" }, { id: "delivery" as Stage, label: "按需产出" }];
  const prototype = Boolean(hasUi && outcome !== "plan");
  const implementation = outcome === "delivery";
  return [
    { id: "start" as Stage, label: "输入项目" },
    { id: "understanding" as Stage, label: "项目理解" },
    ...(prototype ? [{ id: "preparation" as Stage, label: "原型准备" }] : []),
    { id: "delivery" as Stage, label: implementation ? "方案与实现" : prototype ? "方案与确认" : "项目方案" }
  ];
}

function WorkflowGuidance({ current, currentNote, decisionNote, nextTitle, nextNote, hasUi, outcome }: { current: Stage; currentNote: string; decisionNote?: string; nextTitle: string; nextNote: string; hasUi?: boolean; outcome?: ProjectOutcome }) {
  const steps = workflowSteps(hasUi, outcome);
  const currentIndex = Math.max(0, steps.findIndex((step) => step.id === current));
  const currentLabel = steps[currentIndex]?.label || workflowStageLabels[current];
  const resolvedDecision = decisionNote || (current === "understanding"
    ? "确认做什么、页面或无页面边界，以及是否使用模板/设计体系"
    : current === "preparation"
      ? "按需选择样板、设计体系和素材"
      : "审阅当前原型与交付物，决定是否进入实施或调整要求");
  return <section aria-label="项目流程提示"><WorkbenchDisclosure className="workflow-disclosure" summary={<>当前阶段：{currentLabel} · {currentIndex + 1}/{steps.length}</>}><div className="workflow-guidance">
    <div className="workflow-guidance-copy">
      <p><strong>这一步要完成：</strong>{currentNote}</p>
      <p className="workflow-guidance-decision"><strong>你需要决定：</strong>{resolvedDecision}</p>
    </div>
    <div className="workflow-guidance-next">
      <span className="workflow-guidance-label">下一阶段</span>
      <strong>完成后会进入：{nextTitle}</strong>
      <p>{nextNote}</p>
    </div>
    <WorkflowStepTrail steps={steps} current={current} currentIndex={currentIndex} />
  </div></WorkbenchDisclosure></section>;
}

function WorkflowStepTrail({ steps, current, currentIndex, className = "" }: { steps: Array<{ id: Stage; label: string }>; current: Stage; currentIndex: number; className?: string }) {
  return <div className={`workflow-guidance-steps ${className}`.trim()} aria-label="项目阶段">
    <Steps size="small" current={currentIndex} items={steps.map((step, index) => ({
      key: step.id,
      title: step.label,
      status: index < currentIndex ? "finish" : step.id === current ? "process" : "wait",
    }))} />
  </div>;
}

function StartPageA({ resources, onResources, idea, setIdea, uploadedFiles, onFiles, companyTemplateId, officialStarterId, officialStarterLabel, onClearTemplate, onCreateProposal, onNavigate, isBusy, error }: { resources: ComposerResource[]; onResources: (items: ComposerResource[]) => void; idea: string; setIdea: (value: string) => void; uploadedFiles: UploadedFile[]; onFiles: (files: UploadedFile[]) => void; companyTemplateId: string; officialStarterId: string; officialStarterLabel: string; onClearTemplate?: () => void; onCreateProposal: () => void; onNavigate: (page: Page) => void; isBusy: boolean; error: string }) {
  const [fileError, setFileError] = useState("");
  const [readiness, setReadiness] = useState<RuntimeReadiness | null>(null);
  const [companyTemplates, setCompanyTemplates] = useState<CompanyTemplate[]>([]);

  async function readFiles(files: FileList | null) {
    const selectedFiles = Array.from(files || []);
    const prepared = selectedFiles.map((file) => {
      const sourceKind = intakeSourceForFile(file.name, file.type);
      return { file, sourceKind, id: `${sourceKind}:${file.name}:${file.size}:${file.lastModified}` };
    });
    const readable = prepared.filter((item) => isReadableProjectInput(item.file));
    const unsupportedNames = prepared.filter((item) => !readable.includes(item)).map((item) => item.file.name);
    const candidateIds = new Set(readable.map((item) => item.id));
    const retained = uploadedFiles.filter((file) => !candidateIds.has(file.id));
    let totalBytes = retained.reduce((total, file) => total + file.size, 0);
    let imageCount = retained.filter((item) => analysisImageMimeType(item.name, item.type)).length;
    const accepted = readable.filter(({ file }) => {
      const image = analysisImageMimeType(file.name, file.type);
      if (file.size > (image ? ANALYSIS_IMAGE_MAX_BYTES : 50 * 1024 * 1024) || totalBytes + file.size > 50 * 1024 * 1024 || (image && imageCount >= ANALYSIS_IMAGE_MAX_COUNT)) return false;
      totalBytes += file.size;
      if (image) imageCount += 1;
      return true;
    });
    const oversizedNames = readable.filter((item) => !accepted.includes(item)).map((item) => item.file.name);
    setFileError([unsupportedNames.length ? `${unsupportedNames.join("、")} 未加入：当前支持文本、HTML/CSS/SVG、源码与 PNG/JPEG/WebP 图片` : "", oversizedNames.length ? `${oversizedNames.join("、")} 未加入：图片最多 4 张、单张 8MB，材料总计最多 50MB` : ""].filter(Boolean).join("；"));
    const next = await Promise.all(accepted.map(async ({ file, sourceKind, id }) => {
      return {
        id,
        name: file.name,
        type: file.type || "application/octet-stream",
        size: file.size,
        content: analysisImageMimeType(file.name, file.type) ? "" : (await fileToText(file)).slice(0, 100000),
        contentBase64: await fileToBase64(file),
        sourceKind,
        purpose: sourceKind === "prototype" && !/\.(html?|css|js)$/i.test(file.name) ? "reference" as const : "constraint" as const
      };
    }));
    onFiles([...retained, ...next]);
  }

  function handleFiles(event: Pick<ChangeEvent<HTMLInputElement>, "target" | "currentTarget">) {
    const input = event.currentTarget;
    void readFiles(input.files).catch((error: unknown) => {
      setFileError(error instanceof Error ? `资料读取失败：${error.message}` : "资料读取失败，请检查文件后重试");
    }).finally(() => { input.value = ""; });
  }

  useEffect(() => { let active = true; getRuntimeReadiness().then((result) => { if (active) setReadiness(result); }).catch(() => { if (active) setReadiness({ status: "no-provider", providers: [] }); }); return () => { active = false; }; }, []);
  useEffect(() => { if (!companyTemplateId) return; let active = true; void getCompanyTemplates().then(({ templates }) => { if (active) setCompanyTemplates(Array.isArray(templates) ? templates : []); }).catch(() => { if (active) setCompanyTemplates([]); }); return () => { active = false; }; }, [companyTemplateId]);
  const thinkingProvider = readiness?.thinkingProvider;
  const agentReady = thinkingProvider?.available ?? readiness?.status === "ready";
  const thinkingLabel = thinkingProvider
    ? [thinkingProvider.name, thinkingProvider.model || "默认模型"].join(" · ")
    : readiness?.activeProviderName;
  const canStart = Boolean(idea.trim() || resources.length || uploadedFiles.some((file) => file.content.trim() || analysisImageMimeType(file.name, file.type)));
  return <section className="intake-canvas" aria-labelledby="intake-title">
    <div className="intake-content">
      <div className="intake-title">
        <Typography.Title id="intake-title" level={1}>聊聊你的项目</Typography.Title>
        <p>一起理清思路，找到可行的第一步。</p>
      </div>
      <WorkbenchUpload id="intake-files" aria-label="选择项目文件" className="sr-only" accept={projectIntakeAccept()} multiple onChange={handleFiles} />
      {(companyTemplateId || officialStarterId) && <Tag className="intake-template-tag">已选模板 · {companyTemplates.find(template => template.id === companyTemplateId)?.name || officialStarterLabel}</Tag>}
      <div className="intake-composer-frame">
        <MessageComposer label="新建项目" inputLabel="项目需求输入" toolsPlacement="bottomLeft" attachments={<ComposerResourceActions fileInputId="intake-files" disabled={isBusy} draft
          isSelected={(kind, id) => resources.some(item => item.kind === kind && item.id === id)}
          onSelect={item => onResources([...resources, item])} />} submitLabel="发送需求"
          value={idea} onChange={setIdea} onSubmit={onCreateProposal} loading={isBusy}
          disabled={!canStart || isBusy || !agentReady} placeholder="描述你的需求，或添加参考资料…"
          actions={<div className={`a-runtime-state ${agentReady ? "ready" : ""}`}>
            {readiness === null ? <span>检查 Agent…</span> : agentReady ? <><span className="runtime-ready-dot" aria-hidden="true" /><span title={thinkingLabel}>{thinkingLabel} 已就绪</span></> : <WorkbenchButton type="button" onClick={() => onNavigate("settings")}>配置 Agent</WorkbenchButton>}
          </div>}
        />
        <div className="intake-composer-tray">
          <div className="intake-tray-leading">
            <button type="button" className="intake-tray-chip" onClick={() => onNavigate("templates")}>
              <LayoutTemplate size={14} aria-hidden="true" />
              <span>{officialStarterLabel ? `模板：${officialStarterLabel}` : companyTemplateId ? `模板：${companyTemplates.find(t => t.id === companyTemplateId)?.name || "已选公司模板"}` : "选用模板"}</span>
            </button>
            {(companyTemplateId || officialStarterId) && onClearTemplate && <button type="button" className="intake-tray-clear" aria-label="清除已选模板" title="清除已选模板" onClick={onClearTemplate}><X size={13} aria-hidden="true" /></button>}
          </div>
        </div>
        {(uploadedFiles.length > 0 || resources.length > 0) && <Flex className="uploaded-files">
          <div className="uploaded-files-header"><span>待随需求提交 · {uploadedFiles.length + resources.length} 份{resources.length ? "资料" : "文件"}</span>{uploadedFiles.length > 0 && <small>确认文件用途与使用方式</small>}</div>
          {resources.map(item => <Flex className="uploaded-file-row" key={`${item.kind}:${item.id}`}>
            <LibraryBig size={12} /><span className="file-info">{item.label}</span>
            <small>{item.kind === "workspace" ? "我的素材" : item.kind === "official" ? "内置素材" : "设计体系"}</small>
            <WorkbenchButton type="button" aria-label={`移除 ${item.label}`} disabled={isBusy} onClick={() => onResources(resources.filter(selected => selected !== item))}><X size={12} /></WorkbenchButton>
          </Flex>)}
          {uploadedFiles.map((file) => <Flex key={file.id} className="uploaded-file-row">
            <Upload size={12} />
            <span className="file-info">{file.name}<small>{formatBytes(file.size)}</small></span>
            <span className="file-read-status">{analysisImageMimeType(file.name, file.type) ? "视觉输入 · 待分析" : file.content.trim() ? `已解析 ${file.content.length.toLocaleString("zh-CN")} 字` : "内容为空"}</span>
            <WorkbenchSelect aria-label={`${file.name} 用途`} value={file.sourceKind} onChange={(e) => onFiles(uploadedFiles.map((item) => item.id === file.id ? { ...item, sourceKind: e.target.value as IntakeSourceKind } : item))}>
              <option value="document">需求依据</option>
              <option value="prototype">视觉参考 / 原型</option>
              <option value="repository">待改代码</option>
            </WorkbenchSelect>
            <WorkbenchSelect aria-label={`${file.name} 使用方式`} value={file.purpose} onChange={(e) => onFiles(uploadedFiles.map((item) => item.id === file.id ? { ...item, purpose: e.target.value as MaterialPurpose } : item))}>
              <option value="constraint">必须遵守</option>
              <option value="reference">仅供参考</option>
              <option value="asset">可用于产物</option>
            </WorkbenchSelect>
            <WorkbenchButton type="button" aria-label={`移除 ${file.name}`} onClick={() => onFiles(uploadedFiles.filter((item) => item.id !== file.id))}><X size={12} /></WorkbenchButton>
          </Flex>)}
        </Flex>}
      </div>
      {(fileError || error) && <Alert type="error" className="home-intake-error" title={fileError || error} />}
      <nav className="intake-shortcuts" aria-label="首页快捷入口">
        <Button type="text" shape="round" icon={<FolderKanban size={15} />} onClick={() => onNavigate("projects")}>项目库</Button>
        <Button type="text" shape="round" icon={<LayoutTemplate size={15} />} onClick={() => onNavigate("templates")}>模板库</Button>
        <Button type="text" shape="round" icon={<Palette size={15} />} onClick={() => onNavigate("design-systems")}>设计体系</Button>
      </nav>
    </div>
  </section>;
}

type StageRenderer = (preview: ReactNode, decision?: ReactNode) => ReactNode;

function UnderstandingPage({ project, renderStage, confirming, confirmationBlocked, onReturnToDelivery, onContinue, isBusy, error, generationJob, locked, onCancelGeneration, onRetryGeneration, onEditGenerationConfig, onRecoverGeneration }: { project: Project; locked: boolean; renderStage: StageRenderer; confirming: boolean; confirmationBlocked: boolean; onReturnToDelivery?: () => void; onContinue: (profile: DeliveryProfile) => void; isBusy: boolean; error: string; generationJob: PrototypeGenerationJob | null; onCancelGeneration: () => void; onRetryGeneration: () => void; onEditGenerationConfig: () => void; onRecoverGeneration: () => void }) {
  const [profile, updateProfile] = useState<DeliveryProfile>(() => loadUnderstandingDraft(project, locked));
  const question = understandingQuestion(project);
  const setProfile = (next: DeliveryProfile) => {
    updateProfile(next);
    saveUnderstandingDraft(project, next);
  };
  const previousAnalysis = useRef(project.analysis);
  useEffect(() => {
    const previous = previousAnalysis.current;
    previousAnalysis.current = project.analysis;
    if (previous.source.createdAt === project.analysis.source.createdAt) return;
    const base = projectDeliveryProfile({ analysis: previous });
    const next = structuredClone(projectDeliveryProfile(project));
    // Keep unsent choices where the correction did not change that field.
    for (const key of ["outcome", "planningDepth", "capabilities", "outOfScope"] as const) {
      if (JSON.stringify(base[key]) === JSON.stringify(next[key]) && profile[key] !== undefined) {
        Object.assign(next, { [key]: profile[key] });
      }
    }
    if (question && profile.clarification?.question === question) next.clarification = profile.clarification;
    setProfile(next);
  }, [project.analysis]);
  const hasUi = profile.capabilities.includes("ui");
  const outcome: ProjectOutcome = !hasUi && profile.outcome === "prototype" ? "plan" : (profile.outcome || "delivery");
  const needsPrototype = hasUi && outcome !== "plan";
  const continueProject = () => {
    if (outcome !== "plan" && (!profile.capabilities.length || (hasUi && profileExcludesUi(profile.outOfScope)))) return;
    const nextProfile: DeliveryProfile = { ...profile, outOfScope: profile.outOfScope.map((item) => item.trim()).filter(Boolean) };
    const answer = profile.clarification?.answer.trim();
    if (question && profile.clarification?.question === question && answer) nextProfile.clarification = { question, answer };
    else delete nextProfile.clarification;
    // Keep legacy projects byte-for-byte compatible until the user actively
    // chooses a different target. This also avoids an unnecessary profile
    // write just to confirm the historical default (full delivery).
    if (profile.outcome || outcome !== "delivery") nextProfile.outcome = outcome;
    else delete nextProfile.outcome;
    if (outcome === "plan") nextProfile.planningDepth ??= "proposal";
    onContinue(nextProfile);
  };
  const savedAnswer = project.analysis.deliveryProfile?.clarification;
  const questions = [...project.missing, ...project.analysis.questions].filter(item => !savedAnswer || item.trim() !== savedAnswer.question);

  const feedback = <>
    {error && <Alert role="alert" type="error" title={error} />}
    {generationJob && generationJob.status !== "completed" && <GenerationJobStatus job={generationJob} onCancel={onCancelGeneration} onRetry={onRetryGeneration} onEditConfig={onEditGenerationConfig} onRecover={onRecoverGeneration} busy={isBusy} />}
  </>;
  return renderStage(<section className={`understanding-layout new-layout understanding-page${project.materials.length ? "" : " no-context"}`}>
    <div className="understanding-main">
      {locked && <WorkbenchButton type="button" className="back-link" onClick={onReturnToDelivery}>← 返回项目概览</WorkbenchButton>}
      {locked && <Typography.Text type="secondary">项目理解 · 已确认</Typography.Text>}
      {locked && feedback}

      <WorkbenchSurface className="understanding-head-card">
        <Flex className="understanding-head-meta">
          <span className="label">{locked ? "已确认范围" : "项目目标"}</span>
          <span className="understanding-project-type">{project.type}</span>
        </Flex>
        <Typography.Title level={1}>{locked ? "已确认的项目范围与边界" : "当前项目理解"}</Typography.Title>
        <div className="understanding-project-name">{project.name || project.type}</div>
        <p className="understanding-summary-lead">{project.summary}</p>
        <Flex className="understanding-target-strip">
          <span><strong>目标受众：</strong>{project.analysis.users?.join("、") || "目标用户"}</span>
          <span><strong>分析来源：</strong>{project.analysis.source.providerName}{project.analysis.source.model ? ` (${project.analysis.source.model})` : ""}</span>
        </Flex>
      </WorkbenchSurface>

      <WorkbenchSurface className="understanding-section-card understanding-intake-card">
        <Flex className="understanding-section-header">
          <span className="label">项目范围</span>
          <strong>目标产出与范围边界</strong>
        </Flex>
        <div className="understanding-intake-content">
          {project.materials.length > 0 && <div className="understanding-materials-summary">
            <span className="summary-title">已读取输入依据：共 {project.materials.length} 项输入（见已接收资料），涵盖 {Array.from(new Set(project.materials.map((m) => materialSourceLabel(m.sourceKind)))).join("、")}</span>
          </div>}
          <p>目标产出：{projectOutcomeLabels[outcome]}<br />技术形态：{profile.capabilities.map(id => deliveryCapabilityLabels[id]).join("、") || "待定"}</p>
            {profile.outOfScope.some(Boolean) && <p>本次不做：{profile.outOfScope.filter(Boolean).join("、")}</p>}
          <div className="understanding-signals">
            <DecisionCard title="已识别范围" items={project.scope} compact />
            <DecisionCard title="核心路径" items={project.analysis.coreLoop} compact />
          </div>
        </div>
      </WorkbenchSurface>

      <WorkbenchSurface className="understanding-section-card understanding-decision-card">
        <Flex className="understanding-section-header">
          <span className="label">待确认</span>
          <strong>关键决策与未决事项</strong>
        </Flex>
        {savedAnswer && <Flex vertical gap={4}><Typography.Text strong>已确认的回答</Typography.Text>
          <Typography.Text>{savedAnswer.question}</Typography.Text><Typography.Paragraph>{savedAnswer.answer}</Typography.Paragraph></Flex>}
        <DecisionCard title="需要你确认" items={questions} missing compact />
      </WorkbenchSurface>

    </div>
    {project.materials.length > 0 && <aside className="context-panel understanding-context-panel"><ContextHeader title="已接收资料" count={`${project.materials.length} 项`} /><div className="received-list">{project.materials.map((material) => <div className="received-item" key={material.id || `${material.type}-${material.name || material.label}`}><Check size={15} /><span>{materialDisplayName(material)}</span><small>{materialSourceLabel(material.sourceKind)}</small></div>)}</div><div className="context-next"><span className="label">接下来</span><strong>{needsPrototype ? "生成原型与实施上下文" : outcome === "delivery" ? "生成方案与任务" : "生成方案与验证边界"}</strong><p>{outcome === "plan" ? "本次不会自动创建原型或实施任务。" : "生成结果会进入项目工作区，是否启动 Agent 由你决定。"}</p></div></aside>}
  </section>, locked ? undefined : <UnderstandingConfirmation project={project} question={question} profile={profile} outcome={outcome} disabled={isBusy || confirmationBlocked}
    busy={confirming} onChange={setProfile} onConfirm={continueProject} feedback={feedback} />);
}

function PrototypePreparationPage({ renderStage, project, initialStarterId, onBack, onGenerate, isBusy, error, generationJob, onCancelGeneration, onRetryGeneration, onEditGenerationConfig, onRecoverGeneration }: { renderStage: StageRenderer; project: Project; initialStarterId?: string; onBack: () => void; onGenerate: (input?: PrototypeGenerationInput) => void; isBusy: boolean; error: string; generationJob: PrototypeGenerationJob | null; onCancelGeneration: () => void; onRetryGeneration: () => void; onEditGenerationConfig: () => void; onRecoverGeneration: () => void }) {
  const audience = preparationAudienceLabel(project.analysis.users);
  const [selectionDetails, setSelectionDetails] = useState<PrototypeGenerationSelectionSummary>({ visualMode: "自动视觉方向", starter: "按需求设计，不套样板", designSystem: "按项目需要设计", assetPacks: [], assetFileCount: 0 });
  return renderStage(<section className="prototype-preparation-page">

    <header className="prototype-preparation-heading"><span className="label">生成前确认</span><Typography.Title level={1}>先确认这次原型怎么生成</Typography.Title><p>核对目标后即可生成原型。你也可以指定模板或素材。</p></header>

    <div className="prototype-preparation-grid">
      <main className="prototype-preparation-main">
        <WorkbenchSurface className="preparation-brief-card"><header><strong>项目目标与主要范围</strong><span>{project.type}</span></header><h2>{project.name || project.type}</h2><p>{project.summary}</p><div className="preparation-scope"><div><strong>主要范围</strong><span>{(project.scope || []).slice(0, 6).join(" · ") || "根据已提供内容整理"}</span></div><div><strong>核心路径</strong><span>{(project.analysis.coreLoop || []).slice(0, 5).join(" → ") || "由生成任务补全"}</span></div></div></WorkbenchSurface>

        <WorkbenchDisclosure className="workflow-disclosure" summary={<>查看参考资料与资源说明</>}>
        <section className="preparation-resource-guide" aria-label="生成资源作用说明">
          <header><strong>资源在本次生成中的作用</strong><span>不选样板时，按项目需求设计页面</span></header>
          <div className="preparation-resource-matrix">
            <div><strong>官方模板</strong><span>页面结构和交互基座</span></div>
            <div><strong>公司模板</strong><span>公司已有源码、组件和工程约束</span></div>
            <div><strong>设计体系</strong><span>颜色、字体、间距、组件视觉规则</span></div>
            <div><strong>素材包</strong><span>生成结果可以直接使用的图片、图标、音频</span></div>
            <div><strong>参考资料</strong><span>只用于理解方向，不直接写入项目</span></div>
            <div><strong>交付模板</strong><span>PRD、技术方案和任务包的输出结构</span></div>
          </div>
        </section>
        <WorkbenchSurface className="preparation-materials-card"><header><div><strong>参考资料（只用于理解方向，不直接写入项目）</strong><span>这些资料会随项目上下文传入生成</span></div><b>{project.materials.length} 项</b></header>{project.materials.length ? <div className="preparation-material-list">{project.materials.map((material) => <div className="preparation-material-row" key={material.id || `${material.type}-${material.name || material.label}`}><span className="preparation-material-icon">{material.mimeType?.startsWith("image/") ? <Image size={15} /> : <FileText size={15} />}</span><div><strong>{materialDisplayName(material)}</strong><small>{materialSourceLabel(material.sourceKind)} · {materialPurposeLabel(material.purpose)}</small></div><span className="preparation-purpose">{materialPurposeLabel(material.purpose)}</span></div>)}</div> : <div className="preparation-no-materials">本次没有额外文件，生成将基于需求描述与系统整理的项目理解。</div>}</WorkbenchSurface>
        </WorkbenchDisclosure>

      </main>
      <aside className="prototype-preparation-aside" aria-label="本次生成配方"><WorkbenchDisclosure className="workflow-disclosure" summary={<>查看生成设置</>}><section><header><strong>本次生成将使用：</strong><small>本次生成配方 · 这些选择会随本次任务冻结</small></header><div className="preparation-aside-summary"><div><span>项目类型</span><strong>{project.type}</strong></div><div><span>目标用户</span><strong>{audience}</strong></div><div><span>参考资料</span><strong>{project.materials.length} 项</strong></div><div><span>候选数量</span><strong>默认一版，可选两版</strong></div></div><div className="preparation-recipe" aria-label="本次生成资源作用"><div><span>页面基座</span><strong>{selectionDetails.starter}</strong><small>页面结构和交互基座</small></div><div><span>视觉规则（设计体系）</span><strong>{selectionDetails.designSystem}</strong><small>颜色、字体、间距、组件视觉规则</small></div><div><span>最终素材</span><strong>{selectionDetails.assetPacks.length ? `${selectionDetails.assetPacks.length} 个素材包（${selectionDetails.assetPacks.join("、")} · ${selectionDetails.assetFileCount} 个文件）` : "未指定"}</strong><small>生成结果可以直接使用的图片、图标、音频</small></div><div><span>参考资料</span><strong>{project.materials.length} 项</strong><small>只用于理解方向，不直接写入项目</small></div><div><span>视觉构图</span><strong>{selectionDetails.visualMode}</strong><small>决定首屏节奏、信息层级和组件密度</small></div></div><Flex className="preparation-recipe-hint"><Check size={13} /><span>参考资料用于理解方向；页面基座、设计体系和直接使用素材才会改变生成结果。</span></Flex><p>需要修改时，回到左侧对应区块选择；右侧只展示本次任务最终会采用的内容。</p><div className="preparation-flow-note"><strong>生成后</strong><span>预览原型 → 检查页面与交互 → 确认后进入项目实现</span></div></section></WorkbenchDisclosure></aside>
    </div>
  </section>, <section aria-label="对话中的原型准备">
    <WorkflowGuidance current="preparation" hasUi={true} outcome={projectOutcome(project)} currentNote="把已确认的需求转成可运行的原型；不选样板时，按核心使用路径设计。" decisionNote="可直接生成，也可以选用样板、设计体系或素材包" nextTitle="生成与确认" nextNote={projectOutcome(project) === "delivery" ? "生成后先检查页面、交互和响应式状态，再决定是否进入实现。" : "生成后检查页面与交互；本次不会自动创建实施任务。"} />
    <Flex className="prototype-preparation-topbar"><WorkbenchButton type="button" className="back-link" onClick={onBack}>← 返回项目理解</WorkbenchButton></Flex>
        <PrototypeGenerationPicker projectType={project.type} projectId={project.id} initialStarterId={initialStarterId} initialInput={generationJob?.input} presentation="preparation" isBusy={isBusy} onGenerate={onGenerate} onSelectionDetailsChange={setSelectionDetails} />
        {error && <Alert className="error-message preparation-error" type="error" title={<>{error}</>} />}
        {generationJob && generationJob.status !== "completed" && <GenerationJobStatus job={generationJob} onCancel={onCancelGeneration} onRetry={onRetryGeneration} onEditConfig={onEditGenerationConfig} onRecover={onRecoverGeneration} busy={isBusy} />}
  </section>);
}

function preparationAudienceLabel(users?: string[]) {
  if (!users?.length) return "按需求识别";
  const labels = users.map((user) => {
    try {
      const parsed = JSON.parse(user) as { role?: unknown; name?: unknown };
      if (typeof parsed.role === "string") return parsed.role;
      if (typeof parsed.name === "string") return parsed.name;
    } catch { /* plain-language user label */ }
    return user;
  }).filter(Boolean);
  const concise = labels.slice(0, 2).join("、");
  return concise.length > 32 ? "系统识别的目标用户" : concise || "按需求识别";
}

function DecisionCard({ title, items, missing = false, compact = false }: { title: string; items: string[]; missing?: boolean; compact?: boolean }) {
  const cleaned = items.map(userFacingScope);
  const displayItems = compact && cleaned.length > 6 ? [...cleaned.slice(0, 6), `另外 ${cleaned.length - 6} 项`] : cleaned;
  return <article className={`decision-card${missing ? " missing" : ""}${compact ? " compact" : ""}`}><Flex className="decision-title"><span>{title}</span><span className="decision-count">{cleaned.length}</span></Flex><ul>{displayItems.map((item) => <li key={item}><span className="bullet">{missing ? "?" : "✓"}</span>{item}</li>)}</ul></article>;
}


type FirstProposalProgress = { content: ReactNode; changeKey?: string };

function DeliveryPage({ onWorkspaceRevisionChange, firstProposalProgress, onContinueProposal, onExpandProposal, onSyncCascade, messageComposer, project, deliverables, deliverableFocus, onDeliverableFocusChange, liveAgentState, generationActive, tab, setTab, revisions, isBusy, error, onProjectChange, onAgentStateChanged, onSaveDeliverable, onApproveDeliverable, onRebuildTaskPackage, onDeliverableUpdated, onCreateTasks, onStartImplementation, onBack, onOpenPreparation, onOpenAgent, onOpenReview }: { onWorkspaceRevisionChange: (revision: ProjectRevision) => void; firstProposalProgress?: FirstProposalProgress; onContinueProposal: ProposalNextStep; onExpandProposal: () => void; onSyncCascade: (revision: ProjectRevision) => void; messageComposer: ProjectMessageComposerProps; project: Project; deliverables: Deliverable[]; deliverableFocus: { id: Deliverable["id"]; version: number } | null; onDeliverableFocusChange: (focus: { id: Deliverable["id"]; version: number } | null) => void; liveAgentState: AgentState | null; generationActive: boolean; tab: DeliveryTab; setTab: (tab: DeliveryTab) => void; revisions: ProjectRevision[]; isBusy: boolean; error: string; onProjectChange: (project: Project) => void; onAgentStateChanged: (state: AgentState) => void; onSaveDeliverable: (id: Deliverable["id"], input: { title: string; lines: string[] }) => void; onApproveDeliverable: (id: Deliverable["id"], version?: number) => void; onRebuildTaskPackage: () => void; onDeliverableUpdated: (deliverable: Deliverable) => void; onCreateTasks: (implementationTarget: ImplementationTarget) => void; onStartImplementation: (implementationTarget: ImplementationTarget, implementationMode: ProjectImplementationMode) => void; onBack: () => void; onOpenPreparation: () => void; onOpenAgent: (focus?: AgentConversationFocus) => void; onOpenReview: () => void }) {
  const setDeliverableFocus = onDeliverableFocusChange;
  const [focusApproval, setFocusApproval] = useState(false);
  const [activityVersion, setActivityVersion] = useState(0);
  const [loadedReview, setLoadedReview] = useState<ProjectReview | null>(null);
  const [projectTruth, setProjectTruth] = useState<ProjectTruth | undefined>(project.truth);
  const [projectTraceability, setProjectTraceability] = useState<ProjectTraceability | undefined>();
  const [projectEvaluation, setProjectEvaluation] = useState<ProjectEvaluation | undefined>();
  const [acceptanceAudit, setAcceptanceAudit] = useState<import("../../../src/domain/project/types").ProjectAcceptanceAudit | undefined>();
  const [mobilePane, setMobilePane] = useSessionViewState<"conversation" | "artifact">(`project-mobile-pane:${project.id}`, "conversation");
  const projectReview = loadedReview?.projectId === project.id ? loadedReview : null;
  const displayDeliverables = applyLiveAgentExecution(deliverables, liveAgentState, projectEvaluation);
  const deliverableStateKey = deliverables.map(item => `${item.id}:${item.version || 1}:${item.status || "draft"}`).join("|");
  useEffect(() => {
    let active = true;
    void getProjectReview(project.id)
      .then(review => { if (active) setLoadedReview(review); })
      .catch(() => { if (active) setLoadedReview(null); });
    return () => { active = false; };
  }, [project.id, activityVersion, deliverableStateKey]);
  const linkedTaskIds = displayDeliverables.find(item => item.id === "task")?.linkedTaskIds || [];
  const frozenTasks = (liveAgentState?.tasks || []).filter(task => linkedTaskIds.includes(task.id) && task.prototypeArtifact && task.sourcePrototypeVersion);
  const hasPrototype = projectNeedsPrototype(project);
  const needsImplementation = projectNeedsImplementation(project);
  const agentStateKey = liveAgentState?.tasks.map((task) => `${task.id}:${task.status}:${task.progress}:${task.finishedAt || ""}`).join("|") || "idle";
  useEffect(() => {
    let active = true;
    void Promise.all([getProjectTruth(project.id), getProjectTraceability(project.id), getProjectEvaluation(project.id), getProjectAcceptanceAudit(project.id)]).then(([truth, traceability, evaluation, audit]) => {
      if (!active) return;
      if (isProjectTruth(truth)) setProjectTruth(truth);
      if (isProjectTraceability(traceability)) setProjectTraceability(traceability);
      if (isProjectEvaluation(evaluation)) setProjectEvaluation(evaluation);
      if (isProjectAcceptanceAudit(audit)) setAcceptanceAudit(audit);
    }).catch(() => { if (active) { setProjectTruth(project.truth); setProjectTraceability(undefined); } });
    return () => { active = false; };
  }, [project.id, project.truth, agentStateKey, deliverables.map((item) => `${item.id}:${item.version || 1}:${item.status || "draft"}`).join("|")]);
  const executionPaused = project.role === "acceptance-fixture";
  const contextAgentState = liveAgentState?.projectId === project.id ? liveAgentState : null;
  const currentExecution = projectExecutionEntry(contextAgentState, linkedTaskIds, needsImplementation);
  const executionAction = currentExecution && (executionPaused
    ? <WorkbenchButton type="button" className="text-button workspace-context-action" onClick={() => onOpenAgent({ tab: "tasks" })}>查看历史任务</WorkbenchButton>
    : <WorkbenchButton type="button" className="text-button workspace-context-action" onClick={() => onOpenAgent(currentExecution.focus)}>{currentExecution.label}</WorkbenchButton>);
  const reviewAction = displayDeliverables.length > 0 && <WorkbenchButton type="button" className="text-button workspace-context-action" onClick={onOpenReview}>
    {executionPaused || projectReview?.status === "approved" ? "查看评审记录" : needsImplementation ? "去评审" : "查看项目评审"}
  </WorkbenchButton>;
  const proposalOnly = !project.nativeWorkspace && !project.agentWorkspace && projectWantsProposal(project);
  const retainedProposal = displayDeliverables.find(item => item.id === "prd")?.markdownFile?.kind === "proposal";
  const lightweight = project.nativeWorkspace || project.agentWorkspace || isPrototypeFirst(project) || Boolean(project.analysis.deliveryProfile?.handoffProposalVersion);
  const hasDocumentTab = (id: Deliverable["id"]) => !lightweight || displayDeliverables.some(item => item.id === id);
  const tabs: Array<[DeliveryTab, string]> = project.nativeWorkspace ? [["overview", "工作区成果"], ...displayDeliverables.map(item => [item.id, item.title] as [DeliveryTab, string])] : proposalOnly ? [["prd", "项目方案"], ["overview", "项目概览"]] : [["overview", "交付总览"], ...(hasPrototype ? [["prototype", "原型"] as [DeliveryTab, string]] : []), ...(hasDocumentTab("prd") ? [["prd", retainedProposal ? "项目方案" : "需求说明"] as [DeliveryTab, string]] : []), ...(hasDocumentTab("technical") ? [["technical", "技术方案"] as [DeliveryTab, string]] : []), ...(hasDocumentTab("plan") ? [["plan", "开发计划"] as [DeliveryTab, string]] : []), ...(needsImplementation ? [["task", "开发任务"] as [DeliveryTab, string]] : [])];
  const missingTab = (proposalOnly || lightweight) && tab !== "changes" && !tabs.some(([id]) => id === tab);
  useEffect(() => { if (missingTab) setTab(project.nativeWorkspace || project.agentWorkspace ? "overview" : isPrototypeFirst(project) ? "prototype" : "prd"); }, [missingTab, project, setTab]);
  const artifact = (id: Deliverable["id"]) => displayDeliverables.find((item) => item.id === id);
  const proposal = proposalOnly ? artifact("prd") : undefined;
  const historicalProposalVersion = proposal && tab === "prd" && deliverableFocus?.id === "prd"
    && deliverableFocus.version !== (proposal.version || 1) ? deliverableFocus.version : undefined;
  const [proposalHistoryOpen, setProposalHistoryOpen] = useState(false);
  const profile = projectDeliveryProfile(project);
  const proposalActions = proposal && <ProposalStageActions key={`${project.id}:${proposal.version || 1}`}
    artifact={proposal} viewingHistory={Boolean(historicalProposalVersion || proposalHistoryOpen)}
    onApprove={version => onApproveDeliverable("prd", version)}
    expand={{ run: onExpandProposal, disabled: isBusy || generationActive || messageComposer.pending || Boolean(messageComposer.routing),
      ...(isDirectIntake(project) ? { next: onContinueProposal, capabilities: profile.capabilities, excludesUi: profileExcludesUi(profile.outOfScope) } : {}) }} />;
  const splitLayoutRef = useRef<HTMLDivElement>(null);
  const split = useWorkspaceSplit(splitLayoutRef);
  const openTab = (target: DeliveryTab) => { setFocusApproval(false); setDeliverableFocus(null); setMobilePane("artifact"); setTab(target); };
  const openApproval = () => { setDeliverableFocus(null); setFocusApproval(true); setMobilePane("artifact"); setTab(hasPrototype ? "prototype" : proposalOnly ? "prd" : "technical"); };
  const focusComposerWithPrompt = (prefill?: string) => {
    setMobilePane("conversation");
    if (prefill) {
      messageComposer.onChange(prefill);
    }
    window.requestAnimationFrame(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>(".project-workspace-layout textarea[aria-label='继续修改项目']");
      textarea?.focus();
    });
  };
  const openMissingSupplement = (missingItem: string) => {
    openTab("changes");
    focusComposerWithPrompt(`请补充确认「${userFacingScope(missingItem)}」：`);
  };
  const openConversationEvent = (event: ProjectConversationEvent) => {
    setMobilePane("artifact");
    if (event.target === "agent") {
      onOpenAgent({ taskId: event.taskId, filePath: event.filePath, tab: event.executionTab });
      return;
    }
    if (event.target === "review") { onOpenReview(); return; }
    if (!event.target) return;
    if (["prd", "prototype", "technical", "plan", "task"].includes(event.target) && event.deliverableVersion) setDeliverableFocus({ id: event.target as Deliverable["id"], version: event.deliverableVersion });
    else setDeliverableFocus(null);
    setTab(event.target);
  };
  return <section className="delivery-page project-workspace-page">
    <h1 className="sr-only">完整项目工作区</h1>
    <span className="sr-only">{displayDeliverables.length ? `${displayDeliverables.length} 项实施上下文已生成` : "尚未生成实施上下文"}</span>
    {error && <Alert className="error-message delivery-error" type="error" title={<>{error}</>} />}
    <Tabs className="workspace-mobile-pane-switcher" activeKey={mobilePane}
      items={[
        { key: "conversation", label: <><Sparkles size={14} /> 项目沟通</> },
        { key: "artifact", label: <><LayoutTemplate size={14} />{hasPrototype ? "成果预览" : "项目方案"}</> }
      ]}
      onChange={key => setMobilePane(key === "conversation" ? "conversation" : "artifact")} />
    <Flex ref={splitLayoutRef} className={`project-workspace-layout show-${mobilePane}`} data-resizing={split.resizing ? "true" : undefined} style={split.layoutStyle} align="stretch">
      <ProjectConversationTimeline proposalActions={proposalActions} firstProposalProgress={firstProposalProgress} messageComposer={messageComposer} key={project.id} acceptanceAudit={acceptanceAudit} onStartImplementation={onStartImplementation} project={project} deliverables={displayDeliverables} revisions={revisions} activityVersion={activityVersion} projectReview={projectReview} liveAgentState={liveAgentState} onProjectChange={onProjectChange} onAgentStateChanged={onAgentStateChanged} isBusy={isBusy} onOpenTarget={openConversationEvent} onSyncCascade={onSyncCascade} onApproveDeliverable={onApproveDeliverable} onCreateTasks={onCreateTasks} onOpenAgent={onOpenAgent} />
      <WorkspaceSplitResizer leftPercent={split.leftPercent} resizing={split.resizing} onPointerDown={split.startResize} onDoubleClick={split.resetWidth} onKeyDown={split.onKeyDown} />
      <section className="workspace-artifact-panel" aria-label="真实制品区"><ProjectWorkspaceNavigation projectId={project.id} hasUi={hasPrototype} deliverables={displayDeliverables} tab={tab} tabs={tabs} onTab={openTab} /><article className="artifact-card">
        {tab === "overview" && (project.nativeWorkspace || revisions.some(item => item.workspaceTurn?.files.length || item.workspaceTurn?.commands?.completed || item.workspaceTurn?.commands?.failed)) && <NativeWorkspaceArtifacts onOpenTasks={taskId => onOpenAgent({ taskId, tab: "tasks" })} key={project.id} project={project} revisions={revisions} busy={messageComposer.pending} onProjectChange={onProjectChange} onRevisionChange={onWorkspaceRevisionChange} /> }
        {tab === "overview" && !project.nativeWorkspace && project.agentWorkspace && !displayDeliverables.length && <WorkbenchEmpty title="项目沟通" description="本轮回复显示在对话中，生成的成果可在这里查看。" />}
        {tab === "overview" && !project.nativeWorkspace && (!project.agentWorkspace || displayDeliverables.length > 0) && !hasPrototype && <HeadlessOverview project={project} deliverables={displayDeliverables} onTab={openTab} onOpenFacts={onBack} reviewAction={reviewAction} executionAction={executionAction} />}
        {tab === "overview" && !project.nativeWorkspace && hasPrototype && <OverviewArtifact issue={currentExecution?.issue} project={project} truth={projectTruth} traceability={projectTraceability} evaluation={projectEvaluation} acceptanceAudit={acceptanceAudit} deliverables={displayDeliverables} frozenTasks={frozenTasks} onTab={openTab} onOpenAgent={onOpenAgent} onOpenFacts={onBack} onOpenPreparation={onOpenPreparation} onSupplementMissing={openMissingSupplement} reviewAction={reviewAction} executionAction={executionAction} onOpenApproval={openApproval} onRebuildTaskPackage={onRebuildTaskPackage} />}
        {tab === "prototype" && hasPrototype && <PrototypeArtifact project={project} artifact={artifact("prototype")} frozenTasks={frozenTasks} focusApproval={focusApproval} onGenerateTasks={profile.handoffProposalVersion && profile.outcome === "prototype" ? (version, capabilities) => onContinueProposal("delivery", capabilities, version) : undefined} handoffBusy={isBusy || generationActive} onOpenImplementation={isPrototypeFirst(project) ? undefined : () => openTab("task")} onOpenFrozen={(taskId) => onOpenAgent({ taskId, tab: "compare" })} focusedVersion={deliverableFocus?.id === "prototype" ? deliverableFocus.version : undefined} onSelectVersion={version => setDeliverableFocus(version !== undefined ? { id: "prototype", version } : null)} onActivityChanged={() => setActivityVersion((value) => value + 1)} onUpdated={onDeliverableUpdated} onOpenPreparation={onOpenPreparation} generationActive={generationActive} />}
        {tab === "prd" && (artifact("prd") ? <TextArtifact projectId={project.id} title={proposalOnly || retainedProposal ? "项目方案" : "需求说明"} proposal={proposalOnly || retainedProposal} artifact={artifact("prd")!} focusedVersion={!proposalOnly && deliverableFocus?.id === "prd" ? deliverableFocus.version : undefined} onActivityChanged={() => setActivityVersion((value) => value + 1)} onSave={(input) => onSaveDeliverable("prd", input)} onApprove={() => onApproveDeliverable("prd")} onUpdated={onDeliverableUpdated} /> : firstProposalProgress ? <PendingProposalReader /> : <EmptyArtifact title="需求说明" />)}
        {tab === "technical" && (artifact("technical") ? <TextArtifact projectId={project.id} title="技术方案" artifact={artifact("technical")!} focusedVersion={deliverableFocus?.id === "technical" ? deliverableFocus.version : undefined} onActivityChanged={() => setActivityVersion((value) => value + 1)} onSave={(input) => onSaveDeliverable("technical", input)} onApprove={() => onApproveDeliverable("technical")} onUpdated={onDeliverableUpdated} /> : <EmptyArtifact title="技术方案" />)}
        {tab === "plan" && (artifact("plan") ? <TextArtifact projectId={project.id} title="开发计划" artifact={artifact("plan")!} focusedVersion={deliverableFocus?.id === "plan" ? deliverableFocus.version : undefined} onActivityChanged={() => setActivityVersion((value) => value + 1)} onSave={(input) => onSaveDeliverable("plan", input)} onApprove={() => onApproveDeliverable("plan")} onUpdated={onDeliverableUpdated} /> : <EmptyArtifact title="开发计划" />)}
        {tab === "task" && (artifact("task") ? <TaskPackageArtifact projectId={project.id} artifact={artifact("task")!} prototype={artifact("prototype")} requiresPrototype={Boolean(projectDeliveryProfile(project).handoffProposalVersion) && projectNeedsPrototype(project)} hasUi={projectHasUi(project)} isBusy={isBusy} executionPaused={executionPaused} onRebuild={onRebuildTaskPackage} focusedVersion={deliverableFocus?.id === "task" ? deliverableFocus.version : undefined} onActivityChanged={() => setActivityVersion((value) => value + 1)} onSave={(input) => onSaveDeliverable("task", input)} onApprove={() => onApproveDeliverable("task")} onUpdated={onDeliverableUpdated} onCreateTasks={onCreateTasks} /> : <EmptyArtifact title="Agent 任务包" />)}
        {tab === "changes" && <ChangePanel revisions={revisions.filter(item => !item.kind)} deliverables={deliverables} project={project} onFocusComposer={() => focusComposerWithPrompt()} />}
        {proposal && (tab === "changes" || historicalProposalVersion !== undefined) && <DeliverableReviewPanel
          projectId={project.id} artifact={proposal} proposal showProposalRecords={tab === "changes"}
          focusedVersion={historicalProposalVersion} onHistoryViewChange={setProposalHistoryOpen} onCloseHistory={() => setDeliverableFocus(null)}
          onActivityChanged={() => setActivityVersion(value => value + 1)} onUpdated={onDeliverableUpdated} />}
      </article></section>
    </Flex>
  </section>;
}

function ProjectWorkspaceNavigation({ projectId, hasUi, deliverables, tab, tabs, onTab }: { projectId: string; hasUi: boolean; deliverables: Deliverable[]; tab: DeliveryTab; tabs: Array<[DeliveryTab, string]>; onTab: (tab: DeliveryTab) => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [tab]);
  const documents = tabs.filter(([id]) => ["prd", "technical", "plan", "task"].includes(id));
  const hasDocumentTab = documents.some(([id]) => tab === id);
  const openTab = (target: DeliveryTab) => {
    setMenuOpen(false);
    onTab(target);
  };
  const menuItems: MenuProps["items"] = documents.map(([id, label]) => {
    const deliverable = deliverables.find(item => item.id === id);
    return {
      key: id,
      label: <span className="workspace-document-item">
        <span>{id === "task" ? <Bot size={14} /> : <FileText size={14} />}{label}</span>
        <small>{deliverable ? deliverableStatusLabel(deliverable.status) : "未生成"}</small>
      </span>
    };
  });
  return <Flex component="nav" className="project-workspace-nav" aria-label="项目工作区导航" align="center" wrap>
    <Button color={tab === "overview" ? "primary" : "default"} variant={tab === "overview" ? "filled" : "text"} aria-label="项目概览" aria-current={tab === "overview" ? "page" : undefined} onClick={() => openTab("overview")} icon={<Sparkles size={14} />}>概览</Button>
    {hasUi && <Button color={tab === "prototype" ? "primary" : "default"} variant={tab === "prototype" ? "filled" : "text"} aria-current={tab === "prototype" ? "page" : undefined} onClick={() => openTab("prototype")} icon={<LayoutTemplate size={15} />}>原型</Button>}
    <div className={`workspace-deliverables-menu${hasDocumentTab ? " active" : ""}`}>
      <Dropdown trigger={["click"]} placement="bottomRight" open={menuOpen} onOpenChange={setMenuOpen}
        getPopupContainer={trigger => trigger.closest("nav") || document.body}
        menu={{
          items: menuItems, selectedKeys: hasDocumentTab ? [tab] : [],
          onClick: ({ key }) => openTab(key as DeliveryTab)
        }}>
        <WorkbenchButton type="button" className="workspace-documents-trigger" aria-label="项目文档" aria-haspopup="menu" aria-expanded={menuOpen}>
          <FileText size={15} /><span>{hasUi ? "项目文档" : "方案"}</span><ChevronRight size={13} />
        </WorkbenchButton>
      </Dropdown>
    </div>
    <Button color={tab === "changes" ? "primary" : "default"} variant={tab === "changes" ? "filled" : "text"} aria-current={tab === "changes" ? "page" : undefined} title="版本记录与变更" onClick={() => openTab("changes")} icon={<GitBranch size={14} />}>版本记录</Button>
    <ProjectHandoffExport key={projectId} projectId={projectId} />
  </Flex>;
}

function ProjectConversationTimeline({ proposalActions, firstProposalProgress, messageComposer, acceptanceAudit, onStartImplementation, project, deliverables, revisions, activityVersion, projectReview, liveAgentState, onProjectChange, onAgentStateChanged, isBusy, onOpenTarget, onSyncCascade, onApproveDeliverable, onCreateTasks, onOpenAgent }: { proposalActions?: ReactNode; firstProposalProgress?: FirstProposalProgress; messageComposer: ProjectMessageComposerProps; acceptanceAudit?: import("../../../src/domain/project/types").ProjectAcceptanceAudit; onStartImplementation: (target: ImplementationTarget, mode: ProjectImplementationMode) => void; project: Project; deliverables: Deliverable[]; revisions: ProjectRevision[]; activityVersion: number; projectReview: ProjectReview | null; liveAgentState: AgentState | null; onProjectChange: (project: Project) => void; onAgentStateChanged: (state: AgentState) => void; isBusy: boolean; onOpenTarget: (event: ProjectConversationEvent) => void; onSyncCascade?: (revision: ProjectRevision) => void; onApproveDeliverable: (id: Deliverable["id"]) => void; onCreateTasks: (target: ImplementationTarget) => void; onOpenAgent: (focus?: AgentConversationFocus) => void }) {
  const [agentState, setAgentState] = useState<AgentState | null>(liveAgentState);
  const [comments, setComments] = useState<DeliverableComment[]>([]);
  const [mcpEvidence, setMcpEvidence] = useState<McpCallEvidence[]>([]);
  const [prototypeVersions, setPrototypeVersions] = useState<Record<number, Deliverable>>({});
  useEffect(() => { if (liveAgentState) setAgentState(liveAgentState); }, [liveAgentState]);
  useEffect(() => {
    let active = true;
    let fallbackTimer: number | undefined;
    const accept = (next: AgentState) => { if (active) { setAgentState(next); onAgentStateChanged(next); } };
    const poll = () => { void getAgentStatus(project.id).then(accept).catch(() => undefined); };
    const enablePollingFallback = () => {
      if (fallbackTimer !== undefined) return;
      fallbackTimer = window.setInterval(poll, 2000);
    };
    poll();
    if (typeof EventSource === "undefined") enablePollingFallback();
    else {
      const source = new EventSource(`/api/projects/${encodeURIComponent(project.id)}/agent/events`);
      source.onmessage = (event) => { try { accept(JSON.parse(event.data) as AgentState); } catch { source.close(); enablePollingFallback(); } };
      source.onerror = () => { source.close(); enablePollingFallback(); };
      return () => { active = false; source.close(); if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer); };
    }
    return () => { active = false; if (fallbackTimer !== undefined) window.clearInterval(fallbackTimer); };
  }, [project.id, onAgentStateChanged]);
  useEffect(() => {
    let active = true;
    void Promise.all(deliverables.map((deliverable) => getDeliverableComments(project.id, deliverable.id)))
      .then((commentResults) => { if (active) setComments(commentResults.flatMap((result) => result.comments)); })
      .catch(() => { if (active) setComments([]); });
    void getMcpEvidence(project.id)
      .then((result) => { if (active) setMcpEvidence(result.evidence || []); })
      .catch(() => { if (active) setMcpEvidence([]); });
    return () => { active = false; };
  }, [project.id, activityVersion, deliverables.map((deliverable) => `${deliverable.id}:${deliverable.version || 1}:${deliverable.status || "draft"}`).join("|")]);
  const currentPrototype = deliverables.find((item) => item.id === "prototype");
  const currentPrototypeVersion = currentPrototype?.version || 1;
  useEffect(() => {
    if (!currentPrototype) { setPrototypeVersions({}); return; }
    let active = true;
    setPrototypeVersions({ [currentPrototypeVersion]: currentPrototype });
    void getDeliverableVersions(project.id, "prototype")
      .then((result) => {
        if (!active) return;
        const next: Record<number, Deliverable> = {};
        (result.versions || []).forEach((item) => { next[item.version || 1] = item; });
        next[currentPrototypeVersion] = currentPrototype;
        setPrototypeVersions(next);
      })
      .catch(() => {
        if (active) setPrototypeVersions({ [currentPrototypeVersion]: currentPrototype });
      });
    return () => { active = false; };
  }, [project.id, currentPrototype, currentPrototypeVersion]);

  const prototypeScreenshotForVersion = (version?: number) => {
    if (!version) return undefined;
    const matched = prototypeVersions[version] ?? (currentPrototype && currentPrototypeVersion === version ? currentPrototype : undefined);
    const screenshots = matched?.artifact?.visualReview?.screenshots;
    if (!screenshots?.length) return undefined;
    return screenshots.find((shot) => shot.viewport === "desktop") || screenshots[0];
  };

  const events = projectConversationEvents(project, deliverables, revisions, agentState, projectReview, comments, mcpEvidence);
  const conversationScroll = useConversationScroll(`${project.id}:${events.map(item => item.id).join("|")}:${messageComposer.recoveryItems?.length}:${messageComposer.pending}:${messageComposer.streamReply?.length}:${messageComposer.run?.agentStarted ? "1" : "0"}:${messageComposer.run?.steps?.length || 0}:${JSON.stringify(messageComposer.run?.tools)}:${firstProposalProgress?.changeKey || ""}`, `${project.id}:timeline`);
  return <section className="project-conversation-panel" aria-label="项目对话时间线">
    <header className="conversation-pane-header">
      <strong>项目沟通</strong>
      <div className="conversation-header-actions"><span>讨论与修改记录</span><ProjectMemoryPanel key={project.id} projectId={project.id} /></div>
    </header>
    <div className="conversation-timeline-stage">
      <div className="conversation-event-list" {...conversationScroll.containerProps}>
        {messageComposer.recoveryControls}
        {!(isDirectIntake(project) && !deliverables.length) && !(projectWantsProposal(project) && project.role !== "acceptance-fixture" && deliverables.some(item => item.id === "prd")) && <ProjectDecisionCard acceptanceAudit={acceptanceAudit} onStartImplementation={onStartImplementation} project={project} deliverables={deliverables} isBusy={isBusy} onOpen={(target) => onOpenTarget({ id: `decision-${target}`, actor: "system", title: "", body: "", meta: "", target })} onApprove={onApproveDeliverable} onCreateTasks={onCreateTasks} onOpenAgent={onOpenAgent} />}
        {mergeRecoveryTurns(events.filter(event => !event.id.startsWith("deliverable-")), messageComposer.recoveryItems, event => event.occurredAt).map(entry => {
          if (entry.type === "recovery") return <RecoveredConversationReply key={entry.item.runId} item={entry.item} disabled={messageComposer.pending || messageComposer.status === "disconnected"} onRetry={messageComposer.onRetryRun} />;
          const event = entry.item;
          const versionScreenshot = event.target === "prototype" ? prototypeScreenshotForVersion(event.deliverableVersion) : undefined;
          const prototypeCard = event.id === "analysis" ? events.find(item => item.id.startsWith("deliverable-prototype-")) : undefined;
          const prototypeCardShot = prototypeCard?.deliverableVersion ? prototypeScreenshotForVersion(prototypeCard.deliverableVersion) : undefined;
          const proposalReady = event.id === "analysis" && projectWantsProposal(project) && deliverables.some(item => item.id === "prd");
          const otherDeliverables = !proposalReady && event.id === "analysis" ? events.filter(item => item.id.startsWith("deliverable-") && !(item.id.startsWith("deliverable-prototype-") && prototypeCardShot)) : [];
          return <article className={`conversation-event event-${event.actor}`} key={event.id}><span className="conversation-avatar">{event.actor === "user" ? "你" : event.actor === "agent" ? <Bot size={14} /> : <GitBranch size={14} />}</span><div><Flex className="conversation-event-title"><strong>{event.title}</strong><small>{event.meta}</small></Flex>{event.run && <ConversationRunCard run={event.run} />}{event.actor === "agent" ? <MarkdownContent text={event.body} /> : <p>{event.body}</p>}{versionScreenshot && event.deliverableVersion ? <button type="button" className="conversation-prototype-preview-card" aria-label={event.buttonLabel || `打开原型 v${event.deliverableVersion}`} onClick={() => onOpenTarget(event)}><img src={versionScreenshot.dataUrl} alt={`原型 v${event.deliverableVersion} 预览`} /><span className="conversation-prototype-preview-footer"><span>{event.buttonLabel || `打开原型 v${event.deliverableVersion}`}</span><ArrowRight size={13} /></span></button> : event.target && (event.buttonLabel || event.actionLabel) && <WorkbenchButton type="button" aria-label={event.buttonLabel || `查看${event.actionLabel}`} onClick={() => onOpenTarget(event)}>{event.buttonLabel || `查看${event.actionLabel}`}<ArrowRight size={12} /></WorkbenchButton>}{event.cascadeAdvisory && <aside className="conversation-cascade-advisory" aria-label="同步更新建议"><strong>{event.cascadeAdvisory.summary}</strong><p>{event.cascadeAdvisory.reason}</p><Flex className="conversation-cascade-advisory-footer" align="center" justify="space-between" gap={8} wrap><span className="conversation-cascade-advisory-targets">涉及：{event.cascadeAdvisory.affectedDeliverables.map((id) => revisionTargetDisplay({ deliverableId: id }, deliverables, project)).join("、")}</span>{event.cascadeAdvisory.syncedRevisionId ? <Tag color="success">已同步更新</Tag> : <WorkbenchButton type="button" className="ghost-button" disabled={isBusy || messageComposer.pending} onClick={() => event.sourceRevision && onSyncCascade?.(event.sourceRevision)}>同步更新</WorkbenchButton>}</Flex></aside>}{prototypeCard && prototypeCardShot && prototypeCard.deliverableVersion && <button type="button" className="conversation-prototype-preview-card" aria-label={`打开原型 v${prototypeCard.deliverableVersion}`} onClick={() => onOpenTarget(prototypeCard)}><img src={prototypeCardShot.dataUrl} alt={`原型 v${prototypeCard.deliverableVersion} 预览`} /><span className="conversation-prototype-preview-footer"><span>打开原型 v{prototypeCard.deliverableVersion}</span><ArrowRight size={13} /></span></button>}{otherDeliverables.length > 0 && <section className="conversation-artifact-attachments" aria-label="当前项目成果"><small>当前成果 · 点击在右侧阅读</small>{otherDeliverables.map(item => <WorkbenchButton type="button" key={item.id} aria-label={`查看${item.actionLabel}`} onClick={() => onOpenTarget(item)}><FileText size={15} /><span><strong>{item.title}</strong><small>{item.body.replace(/ · \d+ 项内容/u, "")}</small></span><ChevronRight size={13} /></WorkbenchButton>)}</section>}{event.actor === "user" && (event.copyText ?? event.body).trim() && <div className="conversation-user-footer">
            <ConversationMessageCopy text={event.copyText ?? event.body} />
          </div>}
          {event.actor === "agent" && <Flex className="conversation-reply-footer" align="center" justify="space-between">
            <ConversationMessageCopy text={event.body} reply />
            {event.occurredAt && <time className="conversation-reply-time">{formatReplyClock(event.occurredAt)}</time>}
          </Flex>}</div></article>;
        })}
        {firstProposalProgress?.content}
        <PendingProjectReply composer={messageComposer} />
      </div>
      {conversationScroll.showScrollLatest && <WorkbenchButton type="button" className="conversation-scroll-latest-btn" onClick={conversationScroll.scrollToLatest}><ArrowDown size={13} aria-hidden />回到最新</WorkbenchButton>}
    </div>
    {proposalActions}
    <ProjectFileComposer project={project} messageComposer={messageComposer} onProjectChange={onProjectChange} agentRunning={agentState?.tasks.some(task => task.status === "running")}
      onCallRecorded={() => { void getMcpEvidence(project.id).then((result) => setMcpEvidence(result.evidence || [])).catch(() => undefined); }} />
  </section>;
}

function projectConversationEvents(project: Project, deliverables: Deliverable[], revisions: ProjectRevision[], agentState: AgentState | null, projectReview: ProjectReview | null, comments: DeliverableComment[], mcpEvidence: McpCallEvidence[] = []): ProjectConversationEvent[] {
  const events: ProjectConversationEvent[] = isDirectIntake(project) ? [] : [{ id: "analysis", actor: "agent", title: "SpecPilot 已完成项目分析", body: project.summary, meta: `${project.analysis.source.providerName}${project.analysis.source.model ? ` · ${project.analysis.source.model}` : ""}`, occurredAt: project.analysis.source.createdAt, target: "overview", actionLabel: "项目判断" }];
  const proposal = projectWantsProposal(project) && deliverables.find(item => item.id === "prd");
  if (proposal) {
    const summary = proposal.lines.flatMap(line => line.split("\n")).map(line => line.trim())
      .find(line => line.length >= 12 && !/^(?:#|[\x60~]{3}|[|{[]|!\[)/.test(line) && !/^(?:https?:|data:)/i.test(line))
      ?.replace(/^[-*]\s+/, "").replace(/\*\*/g, "");
    const version = proposal.version || 1;
    events.push({ id: "proposal-ready", actor: "agent", title: "方案已生成",
      body: summary ? summary.length > 120 ? summary.slice(0, 119) + "…" : summary : "项目方案已可阅读，可以继续提出修改意见。",
      meta: "", occurredAt: proposal.updatedAt, target: "prd", deliverableVersion: version, buttonLabel: `查看方案 v${version}` });
  }
  if (project.sourceIdea && !revisions.some(item => item.request === project.sourceIdea)) events.unshift({ id: "initial-request", actor: "user", title: "你", body: project.sourceIdea, meta: "项目输入", occurredAt: project.createdAt });
  if (project.selectedStarter) events.push({ id: "selected-starter", actor: "system", title: "已选样板", body: project.selectedStarter.label, meta: "项目样板", occurredAt: project.createdAt });
  if (project.materials.length) events.push({ id: "materials", actor: "system", title: `已接收 ${project.materials.length} 项项目资料`, body: project.materials.map(materialDisplayName).join("、"), meta: "项目资料", occurredAt: project.materials.map((material) => material.createdAt).filter(Boolean).sort()[0] });
  deliverables.forEach((item) => {
    const version = item.version || 1;
    events.push({ id: `deliverable-${item.id}-${version}`, actor: "agent", title: `${item.title} v${version}`, body: `${deliverableStatusLabel(item.status)} · ${item.lines.length} 项内容${item.id === "prototype" && item.artifact ? ` · ${item.artifact.files.length} 个真实文件` : ""}${item.reviewReason ? ` · 退回原因：${item.reviewReason}` : ""}`, meta: item.source?.providerName || project.analysis.source.providerName, occurredAt: item.updatedAt || item.artifact?.generatedAt, target: item.id, actionLabel: item.title, deliverableVersion: version });
    if (item.id === "prototype" && item.prototypeValidation?.version === version) {
      const passedCount = item.prototypeValidation.results.filter((result) => result.status === "passed").length;
      events.push({ id: `prototype-validation-${version}-${item.prototypeValidation.checkedAt}`, actor: "system", title: item.prototypeValidation.passed ? "原型交互验收通过" : "原型交互验收存在失败", body: `${passedCount}/${item.prototypeValidation.results.length} 项核心交互通过 · 绑定原型 v${version}`, meta: formatConversationTimestamp(item.prototypeValidation.checkedAt), occurredAt: item.prototypeValidation.checkedAt, target: "prototype", actionLabel: `原型 v${version}`, deliverableVersion: version });
    }
  });
  revisions.forEach((item) => {
    item.steeringMessages?.forEach((message, index) => events.push({ id: `steering-${item.id}-${index}`, actor: "user", title: "你补充了要求", body: message, copyText: message, meta: "", occurredAt: item.createdAt }));
    item.conversationRun?.interruptedMessages?.forEach((message, index) => events.push({ id: `interrupted-${item.id}-${index}`, actor: "user", title: "你 · 已引导至下一轮", body: summarizeUserFacingRequest(message).summary, copyText: message, meta: formatConversationTimestamp(item.createdAt), occurredAt: item.createdAt }));
    const targetBadge = item.target ? `基于${revisionTargetDisplay(item.target, deliverables, project)}` : "";
    const isSystemRevision = !item.kind && !item.userMessage && /^(?:恢复|确认视觉基座)/.test(item.request || "");
    const requestSummary = summarizeUserFacingRequest(item.userMessage ?? item.request).summary;
    const copyText = item.userMessage ?? requestSummary;
    events.push({ id: `revision-${item.id}`, actor: isSystemRevision ? "system" : "user", title: isSystemRevision ? (item.request?.startsWith("确认视觉基座") ? "已确认视觉基座" : "已恢复版本现场") : item.kind === "discussion" ? "项目讨论" : item.kind === "understanding" ? "补充项目理解" : "提交修改要求", body: userFacingEvaluationText(requestSummary), copyText, meta: targetBadge ? `${targetBadge} · ${formatConversationTimestamp(item.createdAt)}` : formatConversationTimestamp(item.createdAt), occurredAt: item.createdAt, ...(!item.kind ? { target: "changes" as const, actionLabel: "变更记录" } : {}) });
    if (!item.kind && item.scope === "target-only" && item.target && item.resultVersion) {
      const targetName = item.target.deliverableId === "prototype" ? "原型" : revisionTargetDisplay({ deliverableId: item.target.deliverableId }, deliverables, project);
      const baseText = item.target.version ? `已基于 v${item.target.version} 生成 v${item.resultVersion}` : `已生成 ${targetName} v${item.resultVersion}`;
      events.push({
        id: `revision-result-${item.id}`,
        actor: "agent",
        title: `${targetName}已局部更新`,
        body: `${baseText}；其余交付物保留原版本。`,
        meta: formatConversationTimestamp(item.createdAt),
        occurredAt: item.createdAt,
        target: item.target.deliverableId,
        deliverableVersion: item.resultVersion,
        buttonLabel: `打开 v${item.resultVersion}`,
        cascadeAdvisory: item.cascadeAdvisory,
        sourceRevision: item
      });
    }
    if (item.reply) {
      const run = item.conversationRun
        ? { ...item.conversationRun, providerName: item.conversationRun.providerName || item.source?.providerName, model: item.conversationRun.model || item.source?.model }
        : undefined;
      events.push({ id: `reply-${item.id}`, actor: "agent", title: "SpecPilot", body: item.reply, run, meta: formatConversationTimestamp(item.createdAt), occurredAt: item.createdAt });
    }
  });
  const confirmedReviewItems = projectReview ? PROJECT_REVIEW_ITEMS.filter((item) => projectReview.checks[item]).length : 0;
  if (projectReview && (confirmedReviewItems > 0 || projectReview.status !== "pending")) events.push({ id: `project-review-${projectReview.updatedAt}`, actor: "system", title: projectReview.status === "approved" ? "项目检查已通过" : projectReview.status === "changes-requested" ? "项目检查要求修改" : "项目检查已更新", body: `${confirmedReviewItems}/${PROJECT_REVIEW_ITEMS.length} 项检查已确认`, meta: formatConversationTimestamp(projectReview.updatedAt), occurredAt: projectReview.updatedAt, target: "review", actionLabel: "项目评审" });
  comments.forEach((comment) => {
    const deliverable = deliverables.find((item) => item.id === comment.deliverableId);
    events.push({ id: `comment-${comment.id}`, actor: "user", title: `评审评论 · ${deliverable?.title || comment.deliverableId} v${comment.version}`, body: comment.body, meta: formatConversationTimestamp(comment.createdAt), occurredAt: comment.createdAt, target: comment.deliverableId, actionLabel: `${deliverable?.title || comment.deliverableId} v${comment.version}`, deliverableVersion: comment.version });
  });
  mcpEvidence.forEach((evidence) => events.push({
    id: `mcp-call-${evidence.id}`,
    actor: evidence.status === "passed" ? "agent" : "system",
    title: evidence.status === "passed" ? `MCP 工具调用成功 · ${evidence.toolName}` : `MCP 工具调用失败 · ${evidence.toolName}`,
    body: evidence.status === "passed" ? (evidence.resultSummary || "工具已返回结果") : (evidence.error || "工具调用未完成"),
    meta: `${evidence.serverId} · ${formatConversationTimestamp(evidence.finishedAt)}`,
    occurredAt: evidence.finishedAt
  }));
  agentState?.tasks.forEach((task) => {
    const taskMeta = task.providerName || task.agent;
    const taskDetailSummary = task.detail ? summarizeUserFacingRequest(task.detail).summary : "";
    events.push({ id: `task-${task.id}`, actor: "system", title: task.title, body: taskDetailSummary ? `${agentTaskConversationStatus(task.status)} · ${taskDetailSummary}` : agentTaskConversationStatus(task.status), meta: taskMeta, occurredAt: task.startedAt || task.finishedAt, target: "agent", actionLabel: "Agent 执行", taskId: task.id });
    if (task.prototypeReview) events.push({ id: `prototype-review-${task.id}-${task.prototypeReview.checkedAt}`, actor: "agent", title: `原型一致性检查${prototypeReviewLabel(task.prototypeReview.overall)}`, body: task.prototypeReview.issues.length ? task.prototypeReview.issues.join("；") : `${prototypeCheckLabels.filter(([id]) => task.prototypeReview!.checks[id].status === "passed").length}/3 项检查通过`, meta: `${task.prototypeReview.providerName} · ${formatConversationTimestamp(task.prototypeReview.checkedAt)}`, occurredAt: task.prototypeReview.checkedAt, target: "agent", actionLabel: "一致性证据", taskId: task.id });

    if (!task.stale && task.validations?.some(result => !result.stale && result.status === "failed")) {
      events.push({ id: `attention-${task.id}`, actor: "system", title: "这项成果还未通过检查", body: summarizeUserFacingRequest(task.title).summary, meta: taskMeta, occurredAt: task.finishedAt, target: "agent", actionLabel: "任务详情", taskId: task.id, executionTab: "tasks" });
    }
  });
  return events.map((event, index) => ({ event, index })).sort((left, right) => {
    if (left.event.id === "initial-request") return -1;
    if (right.event.id === "initial-request") return 1;
    if (!left.event.occurredAt && !right.event.occurredAt) return left.index - right.index;
    if (!left.event.occurredAt) return 1;
    if (!right.event.occurredAt) return -1;
    const order = left.event.occurredAt.localeCompare(right.event.occurredAt);
    return order || left.index - right.index;
  }).map(({ event }) => event);
}

function agentTaskConversationStatus(status: AgentTask["status"]) { return status === "running" ? "执行中" : status === "awaiting-review" ? "待审阅" : status === "done" ? "已完成" : status === "failed" ? "执行失败" : status === "cancelled" ? "已取消" : status === "interrupted" ? "已中断" : "待执行"; }
function formatConversationTimestamp(value: string) { return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }); }
function formatReplyClock(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

const verificationCategoryIds: ProjectEvaluation["items"][number]["id"][] = ["page-runtime", "api-health", "data-persistence", "tests", "build"];

function summarizeVerification(evaluation?: ProjectEvaluation) {
  const items = evaluation?.items.filter((item) => verificationCategoryIds.includes(item.id)) || [];
  const passedCount = items.filter((item) => item.status === "passed").length;
  return {
    items,
    passedCount,
    failedCount: items.filter((item) => item.status === "failed").length,
    allPassed: items.length === verificationCategoryIds.length && passedCount === verificationCategoryIds.length,
    hasEvidence: items.some((item) => item.status !== "gap")
  };
}

function applyLiveAgentExecution(deliverables: Deliverable[], agentState: AgentState | null, evaluation?: ProjectEvaluation) {
  const taskPackage = deliverables.find((item) => item.id === "task");
  if (!taskPackage?.linkedTaskIds?.length || !agentState) return deliverables;
  const tasks = taskPackage.linkedTaskIds.flatMap((taskId) => { const task = agentState.tasks.find((item) => item.id === taskId); return task ? [task] : []; });
  if (tasks.length === 0) return deliverables;
  const hasVerificationIssue = tasks.some((task) => task.verificationStatus && task.verificationStatus !== "passed");
  const verification = summarizeVerification(evaluation);
  const executionStatus: NonNullable<Deliverable["executionStatus"]> = tasks.every((task) => task.status === "done") ? hasVerificationIssue || !verification.allPassed ? "awaiting-review" : "completed"
    : tasks.some((task) => task.status === "awaiting-review") ? "awaiting-review"
      : tasks.some((task) => task.status === "running") ? "running"
        : tasks.some((task) => task.status === "queued") ? "queued" : "blocked";
  return deliverables.map((item) => item.id === "task" && item.executionStatus !== executionStatus ? { ...item, executionStatus } : item);
}

function revisionTargetDisplay(target: ProjectRevisionTarget, deliverables: Deliverable[], project?: Project) {
  const title = target.deliverableId === "prototype"
    ? "原型"
    : target.deliverableId === "prd" && project && projectWantsProposal(project)
      ? "项目方案"
      : deliverables.find((item) => item.id === target.deliverableId)?.title || target.deliverableId;
  return target.version ? `${title} v${target.version}` : title;
}

function ChangePanel({ revisions, deliverables, project, onFocusComposer }: { revisions: ProjectRevision[]; deliverables: Deliverable[]; project?: Project; onFocusComposer?: () => void }) {
  return <div className="change-panel">
    <div className="artifact-title">
      <div><span className="label">版本记录</span><h2>同步修改交付物</h2><p>在左侧项目对话提交修改要求或补充信息；这里保留每次版本变化。</p></div>
      <div className="change-panel-actions">
        <span className="draft-pill">{revisions.length} 条变更</span>
        {onFocusComposer && <WorkbenchButton type="button" className="ghost-button" onClick={onFocusComposer}>在左侧补充修改</WorkbenchButton>}
      </div>
    </div>
    <div className="change-history">
      {revisions.length === 0 ? <WorkbenchEmpty className="change-empty" description={<>还没有变更记录。</>} /> : revisions.map((item) => {
        const formatted = summarizeUserFacingRequest(item.request);
        const targetLabel = item.target ? `基于${revisionTargetDisplay(item.target, deliverables, project)}` : "";
        return <div key={item.id}>
          <div className="change-history-meta">
            <time>{new Date(item.createdAt).toLocaleString("zh-CN")}</time>
            <small>{targetLabel ? `${targetLabel} · ` : ""}{item.affectedDeliverables.length} 个交付物已生成新版本{item.impact ? ` · ${userFacingEvaluationText(item.impact.summary)}` : ""}</small>
          </div>
          <p>{formatted.summary}</p>
          {formatted.rawPayload && <WorkbenchDisclosure className="change-raw-details" summary={<>查看原始指令</>}><pre>{formatted.rawPayload}</pre></WorkbenchDisclosure>}
        </div>;
      })}
    </div>
  </div>;
}

function projectExecutionEntry(state: AgentState | null, linkedTaskIds: string[], implementationWanted: boolean): { label: string; focus: AgentConversationFocus; issue?: AgentTask } | undefined {
  const task = preferredAgentTask(state?.tasks || []);
  if (!task) {
    if (linkedTaskIds.length || (state?.taskStats?.total ?? 0) > 0) return { label: "查看任务", focus: { tab: "tasks" } };
    return implementationWanted ? { label: "打开任务台", focus: { tab: "overview" } } : undefined;
  }
  if (task.status === "running") return { label: "查看执行进度", focus: { tab: "tasks", taskId: task.id } };
  if (task.status === "awaiting-review") {
    const pending = task.changes?.find(change => !change.review || change.review === "pending");
    return { label: "确认本次修改", focus: { tab: "tasks", taskId: task.id, filePath: pending?.path } };
  }
  if (["failed", "interrupted", "cancelled"].includes(task.status)) return { label: "查看处理原因", issue: task, focus: { tab: "tasks", taskId: task.id } };
  if (task.status === "queued") return { label: "查看待执行任务", focus: { tab: "tasks", taskId: task.id } };
  return { label: "查看执行结果", focus: { tab: "tasks", taskId: task.id } };
}

function HeadlessOverview({ project, deliverables, onTab, onOpenFacts, reviewAction, executionAction }: {
  project: Project;
  deliverables: Deliverable[];
  onTab: (tab: DeliveryTab) => void;

  onOpenFacts: () => void;
  reviewAction: ReactNode;
  executionAction: ReactNode;
}) {
  const profile = projectDeliveryProfile(project);
  const task = deliverables.find(item => item.id === "task");
  const hasUi = projectHasUi(project);
  const outcome = projectOutcome(project);
  return <div className="headless-overview">
    <span className="label">{hasUi ? "方案项目" : "无页面项目"}</span>
    <h2>{project.name}</h2><p>{project.summary}</p>
    <Flex className="delivery-capabilities">{profile.capabilities.map(item => <span className="draft-pill" key={item}>{deliveryCapabilityLabels[item]}</span>)}</Flex>
    <section aria-label="项目范围">
      <DecisionCard title="本次范围" items={project.scope} />
      <WorkbenchButton type="button" className="text-button workspace-context-action" onClick={onOpenFacts}>查看完整范围</WorkbenchButton>
    </section>
    <DecisionCard title="明确不做" items={profile.outOfScope.length ? profile.outOfScope : ["未选择的能力不自动添加"]} />
    <section aria-label="当前成果">
      <Flex className="workspace-context-heading"><h3>当前成果</h3>{reviewAction}</Flex>
      <p>{outcome === "plan" ? "本次只生成方案；以后可以从项目对话继续补充并选择原型或实现。" : "方案已经生成；是否创建实施任务由本次目标决定。"}</p>
      <Flex className="headless-artifact-actions">{deliverables.filter(item => item.id !== "prototype").map(item => <WorkbenchButton type="button" className="ghost-button" key={item.id} onClick={() => onTab(item.id)}>{item.title} · {deliverableStatusLabel(item.status)}</WorkbenchButton>)}</Flex>
    </section>
    {(executionAction || outcome === "delivery") && <section aria-label="实施与运行">
      <Flex className="workspace-context-heading"><h3>实施与运行</h3>{executionAction}</Flex>
      {outcome === "delivery" && !task?.linkedTaskIds?.length && <WorkbenchButton type="button" className="ghost-button" onClick={() => onTab("task")}>查看开发任务</WorkbenchButton>}
    </section>}
  </div>;
}

function OverviewArtifact({ issue, project, truth, traceability, evaluation, acceptanceAudit, deliverables, frozenTasks, onTab, onOpenAgent, onOpenFacts, onOpenPreparation, onSupplementMissing, reviewAction, executionAction, onOpenApproval, onRebuildTaskPackage }: { issue?: AgentTask; project: Project; truth?: ProjectTruth; traceability?: ProjectTraceability; evaluation?: ProjectEvaluation; acceptanceAudit?: import("../../../src/domain/project/types").ProjectAcceptanceAudit; deliverables: Deliverable[]; frozenTasks: AgentTask[]; onTab: (tab: DeliveryTab) => void; onOpenAgent: (focus?: AgentConversationFocus) => void; onOpenFacts: () => void; onOpenPreparation?: () => void; onSupplementMissing?: (item: string) => void; reviewAction: ReactNode; executionAction: ReactNode; onOpenApproval: () => void; onRebuildTaskPackage: () => void }) {
  const status = (id: Deliverable["id"]) => { const deliverable = deliverables.find((item) => item.id === id); return deliverable ? deliverableStatusLabel(deliverable.status) : "未生成"; };
  const taskPackage = deliverables.find((item) => item.id === "task");
  const prototype = deliverables.find((item) => item.id === "prototype");
  const needsPrototype = projectNeedsPrototype(project);
  const needsImplementation = projectNeedsImplementation(project);
  const executionStatus = taskPackage?.executionStatus;
  const executionStarted = Boolean(taskPackage?.linkedTaskIds?.length);
  const executionPaused = project.role === "acceptance-fixture";
  const prototypeGateState = prototypeGate(prototype);
  const currentFrozenTasks = frozenTasks.filter(task => task.sourcePrototypeVersion === (prototype?.version || 1));
  const verification = summarizeVerification(evaluation);
  const verificationFailedCount = verification.failedCount;
  const verificationPassedCount = verification.passedCount;
  const verificationPassed = verification.allPassed;
  const verificationHasEvidence = verification.hasEvidence;
  const implementationTasksComplete = executionStatus === "completed" || (executionStatus === "awaiting-review" && (evaluation?.items.some((item) => item.id === "functionality" && item.status === "passed") || Boolean(taskPackage?.linkedTaskIds?.length)));
  const executionHasStarted = needsImplementation && (executionStarted || Boolean(executionStatus));
  const executionHeading = verificationPassed && executionStatus === "completed" ? "完整项目已实现并通过验证" : implementationTasksComplete ? "实现任务已完成，验证待处理" : executionStatus === "running" ? "Agent 正在持续实现项目" : executionStatus === "queued" ? "完整项目已进入实现队列" : executionStatus === "blocked" ? "项目实现需要处理" : "实施任务待确认";
  const executionSummary = verificationPassed && executionStatus === "completed" ? "项目已通过验收，可以查看成果。" : implementationTasksComplete ? "实施任务已经完成，最终结果还没有确认。" : executionStatus === "running" ? "项目正在实现中。需要你确认时，会在这里提示。" : executionStatus === "queued" ? "任务已按实施顺序排队，Agent 将连续处理项目所需的前端、后端、数据和配置。" : executionStatus === "blocked" ? "当前执行存在需要处理的任务，先查看执行证据再决定重试或回滚。" : "项目成果已整理；从项目对话继续确认任务边界或选择实施方式。";
  const heading = executionPaused ? "验收样本已暂停" : issue ? "有任务需要你处理" : executionHasStarted ? executionHeading : needsPrototype && prototypeGateState.status === "missing" ? "原型还未生成" : needsPrototype && prototypeGateState.status === "review" ? "原型待验收" : needsPrototype && prototypeGateState.status === "ready" ? "原型待批准" : !needsImplementation ? (needsPrototype ? "原型已确认" : "项目方案已经生成") : "实施任务待确认";
  const summary = executionPaused ? "这个项目只用于保留历史执行记录与对比证据，不再创建或执行新任务。" : issue ? (summarizeUserFacingRequest(issue.failure?.message || "").summary || `请查看「${issue.title}」的执行记录。`) : executionHasStarted ? executionSummary : needsPrototype && prototypeGateState.status !== "approved" ? (prototypeGateState.status === "missing" ? "先生成一个可运行原型；验收通过并批准后，才会成为后续实施基准。" : prototypeGateState.status === "review" ? "先检查页面、核心交互和响应式证据；通过后再批准当前版本。" : "交互与视觉验收已经通过，确认当前版本后才会进入实施。") : !needsImplementation ? "本次目标止于方案或原型确认；后续是否落地实现由你决定。" : "项目成果已整理；请先查看并确认开发任务，再决定何时启动 Agent 实施。";
  const heroPrimaryAction = executionPaused || issue || executionHasStarted
    ? undefined
    : needsPrototype && prototypeGateState.status === "missing" && onOpenPreparation
      ? { label: "准备并生成原型", onClick: onOpenPreparation }
      : needsPrototype && prototypeGateState.status === "review"
        ? { label: "查看并验收原型", onClick: () => onTab("prototype") }
        : needsPrototype && prototypeGateState.status === "ready"
          ? { label: "查看并批准原型", onClick: onOpenApproval }
          : needsImplementation && taskPackage?.lines.length
            ? { label: taskPackage.status === "approved" ? "创建真实任务" : "查看并确认开发任务", onClick: () => onTab("task") }
            : !needsImplementation && needsPrototype
              ? { label: "查看原型", onClick: () => onTab("prototype") }
              : { label: "查看需求说明", onClick: () => onTab("prd") };
  const prototypeStageValue = prototypeGateState.value;
  const stageRows = [
    { id: "truth", label: "项目事实", value: truth ? "已整理" : "待整理", tone: truth ? "ready" : "pending", open: onOpenFacts },
    ...(needsPrototype ? [{ id: "prototype", label: "原型", value: prototypeStageValue, tone: prototypeGateState.status === "approved" ? "ready" : prototypeGateState.status === "ready" ? "attention" : "pending", open: () => onTab("prototype") }, { id: "approval", label: "批准 / 冻结", value: prototypeGateState.status === "review" || prototypeGateState.status === "missing" ? "待验收" : prototypeGateState.status === "ready" ? "待批准" : currentFrozenTasks.length ? `v${prototype?.version || 1} · 已冻结` : "已批准 · 待冻结", tone: prototypeGateState.status === "approved" ? "ready" : "pending", open: onOpenApproval }] : []),
    ...(needsImplementation ? [{ id: "implementation", label: "完整实现", value: executionPaused ? "样本已暂停" : executionStatus ? executionStatus === "completed" ? "已完成" : executionStatus === "running" ? "执行中" : executionStatus === "queued" ? "排队中" : executionStatus === "blocked" ? "需处理" : executionStatus === "awaiting-review" ? implementationTasksComplete ? "任务已完成 · 待验证" : "待审阅" : "已准备" : "未启动", tone: executionPaused ? "paused" : executionStatus === "completed" ? "ready" : executionStatus === "running" ? "running" : executionStatus === "blocked" || executionStatus === "awaiting-review" ? "attention" : "pending", open: () => executionStarted ? onOpenAgent({ tab: "tasks", taskId: taskPackage?.linkedTaskIds?.[0] }) : onTab("task") }, { id: "verification", label: "运行验证", value: verificationFailedCount ? `${verificationFailedCount} 项失败` : verificationPassed ? "5/5 验证通过" : verificationHasEvidence ? `${verificationPassedCount}/5 通过 · 证据待补齐` : "待运行", tone: verificationFailedCount || verificationHasEvidence && !verificationPassed ? "attention" : verificationPassed ? "ready" : "pending", open: () => onOpenAgent({ tab: "tasks" }) }] : [])
  ] as const;
  return <div className="command-center-overview">
    <WorkbenchSurface className="command-center-hero">
      <div><span className="label">当前成果状态</span><h2>{heading}</h2><p>{summary}</p></div>
      <Flex className="command-center-hero-actions">
        {heroPrimaryAction && <WorkbenchButton type="button" className="primary-button" onClick={heroPrimaryAction.onClick}>{heroPrimaryAction.label}<ArrowRight size={14} /></WorkbenchButton>}
        {(implementationTasksComplete || executionAction) && <Flex component="section" className="workspace-context-actions" aria-label="实施与运行">{implementationTasksComplete && !issue && <WorkspacePreviewAction projectId={project.id} />}{executionAction}</Flex>}
      </Flex>
    </WorkbenchSurface>
    {executionPaused && <div className="execution-readiness acceptance-fixture-note panel-surface"><div><strong>这是历史验收样本（只读）</strong><span>保留此项目的历史任务、工作区、Diff 和验证记录供排查；已暂停新建任务和重新检查。</span></div></div>}
    <div className="project-overview-body">
      <section className="command-center-deliverables" aria-label="当前成果">
        <Flex className="command-center-section-heading"><div><span className="label">交付物</span><strong>当前交付物 · {deliverables.length}</strong></div>{reviewAction}</Flex>
        <div className="command-center-artifacts">{([['prd', "需求说明 (PRD)"], ['prototype', "原型"], ['technical', "技术方案"], ['plan', "开发计划"], ['task', "开发任务 (任务包)"]] as Array<["prototype" | "prd" | "technical" | "plan" | "task", string]>).filter(([id]) => (project.agentWorkspace || isPrototypeFirst(project) || project.analysis.deliveryProfile?.handoffProposalVersion) ? deliverables.some(item => item.id === id) : projectWantsProposal(project) ? id === "prd" : id !== "task" || needsImplementation).map(([id, label]) => <Button type="text" key={id} onClick={() => onTab(id)}><span>{id === "prototype" ? <LayoutTemplate size={14} /> : id === "task" ? <Bot size={14} /> : <FileText size={14} />}</span><strong>{projectWantsProposal(project) && id === "prd" ? "项目方案" : label}</strong><em>{status(id)}</em><ArrowRight size={13} /></Button>)}</div>
        <Flex vertical role="region" className="command-center-bottom-card" aria-label="项目范围"><Flex className="command-center-section-heading"><div><strong>项目范围 · {project.scope.length} 项</strong></div><WorkbenchButton type="button" className="text-button workspace-context-action" onClick={onOpenFacts}>查看完整范围</WorkbenchButton></Flex><Flex className="command-center-scope-list">{project.scope.slice(0, 4).map((item) => <span key={item}><Check size={12} />{userFacingScope(item)}</span>)}{project.scope.length > 4 && <span>还有 {project.scope.length - 4} 项</span>}</Flex></Flex>
      </section>
      <WorkbenchDisclosure className="workflow-disclosure" summary={<>查看项目进度与检查记录</>}>
      <section className="command-center-journey">
        <Flex className="command-center-section-heading"><div><span className="label">推进路径</span><strong>项目推进</strong></div><span>当前主链</span></Flex>
        <div className="command-center-stage-list" aria-label="项目黄金路径">{stageRows.map(({ id, label, value, tone, open }) => <WorkbenchButton type="button" className={`command-center-stage stage-${tone}`} key={id} onClick={open}><span className={`command-center-stage-dot ${tone}`} /><div><strong>{label}</strong><small>{value}</small></div><ChevronRight size={14} /></WorkbenchButton>)}</div>
        {truth ? <div className="command-center-truth-compact"><div className="command-center-goal"><small>当前目标</small><strong>{truth.goal}</strong></div><div className="command-center-fact-list"><div><span>已确认需求</span><strong>{truth.confirmedRequirements.length}</strong></div><div><span>项目约束</span><strong>{truth.constraints.length}</strong></div><div><span>开放问题</span><strong>{truth.openQuestions.length}</strong></div></div><WorkbenchDisclosure open={Boolean(traceability && (traceability.unlinkedTasks.length > 0 || traceability.summary.requirementCount > (traceability.summary.verifiedRequirementCount || 0))) ? true : undefined} summary={<>查看事实来源与追溯</>}><ProjectTruthPanel truth={truth} traceability={traceability} /></WorkbenchDisclosure></div> : <div className="command-center-empty">项目事实将在 Agent 分析后显示。</div>}
      </section>
      <aside className="command-center-sidebar">
        <WorkbenchSurface className="command-center-quality-card"><Flex className="command-center-section-heading"><div><span className="label">质量状态</span><strong>质量状态</strong></div><span>{evaluation?.status === "passed" ? "门禁通过" : "持续验证"}</span></Flex>{evaluation ? <ProjectEvaluationPanel evaluation={evaluation} acceptanceAudit={acceptanceAudit} currentPrototypeVersion={prototype?.version} currentTaskVersion={taskPackage?.version} onRebuildTaskPackage={executionPaused ? undefined : onRebuildTaskPackage} onOpenTaskPackage={() => onTab("task")} onOpenItem={executionPaused ? undefined : (item) => { if (item.id === "prototype-consistency") { onTab("prototype"); return; } if (item.id === "requirement-coverage") { onTab("task"); return; } onOpenAgent({ tab: "tasks" }); }} /> : <div className="command-center-empty">项目运行后，需求覆盖、原型一致性、测试和构建证据会显示在这里。</div>}</WorkbenchSurface>
        {project.missing.length > 0 && <section className="command-center-missing"><Flex className="command-center-section-heading"><div><span className="label">待确认</span><strong>待确认信息</strong></div><span>{project.missing.length} 项</span></Flex><div>{project.missing.slice(0, 4).map((item) => <div key={item}><span>{userFacingScope(item)}</span>{!executionPaused && <WorkbenchButton type="button" onClick={() => onSupplementMissing ? onSupplementMissing(item) : onTab("changes")}>补充信息</WorkbenchButton>}</div>)}</div></section>}
      </aside>
      </WorkbenchDisclosure>
    </div>
  </div>;
}

function isProjectTruth(value: ProjectTruth | undefined): value is ProjectTruth {
  return Boolean(value && value.currentState && Array.isArray(value.confirmedRequirements) && Array.isArray(value.sources));
}

function isProjectTraceability(value: ProjectTraceability | undefined): value is ProjectTraceability {
  return Boolean(value && value.version === 1 && Array.isArray(value.requirements) && Array.isArray(value.unlinkedTasks));
}

function isProjectEvaluation(value: ProjectEvaluation | undefined): value is ProjectEvaluation {
  return Boolean(value && value.version === 1 && Array.isArray(value.items) && Array.isArray(value.gaps));
}

function isProjectAcceptanceAudit(value: import("../../../src/domain/project/types").ProjectAcceptanceAudit | undefined): value is import("../../../src/domain/project/types").ProjectAcceptanceAudit {
  return Boolean(value && value.version === 1 && (value.status === "passed" || value.status === "gap") && Array.isArray(value.gaps) && Array.isArray(value.tasks));
}

function ProjectTruthPanel({ truth, traceability }: { truth: ProjectTruth; traceability?: ProjectTraceability }) {
  const lists: Array<[string, string[]]> = [
    ["已确认需求", truth.confirmedRequirements.map(userFacingScope)],
    ["项目约束", truth.constraints.map(userFacingScope)],
    ["开放问题", truth.openQuestions.map(userFacingScope)]
  ];
  return <section className="project-truth-panel" aria-label="项目事实"><Flex className="project-truth-header"><div><span className="label">需求与事实</span><strong>项目事实</strong></div><span className={`project-truth-phase ${truth.currentState.phase}`}>{truth.currentState.label}</span></Flex><div className="project-truth-current"><small>当前状态</small><strong>{truth.currentState.detail}</strong></div><div className="project-truth-goal"><small>项目目标</small><p>{truth.goal}</p></div><div className="project-truth-lists">{lists.filter(([, items]) => items.length > 0).map(([label, items]) => <div key={label}><small>{label}</small><ul>{items.slice(0, 4).map((item) => <li key={item}>{item}</li>)}</ul>{items.length > 4 && <em>还有 {items.length - 4} 项</em>}</div>)}</div><WorkbenchDisclosure className="project-truth-sources" summary={<><span>来源记录</span><em>{truth.sources.length} 条</em></>}><div>{truth.sources.map((source) => <article key={source.id}><strong>{source.label}</strong><span>{source.detail}</span></article>)}</div></WorkbenchDisclosure>{traceability && <ProjectTraceabilityPanel traceability={traceability} />}</section>;
}

function ProjectTraceabilityPanel({ traceability }: { traceability: ProjectTraceability }) {
  const hasTraceabilityGaps = traceability.unlinkedTasks.length > 0 || (traceability.summary.verifiedRequirementCount || 0) < traceability.summary.requirementCount || traceability.requirements.some((requirement) => requirement.tasks.some((task) => task.stale || (task.acceptanceCriteria || []).some((criterion) => (!criterion.category || criterion.category === "requirement") && (criterion.status !== "passed" || (criterion.requiredEvidenceKinds || ["test"]).some((kind) => !(criterion.evidenceKinds || criterion.validationKinds || []).includes(kind))))));
  return <WorkbenchDisclosure className="project-traceability" open={hasTraceabilityGaps ? true : undefined} summary={<><span>需求追溯</span><em>{traceability.summary.linkedRequirementCount}/{traceability.summary.requirementCount} 项已关联 · {traceability.summary.verifiedRequirementCount || 0} 项已验证</em></>}><Flex className="project-traceability-summary"><span>{traceability.summary.taskCount} 个任务</span><span>{traceability.summary.fileCount} 个文件</span><span>{traceability.summary.validationCount} 项验证</span></Flex><div className="project-traceability-list">{traceability.requirements.filter((requirement) => requirement.tasks.length > 0).map((requirement) => { const criteria = requirement.tasks.flatMap((task) => task.acceptanceCriteria || []).filter((criterion) => !criterion.category || criterion.category === "requirement"); const passedCriteria = criteria.filter((criterion) => criterion.status === "passed").length; const missingEvidence = [...new Set(criteria.flatMap((criterion) => (criterion.requiredEvidenceKinds || ["test"]).filter((kind) => !(criterion.evidenceKinds || criterion.validationKinds || []).includes(kind))))]; return <article key={requirement.id}><strong>{requirement.label}</strong><span>{requirement.tasks.length} 个任务 · {new Set(requirement.tasks.flatMap((task) => task.files)).size} 个文件 · {passedCriteria}/{criteria.length} 条需求验收标准已验证{missingEvidence.length ? ` · 待补${missingEvidence.map(acceptanceEvidenceLabel).join("、")}` : ""}</span></article>; })}{traceability.unlinkedTasks.length > 0 && <article className="unlinked"><strong>未关联任务</strong><span>{traceability.unlinkedTasks.length} 个 · 需要补充对应项目范围</span></article>}{traceability.requirements.every((requirement) => requirement.tasks.length === 0) && traceability.unlinkedTasks.length === 0 && <p>任务图生成后，这里会显示需求到代码和验证证据的关系。</p>}</div></WorkbenchDisclosure>;
}

function ProjectEvaluationPanel({ evaluation, acceptanceAudit, currentPrototypeVersion, currentTaskVersion, onRebuildTaskPackage, onOpenTaskPackage, onOpenItem }: { evaluation: ProjectEvaluation; acceptanceAudit?: import("../../../src/domain/project/types").ProjectAcceptanceAudit; currentPrototypeVersion?: number; currentTaskVersion?: number; onRebuildTaskPackage?: () => void; onOpenTaskPackage?: () => void; onOpenItem?: (item: ProjectEvaluation["items"][number]) => void }) {
  const labels: Record<ProjectEvaluationStatus, string> = { passed: "通过", attention: "需关注", failed: "失败", gap: "缺证据" };
  const icons: Record<ProjectEvaluationStatus, ReactNode> = { passed: <Check size={12} />, attention: <CircleHelp size={12} />, failed: <X size={12} />, gap: <CircleHelp size={12} /> };
  const drift = acceptanceAudit?.versionDrift;
  const reviewPending = drift?.taskPackageAction === "review";
  const driftAction = reviewPending ? onOpenTaskPackage : onRebuildTaskPackage;
  const hasAttention = evaluation.status !== "passed" || Boolean(drift) || evaluation.gaps.length > 0;
  return <WorkbenchDisclosure className="project-evaluation-panel" open={hasAttention ? true : undefined} summary={<><span><strong>统一验收</strong><small>把需求、原型、功能、运行和交付证据放在一起</small></span><Tag variant="filled" color={evaluation.status === "passed" ? "success" : "warning"} className={`evaluation-status ${evaluation.status}`}>{icons[evaluation.status]}{labels[evaluation.status]}</Tag></>}><div className="project-evaluation-body">{(currentPrototypeVersion || currentTaskVersion) && <Flex className="project-evaluation-version"><span>当前检查基准</span><strong>{currentPrototypeVersion ? `原型 v${currentPrototypeVersion}` : "原型未生成"}{currentTaskVersion ? ` · 任务包 v${currentTaskVersion}` : " · 任务包未生成"}</strong></Flex>}{drift && <div className="project-evaluation-drift" role="status"><div><strong>{reviewPending ? "新任务包待批准" : "任务包已过期"}</strong><span>{reviewPending ? userFacingEvaluationText(drift.nextActionHint || drift.rebuildHint) : `旧任务基于原型 v${drift.tasks.map((task) => task.sourcePrototypeVersion).filter((version): version is number => version !== undefined).sort((a, b) => a - b)[0] || "历史版本"}，当前原型为 v${drift.currentPrototypeVersion || currentPrototypeVersion || "未知"}。`}</span><small>当前任务只允许基于当前原型继续；旧任务、浏览器检查和运行证据保留为历史记录，不会计入本次验收。</small></div>{drift.tasks.length > 0 && <div className="project-evaluation-drift-list">{drift.tasks.slice(0, 4).map((task) => <span key={task.id}>{task.title} · 来源 {task.sourcePrototypeVersion ? `原型 v${task.sourcePrototypeVersion}` : "历史版本"}{task.sourceDeliverableVersion ? ` / 任务包 v${task.sourceDeliverableVersion}` : ""}</span>)}</div>}{driftAction && <WorkbenchButton type="button" className="project-evaluation-action" onClick={driftAction}>{reviewPending ? "审阅任务包" : "基于当前原型重建任务包"} <ArrowRight size={12} /></WorkbenchButton>}</div>}<div className="project-evaluation-grid">{evaluation.items.map((item) => <article key={item.id} className="workbench-card-item"><WorkbenchSurface className={`project-evaluation-item ${item.status}`}><div><span>{icons[item.status]}</span><strong>{item.label}</strong><em>{labels[item.status]}</em></div><p>{userFacingEvaluationText(item.detail)}</p>{item.evidence.length > 0 && <ul>{item.evidence.slice(0, 3).map((evidence, index) => <li key={`${evidence}-${index}`}>{userFacingEvaluationText(evidence)}</li>)}</ul>}{onOpenItem && item.status !== "passed" && <WorkbenchButton type="button" className="project-evaluation-action" onClick={() => onOpenItem(item)}>{evaluationActionLabel(item.id)} <ArrowRight size={12} /></WorkbenchButton>}</WorkbenchSurface></article>)}</div>{evaluation.gaps.length > 0 && <div className="project-evaluation-gaps"><strong>当前缺口</strong><ul>{evaluation.gaps.slice(0, 5).map((gap, index) => <li key={`${gap}-${index}`}>{userFacingEvaluationText(gap)}</li>)}</ul></div>}<small className="project-evaluation-footnote">仅汇总当前版本的真实记录；已过期的任务、验证和运行检查不计入当前结论。</small></div></WorkbenchDisclosure>;
}

function evaluationActionLabel(id: ProjectEvaluation["items"][number]["id"]) {
  if (id === "requirement-coverage") return "打开任务关联";
  if (id === "prototype-consistency") return "查看原型评审";
  if (id === "functionality") return "查看实现任务";
  if (id === "page-runtime") return "运行页面检查";
  if (id === "api-health") return "运行接口检查";
  if (id === "data-persistence") return "检查数据验证";
  if (id === "tests") return "运行测试";
  return "查看构建检查";
}

function WorkspacePreviewAction({ projectId }: { projectId: string }) {
  const [preview, setPreview] = useState<{ available: boolean; entryPath?: string; reason: string } | null>(null);
  useEffect(() => { let active = true; void getProjectWorkspacePreview(projectId).then((result) => { if (active) setPreview(result); }).catch(() => { if (active) setPreview(null); }); return () => { active = false; }; }, [projectId]);
  if (!preview) return null;
  if (!preview.available || !preview.entryPath) return <span className="workspace-preview-unavailable">{preview.reason}</span>;
  return <Button className="ghost-button workspace-preview-link" href={projectWorkspacePreviewFileUrl(projectId, preview.entryPath)} target="_blank" rel="noreferrer"><Play size={14} />运行工作区页面</Button>;
}

function ContextHeader({ title, count }: { title: string; count?: string }) { return <Flex className="context-header"><strong>{title}</strong>{count && <span>{count}</span>}</Flex>; }
