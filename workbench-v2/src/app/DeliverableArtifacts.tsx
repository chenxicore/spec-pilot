import { DeliveryCapabilitiesDialog } from "./DeliveryCapabilitiesDialog";
import { projectDeliveryProfile, type DeliveryProfile } from "../../../src/domain/project/delivery-profile";
import { DocumentVersionComparison, type DocumentComparisonView } from "./DocumentVersionComparison";
import { Button, Drawer, Tag, Flex } from "antd";
import { DeferredPanel, WorkbenchButton, WorkbenchViewport, WorkbenchDisclosure, WorkbenchInput, WorkbenchModal, WorkbenchSelect, WorkbenchTextArea, confirmWorkbenchAction, openWorkbenchDisclosure, WorkbenchSurface } from "./antd-controls";
import {
  ArrowRight,
  Bot,
  Check,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Code2,
  Download,
  Pencil,
  GitBranch,
  LayoutTemplate,
  Play,
  RotateCcw,
  X
} from "lucide-react";
import { lazy, useEffect, useRef, useState, type ReactNode } from "react";
import {
  addDeliverableComment,
  approveDeliverable,
  compareDeliverableVersions,
  createPrototypeStarter,
  getDeliverableComments,
  getDeliverableVersions,
  getPrototypeStarterReadiness,
  prototypeArtifactFileUrl,
  deliverableMarkdownFileUrl,
  requestDeliverableChanges,
  restoreDeliverableVersion,
  selectPrototypeVariant,
  validatePrototypeInteractions
} from "./api";
import type {
  AgentTask,
  Deliverable,
  DeliverableComment,
  DeliverableVersionComparison,
  ImplementationTarget,
  Project,
  PrototypeArtifact as PrototypeArtifactData,
  PrototypeArtifactVariant,
  PrototypeBrief,
  PrototypeGenerationInput,
  PrototypeInteractionResult,
  PrototypeVisualReview
} from "../../../src/domain/project/types";
import { documentSections } from "../../../src/domain/project/documentQuality";
import { documentKind, isMarkdownDocumentId, proposalMarkdown } from "../../../src/domain/project/proposal-markdown";
import { MarkdownFileDownload } from "./MarkdownFileDownload";
import { MarkdownContent } from "./MarkdownContent";
import "./proposal-reader.css";
import { parseTaskVerificationRequirements } from "../../../src/domain/project/acceptanceCriteria";
import { prototypeApprovalReadiness, visualReviewManualConfirmation } from "../../../src/domain/project/prototypeReviewPolicy";
import {
  deliverableStatusLabel,
  implementationTargetLabel,
  prototypeVisualModeLabel
} from "./materialHelpers";

const LazyPrototypeRepairPanel = lazy(() => import("./PrototypeRepairPanel").then(({ PrototypeRepairPanel }) => ({ default: PrototypeRepairPanel })));


export function acceptanceEvidenceLabel(kind: string) {
  return kind === "test" ? "测试证据" : kind === "browser" ? "浏览器证据" : kind === "page" ? "页面运行证据" : kind === "api" ? "接口证据" : kind === "database" ? "数据证据" : kind === "build" ? "构建证据" : kind === "lint" ? "Lint 证据" : "类型检查证据";
}

export function PrototypeArtifact({ project, artifact, frozenTasks, focusApproval, onGenerateTasks, handoffBusy, onOpenImplementation, onOpenFrozen, focusedVersion, onSelectVersion, onActivityChanged, onUpdated, onOpenPreparation, generationActive }: { project: Project; artifact?: Deliverable; frozenTasks: AgentTask[]; focusApproval: boolean; onGenerateTasks?: (version: number, capabilities: DeliveryProfile["capabilities"]) => void; handoffBusy?: boolean; onOpenImplementation?: () => void; onOpenFrozen: (taskId: string) => void; focusedVersion?: number; onSelectVersion?: (version?: number) => void; onActivityChanged: () => void; onUpdated: (deliverable: Deliverable) => void; onOpenPreparation?: () => void; generationActive?: boolean }) {
  const [viewport, setViewport] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [selectedPageId, setSelectedPageId] = useState("");
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [isRunningInteractions, setIsRunningInteractions] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState("");
  const [runtimeResults, setRuntimeResults] = useState<Record<string, PrototypeInteractionResult>>({});
  const [runtimeChecks, setRuntimeChecks] = useState<{ viewports: Array<{ viewport: "desktop" | "mobile" | "tablet"; width: number; height: number; overflow: boolean; brokenImages: number; interactionIds?: string[] }> }>({ viewports: [] });
  const [versions, setVersions] = useState<Deliverable[]>([]);
  const [versionsLoaded, setVersionsLoaded] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const handoffRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [taskDialog, setTaskDialog] = useState<{ projectId: string; version: number }>();
  const latestVersion = artifact?.version || 1;
  const isHistoricalPreview = Boolean(artifact && focusedVersion !== undefined && focusedVersion !== latestVersion);

  useEffect(() => {
    if (!artifact) { setVersions([]); setVersionsLoaded(true); return; }
    let active = true;
    setVersionsLoaded(false);
    void getDeliverableVersions(project.id, "prototype")
      .then((result) => { if (active) { setVersions(result.versions || []); setVersionsLoaded(true); } })
      .catch(() => { if (active) { setVersions([]); setVersionsLoaded(true); } });
    return () => { active = false; };
  }, [project.id, artifact?.version, artifact?.status]);

  const historicalDeliverable = isHistoricalPreview
    ? versions.find((item) => (item.version || 1) === focusedVersion)
    : undefined;
  const activeArtifact = isHistoricalPreview ? historicalDeliverable : artifact;
  const activeVersion = activeArtifact?.version || latestVersion;
  const previewVersionParam = isHistoricalPreview ? activeVersion : undefined;
  const prototype = activeArtifact?.artifact;
  const entry = prototype?.files.find((file) => file.path === prototype.entryPath);
  const interactions = prototype?.contractVersion === 1 ? prototype.interactions || [] : [];
  const currentValidation = activeArtifact?.prototypeValidation?.version === activeVersion ? activeArtifact.prototypeValidation : undefined;
  const pendingInteractionIds = currentValidation?.pendingInteractionIds || [];
  const interactionsToRun = pendingInteractionIds.length ? interactions.filter((interaction) => pendingInteractionIds.includes(interaction.id)) : interactions;
  const coverage = currentValidation?.coverage;
  const approvalReadiness = prototypeApprovalReadiness(artifact);
  const approvalBlockedReason = approvalReadiness.status === "not-ready" ? `${approvalReadiness.reason}。` : undefined;
  const approvalNotice = approvalReadiness.status === "ready" ? approvalReadiness.notice : undefined;
  const currentFrozenTasks = frozenTasks.filter(task => task.sourcePrototypeVersion === activeVersion);
  const approved = artifact?.status === "approved" && approvalReadiness.status === "ready";
  const interactionGate = approvalReadiness.status === "not-ready" && ["PROTOTYPE_INTERACTION_VALIDATION_REQUIRED", "PROTOTYPE_BRIEF_COVERAGE_REQUIRED"].includes(approvalReadiness.code);
  const gateTarget = approvalReadiness.status === "ready" ? ".deliverable-review-panel" : interactionGate ? ".prototype-interaction-panel, .prototype-contract-missing" : approvalReadiness.code === "PROTOTYPE_ARTIFACT_REQUIRED" ? ".prototype-artifact-missing" : ".prototype-visual-evidence";
  const gateLabel = approvalReadiness.status === "ready" ? "查看版本与批准" : interactionGate ? "查看交互验收" : approvalReadiness.code === "PROTOTYPE_ARTIFACT_REQUIRED" ? "查看制品缺口" : "查看视觉评审";

  useEffect(() => {
    if (focusApproval) { handoffRef.current?.scrollIntoView?.({ block: "start" }); handoffRef.current?.focus({ preventScroll: true }); }
  }, [focusApproval]);

  function openGateEvidence() {
    const target = contentRef.current?.querySelector<HTMLElement>(gateTarget);
    if (!target) return;
    openWorkbenchDisclosure(target.closest("[data-workbench-disclosure]"));
    requestAnimationFrame(() => {
      if (!target.isConnected) return;
      target.tabIndex = -1;
      target.scrollIntoView?.({ block: "start" });
      target.focus({ preventScroll: true });
    });
  }

  useEffect(() => {
    setSelectedPageId(prototype?.brief?.pageMap[0]?.id || "");
  }, [activeVersion, prototype?.generatedAt]);

  useEffect(() => {
    setRuntimeReady(false); setIsRunningInteractions(false); setRuntimeStatus("");
    setRuntimeResults(Object.fromEntries((currentValidation?.results || []).map((result) => [result.interactionId, result])));
    setRuntimeChecks(currentValidation?.checks || { viewports: [] });
  }, [activeVersion, prototype?.generatedAt]);

  useEffect(() => {
    function receiveRuntimeMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const message = event.data as { source?: string; type?: string; result?: PrototypeInteractionResult; results?: PrototypeInteractionResult[]; evidence?: PrototypeInteractionResult[]; quality?: { viewport: "desktop" | "mobile" | "tablet"; width: number; height: number; overflow: boolean; brokenImages: number }; checks?: { viewports: Array<{ viewport: "desktop" | "mobile" | "tablet"; width: number; height: number; overflow: boolean; brokenImages: number; interactionIds?: string[] }> } };
      if (message.source !== "specpilot-runtime") return;
      if (message.type === "ready") { setRuntimeReady(true); setRuntimeStatus("原型运行时已就绪"); }
      if (message.type === "ready" && message.quality) setRuntimeChecks((current) => ({ viewports: [...current.viewports.filter((item) => item.viewport !== message.quality!.viewport), message.quality!] }));
      if (message.type === "interaction-result" && message.result) setRuntimeResults((items) => ({ ...items, [message.result!.interactionId]: message.result! }));
      if (message.type === "suite-complete" && message.results && artifact && !isHistoricalPreview) {
        const checks = message.checks || runtimeChecks;
        setIsRunningInteractions(false);
        setRuntimeResults(Object.fromEntries(message.results.map((result) => [result.interactionId, result])));
        setRuntimeChecks(checks);
        void validatePrototypeInteractions(project.id, artifact.version || 1, message.results, checks, message.evidence)
          .then((updated) => { onUpdated(updated); onActivityChanged(); const readiness = prototypeApprovalReadiness(updated); setRuntimeStatus(updated.prototypeValidation?.passed ? readiness.status === "ready" ? "核心交互验收通过，可以批准当前原型。" : `核心交互验收通过；${readiness.reason}。` : "交互验收存在失败项，请修改原型后重新验证。"); })
          .catch((error) => setRuntimeStatus(error instanceof Error ? error.message : "交互验收结果保存失败"));
      }
    }
    window.addEventListener("message", receiveRuntimeMessage);
    return () => window.removeEventListener("message", receiveRuntimeMessage);
  }, [artifact?.version, isHistoricalPreview, project.id, onUpdated, runtimeChecks]);

  function runInteractions() {
    if (isHistoricalPreview || !runtimeReady || !interactionsToRun.length || !iframeRef.current?.contentWindow) return;
    setIsRunningInteractions(true); setRuntimeStatus("正在执行核心交互验收…"); setRuntimeResults(Object.fromEntries((currentValidation?.results || []).filter((result) => !pendingInteractionIds.includes(result.interactionId)).map((result) => [result.interactionId, result])));
    iframeRef.current.contentWindow.postMessage({ source: "specpilot-host", type: "run-suite", interactions: interactionsToRun, allViewports: true }, "*");
  }

  if (!artifact) return <div ref={contentRef}>
    <div className="artifact-title"><div><span className="label">原型预览</span><h2>尚未生成原型</h2><p>原型生成完成后，可在这里预览和验收。</p></div></div>
    <div className="prototype-artifact-missing"><strong>{generationActive ? "原型正在生成" : "还没有可预览的原型"}</strong><p>{generationActive ? "生成完成后，这里会自动出现可运行原型；当前版本不会被覆盖。" : "先确认本次原型的页面基座、视觉规则和素材，再开始生成。"}</p>{!generationActive && onOpenPreparation && <WorkbenchButton type="button" className="primary-button" onClick={onOpenPreparation}><LayoutTemplate size={14} />进入原型生成准备<ArrowRight size={14} /></WorkbenchButton>}</div>
  </div>;

  if (isHistoricalPreview && !activeArtifact) {
    return <div ref={contentRef}>
      <div className="artifact-title">
        <div>
          <span className="label">历史原型 · v{focusedVersion}（当前最新 v{latestVersion}）</span>
          <h2>{artifact.title || `${project.type}原型`}</h2>
          <p>{versionsLoaded ? `未找到原型 v${focusedVersion} 的历史文件记录。` : `正在加载原型 v${focusedVersion}…`}</p>
        </div>
        <Flex className="prototype-title-actions">
          {onSelectVersion && <WorkbenchButton type="button" className="ghost-button" onClick={() => onSelectVersion(undefined)}>回到当前版本 v{latestVersion}</WorkbenchButton>}
        </Flex>
      </div>
      <div className="prototype-artifact-missing" role="status">
        <strong>{versionsLoaded ? `未找到原型 v${focusedVersion}` : `正在读取原型 v${focusedVersion}`}</strong>
        <p>{versionsLoaded ? "该历史版本未保留完整快照，可切换回当前版本或下方历史记录中的其他版本。" : "正在从版本历史中载入该版本的原型文件，不会用当前版本替代。"}</p>
      </div>
      <DeliverableReviewPanel projectId={project.id} artifact={artifact} focusedVersion={focusedVersion} onSelectVersion={onSelectVersion} approvalBlockedReason={approvalBlockedReason} approvalNotice={approvalNotice} onActivityChanged={onActivityChanged} onApprove={() => approveDeliverable(project.id, artifact.id, artifact.version || 1).then(updated => { onUpdated(updated); onActivityChanged(); })} onUpdated={onUpdated} />
    </div>;
  }

  return <div ref={contentRef}>
    {entry ? <div className="prototype-artifact prototype-artifact-compact">
      <Flex className="prototype-toolbar prototype-toolbar-unified" align="center" justify="space-between" wrap gap={8}>
        <Flex className="prototype-toolbar-title" align="center" gap={8}>
          <span className="prototype-version-pill">{isHistoricalPreview ? `历史原型 · v${activeVersion}（当前最新 v${latestVersion}）` : `当前原型 · v${activeVersion}`}</span>
          <h2 className="prototype-compact-title">{activeArtifact?.title || `${project.type}原型`}</h2>
          <small className="prototype-file-count">{prototype!.files.length} 个文件</small>
        </Flex>
        <Flex className="prototype-toolbar-actions" align="center" gap={6} wrap>
          <WorkbenchViewport label="原型预览尺寸" value={viewport} onChange={setViewport} devices={["desktop", "tablet", "mobile"]} />
          {isHistoricalPreview && onSelectVersion && <WorkbenchButton type="button" className="ghost-button" onClick={() => onSelectVersion(undefined)}>回到当前版本 v{latestVersion}</WorkbenchButton>}
          <a href={prototypeArtifactFileUrl(project.id, prototype!.entryPath, "inline", previewVersionParam)} target="_blank" rel="noreferrer">新窗口打开</a>
          <a href={prototypeArtifactFileUrl(project.id, prototype!.entryPath, "download", previewVersionParam)} download={prototype!.entryPath}><Download size={13} />下载原型</a>
          <WorkbenchButton type="button" className="ghost-button prototype-workbench-open" onClick={() => { setRuntimeReady(false); setWorkbenchOpen(true); }}><LayoutTemplate size={14} />放大查看</WorkbenchButton>
        </Flex>
      </Flex>
      <Flex justify="center" className={`prototype-runtime viewport-${viewport}`}><iframe ref={workbenchOpen ? undefined : iframeRef} title={`${project.name}可运行原型${isHistoricalPreview ? ` v${activeVersion}` : ""}`} src={prototypeArtifactFileUrl(project.id, prototype!.entryPath, "runtime", previewVersionParam)} sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads" /></Flex>
      <WorkbenchDisclosure className="prototype-inspection-details" summary={<><strong>交互检查与原型文件</strong><span>{currentValidation?.passed ? `${interactions.length} 项交互已通过` : `${interactions.length} 项交互待检查`}</span><ChevronRight size={14} /></>}>
      {prototype!.contractVersion === 1 ? <section className="prototype-interaction-panel"><Flex className="prototype-interaction-head"><div><strong>核心交互验收</strong><span>{interactions.length} 条原型契约（含 {interactions.filter((interaction) => interaction.journey).length} 条完整流程） · 绑定 v{activeVersion}{pendingInteractionIds.length ? ` · ${pendingInteractionIds.length} 条待重验` : ""}</span><small>{isHistoricalPreview ? `正在查看历史版本 v${activeVersion}；切回当前版本 v${latestVersion} 后可运行交互验收。` : "仅验证原型交互；真实接口、权限与数据持久化由实施验收验证。"}</small></div><WorkbenchButton type="button" className="primary-button" disabled={isHistoricalPreview || !runtimeReady || isRunningInteractions || interactionsToRun.length === 0} onClick={runInteractions}><Play size={14} />{isRunningInteractions ? "正在验收…" : pendingInteractionIds.length ? `重验受影响交互（${pendingInteractionIds.length}）` : "运行全部交互"}</WorkbenchButton></Flex><div className="prototype-interaction-list">{interactions.map((interaction) => { const result = runtimeResults[interaction.id]; return <div key={interaction.id}><span className={`interaction-state ${result?.status || (isRunningInteractions ? "running" : "pending")}`}>{result?.status === "passed" ? <Check size={12} /> : result?.status === "failed" ? <X size={12} /> : <Play size={11} />}</span><div><strong>{interaction.label}</strong><p>{interaction.description}</p><small>{result?.message || `${interaction.steps.length} 个操作步骤 · 等待验收`}</small></div></div>; })}</div>{prototype?.brief?.version === 2 && <div className="prototype-coverage-matrix"><Flex className="prototype-coverage-heading"><strong>Brief 覆盖矩阵</strong><span className={coverage?.passed ? "passed" : "pending"}>{coverage?.passed ? "完整覆盖" : "待补证据"}</span></Flex><div className="prototype-coverage-grid"><section><strong>核心要求</strong>{prototype.brief.interactionRequirements.map((requirement) => { const item = coverage?.requirements.find((entry) => entry.requirementId === requirement.id); const mapped = interactions.filter((interaction) => interaction.requirementIds?.includes(requirement.id)).map((interaction) => interaction.id); return <div key={requirement.id}><span className={item?.passed ? "passed" : "pending"}>{item?.passed ? <Check size={11} /> : <CircleHelp size={11} />}</span><p><b>{requirement.label}</b><small>{item?.message || (mapped.length ? `已映射 ${mapped.join("、")}，等待浏览器证据` : "缺少对应交互场景")}</small></p></div>; })}</section><section><strong>目标视口</strong>{prototype.brief.viewports.map((viewport) => { const item = coverage?.viewports.find((entry) => entry.viewport === viewport.id); return <div key={viewport.id}><span className={item?.passed ? "passed" : "pending"}>{item?.passed ? <Check size={11} /> : <CircleHelp size={11} />}</span><p><b>{viewport.id} · {viewport.width}×{viewport.height}</b><small>{item?.message || "等待交互与布局证据"}</small></p></div>; })}</section></div></div>}{runtimeStatus && <p className={currentValidation?.passed ? "prototype-runtime-status passed" : "prototype-runtime-status"} role="status">{runtimeStatus}</p>}</section> : <div className="prototype-contract-missing"><strong>这个历史版本缺少交互验收契约</strong><p>页面仍可直接操作；提交修改要求生成新版本后，Agent 会同时提供可自动执行的核心交互清单。</p></div>}
      <div className="prototype-file-list"><strong>制品文件</strong>{prototype!.files.map((file) => <a key={file.path} href={prototypeArtifactFileUrl(project.id, file.path, "download", previewVersionParam)} download={file.path}><Code2 size={13} /><span>{file.path}</span><small>{file.mimeType}</small><Download size={12} /></a>)}</div></WorkbenchDisclosure>
    </div> : <>
      <div className="artifact-title"><div><span className="label">{isHistoricalPreview ? `历史原型 · v${activeVersion}（当前最新 v${latestVersion}）` : `当前原型 · v${activeVersion}`}</span><h2>{activeArtifact?.title || `${project.type}原型`}</h2><p>当前历史版本只有原型结构说明，没有可运行文件。</p></div>{isHistoricalPreview && onSelectVersion && <Flex className="prototype-title-actions"><WorkbenchButton type="button" className="ghost-button" onClick={() => onSelectVersion(undefined)}>回到当前版本 v{latestVersion}</WorkbenchButton></Flex>}</div>
      <div className="prototype-artifact-missing"><strong>这个版本没有真实原型文件</strong><p>旧项目只保存了文字结构，系统不会再用固定页面冒充原型。提交修改要求或重新生成交付物后，可获得可运行 HTML 制品。</p>{activeArtifact?.lines.length ? <ul>{activeArtifact.lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}</div>
    </>}
    <section ref={handoffRef} tabIndex={-1} className="prototype-handoff" aria-label="原型批准与实施基准">
      <div className="prototype-handoff-status"><span className="label">实施基准</span><strong>{approved ? `已批准 v${latestVersion}` : approvalReadiness.status === "ready" ? `v${latestVersion} 待批准` : "验收待完成"}</strong><p>{approvalReadiness.status === "not-ready" ? approvalReadiness.reason : approvalNotice || (approved ? currentFrozenTasks.length ? `当前版本已冻结至 ${currentFrozenTasks.length} 个关联任务` : "当前批准版本尚未冻结到实施任务" : "当前版本已通过批准门禁")}</p></div>
      {taskDialog?.projectId === project.id && taskDialog.version === latestVersion && approved && !isHistoricalPreview && onGenerateTasks &&
        <DeliveryCapabilitiesDialog initial={projectDeliveryProfile(project).capabilities} uiMode="required" busy={handoffBusy}
          onCancel={() => setTaskDialog(undefined)}
          onConfirm={capabilities => { setTaskDialog(undefined); onGenerateTasks(taskDialog.version, capabilities); }} />}
      <Flex className="prototype-handoff-actions"><WorkbenchButton type="button" className="ghost-button" onClick={openGateEvidence}><ClipboardList size={14} />{gateLabel}</WorkbenchButton>{approved && !isHistoricalPreview && (onGenerateTasks || onOpenImplementation) && <WorkbenchButton type="button" className="primary-button" disabled={handoffBusy} onClick={onGenerateTasks ? () => setTaskDialog({ projectId: project.id, version: latestVersion }) : onOpenImplementation}><ArrowRight size={14} />{onGenerateTasks ? "生成开发任务" : "查看实施任务"}</WorkbenchButton>}{frozenTasks.length > 0 && <WorkbenchButton type="button" className="ghost-button" onClick={() => onOpenFrozen((currentFrozenTasks[0] || frozenTasks[0]).id)}><GitBranch size={14} />查看冻结版本 v{(currentFrozenTasks[0] || frozenTasks[0]).sourcePrototypeVersion}</WorkbenchButton>}</Flex>
      {frozenTasks.some(task => task.sourcePrototypeVersion !== latestVersion) && <p className="prototype-handoff-warning">关联任务仍保留旧版原型快照，当前版本的修改不会覆盖这些快照。</p>}
    </section>
    {prototype?.generationContext && <Flex className="prototype-generation-summary" aria-label="当前原型生成上下文"><strong>本版本采用</strong>{prototype.generationContext.visualMode && <span>构图 · {prototypeVisualModeLabel(prototype.generationContext.visualMode)}</span>}{prototype.generationContext.starter && <span>样板 · {prototype.generationContext.starter.label}</span>}{prototype.generationContext.designSystem && <span>设计体系 · {prototype.generationContext.designSystem.label}</span>}{prototype.generationContext.assetPacks.map((item) => <span key={item.id}>资源包 · {item.label}</span>)}{prototype.generationContext.request && <small>补充要求：{prototype.generationContext.request}</small>}</Flex>}
    {!isHistoricalPreview && artifact && prototype?.variants?.length ? <PrototypeVariantPanel projectId={project.id} artifact={prototype} variants={prototype.variants} onUpdated={onUpdated} /> : null}
    {prototype?.brief && <PrototypeBriefPanel brief={prototype.brief} />}
    <WorkbenchDisclosure className="prototype-visual-evidence prototype-review-details" summary={<><strong>视觉评审与定向修复</strong><span>{prototype?.visualReviewPending ? "待视觉评审" : prototype?.visualReview ? "查看评审结果" : "尚无评审结果"}</span><ChevronRight size={14} /></>}>{prototype?.visualReview && <PrototypeVisualReviewPanel review={prototype.visualReview} brief={prototype.brief} />}
    {!isHistoricalPreview && artifact && entry ? <DeferredPanel label="正在加载原型修复面板…"><LazyPrototypeRepairPanel key={`${project.id}:${artifact.version}`} projectId={project.id} artifact={artifact} onUpdated={updated => { onUpdated(updated); onActivityChanged(); }} /></DeferredPanel> : null}</WorkbenchDisclosure>
    {!isHistoricalPreview && artifact && project.role !== "acceptance-fixture" && <PrototypeStarterPublishAction projectId={project.id} artifact={artifact} />}
    {artifact && <DeliverableReviewPanel projectId={project.id} artifact={artifact} focusedVersion={focusedVersion} onSelectVersion={onSelectVersion} approvalBlockedReason={approvalBlockedReason} approvalNotice={approvalNotice} onActivityChanged={onActivityChanged} onApprove={() => approveDeliverable(project.id, artifact.id, artifact.version || 1).then(updated => { onUpdated(updated); onActivityChanged(); })} onUpdated={onUpdated} />}
    {workbenchOpen && entry && <PrototypeWorkbench project={project} artifact={activeArtifact} prototype={prototype!} previewVersion={previewVersionParam} iframeRef={iframeRef} selectedPageId={selectedPageId} viewport={viewport} runtimeReady={runtimeReady} isRunningInteractions={isRunningInteractions} runtimeResults={runtimeResults} runtimeStatus={runtimeStatus} interactions={interactions} onClose={() => { setRuntimeReady(false); setWorkbenchOpen(false); }} onPageChange={(pageId) => { setRuntimeReady(false); setSelectedPageId(pageId); }} onViewportChange={setViewport} onRunInteractions={runInteractions} />}
  </div>;
}

export function PrototypeVariantPanel({ projectId, artifact, variants, onUpdated }: { projectId: string; artifact: PrototypeArtifactData; variants: PrototypeArtifactVariant[]; onUpdated: (deliverable: Deliverable) => void }) {
  const [busyId, setBusyId] = useState("");
  const selectedId = artifact.selectedVariantId;
  const selectedVariant = selectedId ? variants.find((variant) => variant.id === selectedId) : undefined;
  const current = { id: "current", label: "当前采用方案", visualMode: selectedVariant?.visualMode || artifact.generationContext?.visualMode || "auto", artifact };
  const candidates = variants.filter((variant) => variant.id !== selectedId).map((variant) => ({ id: variant.id, label: variant.label, visualMode: variant.visualMode, artifact: variant }));
  async function choose(variantId: string) {
    setBusyId(variantId);
    try { onUpdated(await selectPrototypeVariant(projectId, variantId)); } finally { setBusyId(""); }
  }
  const cards = [current, ...candidates];
  return <section className="prototype-variant-panel" aria-label="原型候选方案"><Flex className="prototype-variant-heading"><div><span className="label">Prototype directions</span><strong>候选方案对比</strong><small>同一份项目 Brief 生成的不同视觉构图，可先比较再交给前端 Agent。</small></div><span>{cards.length} 个方案</span></Flex><div className="prototype-variant-grid">{cards.map((card) => { const screenshot = card.artifact.visualReview?.screenshots.find((shot) => shot.viewport === "desktop") || card.artifact.visualReview?.screenshots[0]; const isCurrent = card.id === "current"; return <article className={`prototype-variant-card${isCurrent ? " current" : ""}`} key={card.id}>{screenshot ? <img src={screenshot.dataUrl} alt={`${card.label}预览`} /> : <div className="prototype-variant-placeholder"><LayoutTemplate size={20} /><span>等待视觉截图</span></div>}<div><strong>{card.label}</strong><small>{prototypeVisualModeLabel(card.visualMode as NonNullable<PrototypeGenerationInput["visualMode"]>)}</small></div>{card.artifact.visualReview && <em className={card.artifact.visualReview.overall}>{card.artifact.visualReview.overall === "passed" ? "评审通过" : card.artifact.visualReview.overall === "failed" ? "需要修复" : "需要关注"}</em>}{isCurrent ? <span className="prototype-variant-selected">当前采用</span> : <WorkbenchButton type="button" className="ghost-button" disabled={Boolean(busyId)} onClick={() => void choose(card.id)}>{busyId === card.id ? "采用中…" : "采用此方案"}</WorkbenchButton>}</article>; })}</div></section>;
}

export function PrototypeWorkbench({ project, artifact, prototype, previewVersion, iframeRef, selectedPageId, viewport, runtimeReady, isRunningInteractions, runtimeResults, runtimeStatus, interactions, onClose, onPageChange, onViewportChange, onRunInteractions }: { project: Project; artifact?: Deliverable; prototype: PrototypeArtifactData; previewVersion?: number; iframeRef: { current: HTMLIFrameElement | null }; selectedPageId: string; viewport: "desktop" | "tablet" | "mobile"; runtimeReady: boolean; isRunningInteractions: boolean; runtimeResults: Record<string, PrototypeInteractionResult>; runtimeStatus: string; interactions: NonNullable<PrototypeArtifactData["interactions"]>; onClose: () => void; onPageChange: (pageId: string) => void; onViewportChange: (viewport: "desktop" | "tablet" | "mobile") => void; onRunInteractions: () => void }) {
  const briefPages = prototype.brief?.pageMap || [];
  const pages = briefPages.some((page) => page.route.replace(/^\//, "") === prototype.entryPath) ? briefPages : [{ id: "entry", title: "原型入口", purpose: "交互验收和页面跳转的起点", route: prototype.entryPath }, ...briefPages];
  const selectedPage = pages.find((page) => page.id === selectedPageId) || pages[0];
  const pagePath = (route: string) => {
    const normalized = route.replace(/^\//, "");
    const candidates = [route, normalized, `${normalized}.html`, `${normalized}/index.html`, `${normalized.replaceAll("/", "-")}.html`];
    return candidates.find((candidate) => prototype.files.some((file) => file.path === candidate));
  };
  const selectedPath = pagePath(selectedPage.route) || prototype.entryPath;
  const prototypeUrl = prototypeArtifactFileUrl(project.id, selectedPath, "runtime", previewVersion);
  const review = prototype.visualReview;
  const reviewLabels: Record<PrototypeVisualReview["overall"], string> = { passed: "评审通过", attention: "需要关注", failed: "需要修复" };
  const reviewTone = review?.overall || "attention";
  const entryPage = pages.find((page) => pagePath(page.route) === prototype.entryPath);
  const canRunCurrentPage = selectedPath === prototype.entryPath;
  return <WorkbenchModal wide label="原型工作台" onClose={onClose}>
    <section className="prototype-workbench">
      <Flex component="header" className="prototype-workbench-header"><div><span className="label">Prototype workspace</span><h2>{artifact?.title || `${project.type}原型`} <em>v{artifact?.version || 1}</em></h2><p>先看原型是否符合需求，再进入项目执行。原型和后续实现使用同一份页面与状态上下文。</p></div><Flex className="prototype-workbench-header-actions"><Tag variant="filled" className={`prototype-workbench-status ${reviewTone}`}>{review ? reviewLabels[review.overall] : "等待评审"}</Tag><WorkbenchButton type="button" className="icon-button" aria-label="关闭原型工作台" onClick={onClose}><X size={18} /></WorkbenchButton></Flex></Flex>
      <div className="prototype-workbench-body">
        <aside className="prototype-workbench-pages"><Flex className="prototype-workbench-side-heading"><span>页面地图</span><strong>{pages.length} 个页面</strong></Flex><p>按页面检查主流程和页面之间的关系。</p><nav aria-label="原型页面地图">{pages.map((page, index) => { const path = pagePath(page.route); const active = page.id === selectedPage.id; return <WorkbenchButton type="button" className={active ? "active" : ""} key={`${page.id}-${index}`} onClick={() => onPageChange(page.id)}><span className="prototype-page-index">{String(index + 1).padStart(2, "0")}</span><span><strong>{page.title}</strong><small>{page.route}{path ? "" : " · 说明页"}</small><em>{page.purpose}</em></span>{active && <ChevronRight size={14} />}</WorkbenchButton>; })}</nav><div className="prototype-workbench-side-note"><strong>当前页面</strong><span>{selectedPage.title}</span><small>{selectedPage.primaryAction ? `主操作：${selectedPage.primaryAction}` : "检查页面结构、状态与操作入口"}</small></div></aside>
        <Flex component="main" vertical className="prototype-workbench-canvas"><Flex className="prototype-workbench-canvas-toolbar"><div><span className="label">实时预览</span><strong>{selectedPage.title}</strong><small>{selectedPath} · {prototype.files.length} 个文件</small></div><div className="prototype-viewport-controls"><WorkbenchViewport label="原型预览尺寸" value={viewport} onChange={onViewportChange} devices={["desktop", "tablet", "mobile"]} /><a href={prototypeUrl} target="_blank" rel="noreferrer">新窗口 <ArrowRight size={12} /></a></div></Flex><Flex justify="center" className={`prototype-workbench-runtime viewport-${viewport}`}><iframe ref={iframeRef} title={`${selectedPage.title}原型预览`} src={prototypeUrl} sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads" /></Flex><Flex className="prototype-workbench-canvas-footer"><div><strong>交互验收</strong><span>{interactions.length ? `${interactions.length} 条核心交互契约` : "当前版本没有自动验收契约"}</span>{runtimeStatus && <small className={Object.values(runtimeResults).some((result) => result.status === "passed") ? "passed" : ""}>{runtimeStatus}</small>}</div><WorkbenchButton type="button" className="primary-button" disabled={!runtimeReady || isRunningInteractions || interactions.length === 0} onClick={() => canRunCurrentPage ? onRunInteractions() : entryPage && onPageChange(entryPage.id)}><Play size={14} />{isRunningInteractions ? "验收中…" : canRunCurrentPage ? "运行交互验收" : "回到入口验收"}</WorkbenchButton></Flex></Flex>
        <aside className="prototype-workbench-inspector"><WorkbenchSurface className="prototype-inspector-card"><Flex className="prototype-inspector-heading"><span>设计简报</span><strong>生成依据</strong></Flex>{prototype.brief ? <><div className="prototype-inspector-goal"><small>项目目标</small><strong>{prototype.brief.goal}</strong></div><div className="prototype-inspector-meta"><div><small>目标用户</small><span>{prototype.brief.audience.slice(0, 3).join("、") || "未记录"}</span></div><div><small>产品类型</small><span>{prototype.brief.productType}</span></div></div><div className="prototype-inspector-direction"><small>视觉方向</small><p>{prototype.brief.visualDirection.principles.slice(0, 3).join(" · ")}</p><div>{[...prototype.brief.visualDirection.layout, ...prototype.brief.visualDirection.components].slice(0, 5).map((item, index) => <em key={`${item}-${index}`}>{item}</em>)}</div></div></> : <p className="prototype-inspector-empty">当前版本未记录结构化设计简报。</p>}</WorkbenchSurface><WorkbenchSurface className="prototype-inspector-card"><Flex className="prototype-inspector-heading"><span>生成后评审</span><strong className={`prototype-inspector-review ${reviewTone}`}>{review ? reviewLabels[review.overall] : "待生成"}</strong></Flex>{review ? <div className="prototype-inspector-checks">{([['hierarchy', "层级"], ['productFit', "产品匹配"], ['completeness', "完整性"], ['responsive', "响应式"]] as const).map(([id, label]) => <div key={id}><span className={`visual-review-check-dot ${review.checks[id].status}`} /><strong>{label}</strong><small>{review.checks[id].issues[0] || review.checks[id].evidence[0] || "已检查"}</small></div>)}</div> : <p className="prototype-inspector-empty">原型生成后会在这里显示层级、产品匹配、完整性和响应式检查。</p>}{review?.issues.length ? <div className="prototype-inspector-issues"><strong>需要留意</strong>{review.issues.slice(0, 3).map((issue, index) => <span key={`${issue}-${index}`}>· {issue}</span>)}</div> : null}</WorkbenchSurface><WorkbenchSurface className="prototype-inspector-card prototype-inspector-acceptance"><Flex className="prototype-inspector-heading"><span>验收标准</span><strong>{prototype.brief?.acceptanceCriteria.length || 0} 条</strong></Flex>{prototype.brief?.acceptanceCriteria.length ? <ul>{prototype.brief.acceptanceCriteria.slice(0, 5).map((criterion, index) => <li key={`${criterion}-${index}`}>{criterion}</li>)}</ul> : <p className="prototype-inspector-empty">当前版本没有验收标准。</p>}</WorkbenchSurface></aside>
      </div>
    </section>
  </WorkbenchModal>;
}

export function PrototypeBriefPanel({ brief }: { brief: PrototypeBrief }) {
  const snapshot = brief.version === 2 ? brief : undefined;
  return <WorkbenchDisclosure className="prototype-brief-panel" summary={<><span><strong>Prototype Brief{snapshot ? " · 已冻结" : ""}</strong><small>{brief.pageMap.length} 个页面 · {brief.states.length} 个状态 · {brief.acceptanceCriteria.length} 条验收标准</small></span><em>查看生成依据</em></>}>
    <div className="prototype-brief-body">
      <div className="prototype-brief-intro"><span className="label">项目目标</span><strong>{brief.goal}</strong><small>面向：{brief.audience.join("、")}{snapshot ? ` · 快照 ${snapshot.snapshotId}` : ""}</small></div>
      <div className="prototype-brief-columns">
        <section><Flex className="prototype-brief-heading"><strong>页面地图</strong><span>{brief.pageMap.length}</span></Flex>{brief.pageMap.map((page) => <article key={page.id}><strong>{page.title}</strong><small>{page.route} · {page.purpose}</small>{page.primaryAction && <em>主操作：{page.primaryAction}</em>}</article>)}</section>
        <section><Flex className="prototype-brief-heading"><strong>关键状态</strong><span>{brief.states.filter((state) => state.required).length} 必需</span></Flex>{brief.states.map((state) => <article key={state.id}><strong>{state.label}{state.required ? " · 必需" : ""}</strong><small>{state.description}</small></article>)}</section>
      </div>
      {snapshot && <div className="prototype-brief-snapshot">
        <section><Flex className="prototype-brief-heading"><strong>事实与待确认</strong><span>{snapshot.facts.length} / {snapshot.assumptions.length}</span></Flex><p>{snapshot.facts.slice(0, 4).join(" · ")}</p>{snapshot.assumptions.length > 0 && <small>待确认：{snapshot.assumptions.join(" · ")}</small>}</section>
        <section><Flex className="prototype-brief-heading"><strong>资源与视口</strong><span>{snapshot.assetBindings.length} 组素材</span></Flex><p>{snapshot.designSystem.label}{snapshot.designSystem.tokenFiles.length ? ` · ${snapshot.designSystem.tokenFiles.length} 个 token 文件` : " · 项目派生视觉体系"}</p><small>{snapshot.viewports.map((viewport) => `${viewport.id} ${viewport.width}×${viewport.height}`).join(" · ")}</small></section>
      </div>}
      <div className="prototype-brief-direction"><Flex className="prototype-brief-heading"><strong>视觉方向</strong><span>{brief.productType}{brief.macrostructure ? ` · ${brief.macrostructure}` : ""}</span></Flex><p>{brief.visualDirection.principles.join(" · ")}</p><Flex className="prototype-brief-tags">{[...brief.visualDirection.layout, ...brief.visualDirection.components].slice(0, 6).map((item) => <span key={item}>{item}</span>)}</Flex></div>
    </div>
  </WorkbenchDisclosure>;
}

export function PrototypeVisualReviewPanel({ review, brief }: { review: PrototypeVisualReview; brief?: PrototypeBrief }) {
  const checks = [["hierarchy", "视觉层级"], ["productFit", "项目匹配"], ["completeness", "完成度"], ["responsive", "响应式"]] as const;
  const manualConfirmation = visualReviewManualConfirmation(review);
  const listedIssues = manualConfirmation ? [] : review.issues;
  const listedRecommendations = manualConfirmation ? [] : review.recommendations;
  const statusLabel = (status: PrototypeVisualReview["overall"]) => status === "passed" ? "通过" : status === "failed" ? "需修复" : "需关注";
  const statusIcon = (status: PrototypeVisualReview["overall"]) => status === "passed" ? <Check size={12} /> : status === "failed" ? <X size={12} /> : <CircleHelp size={12} />;
  return <WorkbenchDisclosure className="prototype-visual-review-panel" summary={<><span><strong>视觉质量评审</strong><small>{review.providerName} · {new Date(review.checkedAt).toLocaleString("zh-CN")}</small></span><Tag variant="filled" className={`visual-review-status ${review.overall}`}>{statusIcon(review.overall)}{manualConfirmation ? "待人工核对" : statusLabel(review.overall)}</Tag></>}>
    <div className="prototype-visual-review-body">
      <div className="prototype-visual-review-checks">{checks.map(([id, label]) => { const check = review.checks[id]; return <div className={`visual-review-check ${check.status}`} key={id}><span>{statusIcon(check.status)}</span><strong>{label}</strong><em>{statusLabel(check.status)}</em><small>{check.issues[0] || check.evidence[0]}</small></div>; })}</div>
      {review.stateEvidence && review.stateEvidence.expectedCount > 0 && <div className="prototype-visual-review-notes"><div><strong>必需状态截图 · {review.stateEvidence.capturedCount}/{review.stateEvidence.expectedCount}</strong>{review.stateEvidence.missing.length > 0 ? <ul>{review.stateEvidence.missing.slice(0, 16).map((gap) => <li key={`${gap.stateId}-${gap.viewport}`}>{gap.label} · {gap.viewport === "desktop" ? "桌面" : "手机"}：{gap.reason}</li>)}</ul> : <p>已覆盖本次所有适用的必需状态与视口。</p>}</div></div>}
      {manualConfirmation && <div className="prototype-visual-review-notes"><div><strong>待人工核对 · 无具体修复问题</strong><p>{manualConfirmation.reason} 请结合现有截图和运行页面确认；若发现可复现问题，再记录具体位置与现象。</p></div></div>}
      {!manualConfirmation && !review.findings?.length && review.issues.length > 0 && <div className="prototype-visual-review-notes"><div><strong>文字意见尚未定位</strong><p>以下意见没有对应的结构化修复目标，不会自动启动代码修复。请复评补齐受影响位置、证据和可执行建议。</p></div></div>}
      {review.findings?.length ? <section className="prototype-visual-review-findings"><Flex className="prototype-visual-review-findings-heading"><strong>可执行问题</strong><span>{review.findings.length} 条 · 优先处理高严重度</span></Flex><div className="prototype-visual-review-finding-list">{review.findings.slice(0, 8).map((finding) => { const requirements = brief?.version === 2 ? brief.interactionRequirements.filter((item) => finding.requirementIds?.includes(item.id)).map((item) => item.label) : []; const modules = brief?.version === 2 ? brief.modules.filter((item) => finding.moduleIds?.includes(item.id)).map((item) => item.title) : []; return <article key={finding.id} className={`visual-review-finding severity-${finding.severity}`}><header><strong>{finding.issue}</strong><em>{finding.severity}{finding.viewport ? ` · ${finding.viewport}` : ""}</em></header>{finding.target && <code>{finding.target}</code>}{requirements.length + modules.length > 0 && <div className="prototype-finding-scope">{requirements.map((label) => <span key={`requirement-${label}`}>要求 · {label}</span>)}{modules.map((label) => <span key={`module-${label}`}>模块 · {label}</span>)}</div>}<p><b>证据</b>{finding.evidence}</p>{finding.recommendation && <p><b>修复</b>{finding.recommendation}</p>}{finding.suggestedFilePaths?.length ? <div className="prototype-finding-action"><b>建议修改文件</b><div>{finding.suggestedFilePaths.map((path) => <code key={path}>{path}</code>)}</div></div> : <div className="prototype-finding-action muted"><b>建议修改文件</b><span>尚未定位到文件，不自动猜测</span></div>}{finding.verificationCommands?.length ? <div className="prototype-finding-action"><b>修复后验证</b><div>{finding.verificationCommands.map((command) => <code key={command}>{command}</code>)}</div></div> : <div className="prototype-finding-action muted"><b>修复后验证</b><span>尚未定位到验证命令</span></div>}</article>; })}</div></section> : null}
      {(listedIssues.length > 0 || listedRecommendations.length > 0) && <div className="prototype-visual-review-notes">{listedIssues.length > 0 && <div><strong>发现的问题</strong><ul>{listedIssues.slice(0, 4).map((issue) => <li key={issue}>{issue}</li>)}</ul></div>}{listedRecommendations.length > 0 && <div><strong>修复建议</strong><ul>{listedRecommendations.slice(0, 4).map((recommendation) => <li key={recommendation}>{recommendation}</li>)}</ul></div>}</div>}
      {review.screenshots.length > 0 && <div className="prototype-visual-review-evidence"><div><strong>评审截图</strong><span>桌面与手机视口</span></div><div className="prototype-visual-review-shots">{review.screenshots.map((shot) => <figure key={`${shot.viewport}-${shot.width}x${shot.height}`}><img src={shot.dataUrl} alt={`${shot.viewport === "desktop" ? "桌面" : "手机"}原型评审截图`} /><figcaption>{shot.viewport === "desktop" ? "桌面" : "手机"} · {shot.width}×{shot.height}</figcaption></figure>)}</div></div>}
      {review.stateScreenshots?.length ? <div className="prototype-visual-review-evidence prototype-visual-review-state-evidence"><div><strong>交互状态证据</strong><span>{review.stateScreenshots.length} 张 · 来自已执行场景</span></div><div className="prototype-visual-review-shots">{review.stateScreenshots.map((shot) => <figure key={`${shot.viewport}-${shot.stateId}-${shot.interactionId}`}><img src={shot.dataUrl} alt={`${shot.viewport === "desktop" ? "桌面" : "手机"} ${shot.label}状态截图`} /><figcaption>{shot.label} · {shot.viewport === "desktop" ? "桌面" : "手机"} · {shot.width}×{shot.height}</figcaption></figure>)}</div></div> : null}
    </div>
  </WorkbenchDisclosure>;
}

export function PrototypeStarterPublishAction({ projectId, artifact }: { projectId: string; artifact: Deliverable }) {
  const [readiness, setReadiness] = useState<{ status: "ready" | "not-ready"; reason?: string } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; void getPrototypeStarterReadiness(projectId).then((result) => { if (active) setReadiness(result); }).catch(() => { if (active) setReadiness({ status: "not-ready", reason: "当前原型尚未达到发布条件" }); }); return () => { active = false; }; }, [projectId, artifact.version, artifact.prototypeValidation?.checkedAt, artifact.status]);
  async function publish() { setBusy(true); setStatus(""); try { const starter = await createPrototypeStarter(projectId); setStatus(`已创建「${starter.name}」草稿；请到模板资源页审阅并发布。`); } catch (error) { setStatus(error instanceof Error ? error.message : "创建原型样板失败"); } finally { setBusy(false); } }
  return <section className="prototype-starter-publish"><div><strong>将此原型沉淀为可复用样板</strong><span>{readiness?.status === "ready" ? "已批准并通过交互验收，可创建样板草稿。" : readiness?.reason || "正在检查发布条件…"}</span>{status && <small role="status">{status}</small>}</div><WorkbenchButton type="button" className="ghost-button" disabled={busy || readiness?.status !== "ready"} onClick={() => void publish()}>{busy ? "正在创建…" : "创建样板草稿"}</WorkbenchButton></section>;
}

export function DocumentBody({ id, lines }: { id: Deliverable["id"]; lines: string[] }) {
  if (isMarkdownDocumentId(id)) return <MarkdownContent text={proposalMarkdown(lines)} />;
  const sections = documentSections(lines);
  if (sections) return <div className="document-sections">{sections.map((section) => <section key={section.title}><h3>{section.title}</h3><MarkdownContent text={section.items.join("\n\n")} /></section>)}</div>;
  return <div className="text-lines">{lines.map((line, index) => <div key={`${line}-${index}`}><span>{String(index + 1).padStart(2, "0")}</span><p>{line}</p></div>)}</div>;
}

function DocumentReaderHeader({ heading, meta, actions }: { heading: ReactNode; meta: ReactNode; actions: ReactNode }) {
  return <Flex component="header" className="proposal-reader-head" align="center" justify="space-between" gap={12} wrap>
    <div className="proposal-reader-name">
      {heading}
      <Flex className="proposal-reader-meta" align="center" gap={4} wrap>{meta}</Flex>
    </div>
    <Flex className="proposal-reader-actions" align="center" gap={4} wrap>{actions}</Flex>
  </Flex>;
}

export function PendingProposalReader() {
  return <div className="text-artifact proposal-reader">
    <DocumentReaderHeader heading={<h1>项目方案</h1>} meta="尚无已保存版本" actions={<>
      <Button type="text" disabled icon={<Pencil size={14} aria-hidden />}>编辑内容</Button>
      <Button type="text" disabled icon={<Download size={14} aria-hidden />}>下载 .md</Button>
    </>} />
  </div>;
}

export function TextArtifact({ projectId, title, artifact, proposal: proposalStage = false, focusedVersion, onActivityChanged, onSave, onApprove, onUpdated }: { projectId: string; title: string; artifact: Deliverable; proposal?: boolean; focusedVersion?: number; onActivityChanged: () => void; onSave: (input: { title: string; lines: string[] }) => void; onApprove: () => void; onUpdated: (deliverable: Deliverable) => void }) {
  const kind = documentKind(artifact, proposalStage);
  const version = artifact.version || 1;
  const downloadUrl = isMarkdownDocumentId(artifact.id) ? deliverableMarkdownFileUrl(projectId, artifact.id, version) : undefined;
  const markdown = kind ? proposalMarkdown(artifact.lines) : "";
  const titleBlock = /^(?:[ \t]*\r?\n)*(?: {0,3}#[ \t]+[^\n]+|[^\n]+\r?\n {0,3}=+[ \t]*)(?=\r?\n|$)/u.exec(markdown)?.[0];
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(artifact.title);
  const [draftLines, setDraftLines] = useState(() => kind ? markdown : artifact.lines.join("\n"));
  useEffect(() => { setDraftTitle(artifact.title); setDraftLines(kind ? markdown : artifact.lines.join("\n")); setEditing(false); }, [projectId, artifact.id, artifact.version, kind]);
  function save() {
    if (!draftTitle.trim() || !draftLines.trim()) return;
    const lines = kind ? [draftLines] : draftLines.split("\n").map(line => line.trim()).filter(Boolean);
    onSave({ title: draftTitle.trim(), lines });
    setEditing(false);
  }
  const statusText = deliverableStatusLabel(artifact.status);
  const statusTone = artifact.status === "approved" ? "success" : artifact.status === "changes-requested" ? "error" : artifact.status === "review" ? "warning" : "default";
  return <div className={kind ? "text-artifact proposal-reader" : "text-artifact"}>
    {kind ? <DocumentReaderHeader heading={titleBlock ? <MarkdownContent text={titleBlock} /> : <h1>{artifact.title || title}</h1>}
      meta={<>
          <span>{title}</span>
          <span aria-hidden="true"> · </span>
          <span>v{version}{artifact.restoredFromVersion ? ` · 恢复自 v${artifact.restoredFromVersion}` : ""}</span>
          <span aria-hidden="true"> · </span>
          <Tag variant="filled" color={statusTone} className="proposal-status-tag">{statusText}</Tag>
      </>} actions={<>
        <Button type="text" icon={<Pencil size={14} aria-hidden />} onClick={() => setEditing(value => !value)}>{editing ? "取消编辑" : "编辑内容"}</Button>
        {!editing && kind && downloadUrl && <MarkdownFileDownload key={downloadUrl} url={downloadUrl} kind={kind} version={version}
          markdown={markdown} expectedDigest={artifact.markdownFile?.sha256} />}
      </>} /> : <Flex className="artifact-toolbar artifact-toolbar-sticky" align="center" justify="space-between" gap={8} wrap>
      <Flex align="center" gap={8} wrap>
        <h2 className="artifact-toolbar-name">{artifact.title || title}</h2>
        <span className="label">v{version}</span>
        <Tag variant="filled" color={statusTone} className="proposal-status-tag">{statusText}</Tag>
      </Flex>
      <WorkbenchButton type="button" className="ghost-button" onClick={() => setEditing((value) => !value)}>{editing ? "取消编辑" : "编辑内容"}</WorkbenchButton>
    </Flex>}
    {artifact.reviewReason && <div className="deliverable-return-notice"><strong>本版本已退回</strong><span>{artifact.reviewReason}</span></div>}
    {editing ? <div className="artifact-editor">
      <label>标题<WorkbenchInput aria-label="交付物标题" value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} /></label>
      <label>{kind ? "正文（Markdown）" : "内容（每行一条）"}<WorkbenchTextArea aria-label="交付物内容" value={draftLines} onChange={(event) => setDraftLines(event.target.value)} /></label>
      <WorkbenchButton type="button" className="primary-button" onClick={save}>保存新版本</WorkbenchButton>
    </div> : kind ? <article className="proposal-reader-body">
      <MarkdownContent text={markdown.slice(titleBlock?.length ?? 0)} />
    </article> : <>
      <p>内容已保存到项目状态，可编辑并生成新版本。</p>
      <DocumentBody id={artifact.id} lines={artifact.lines} />
    </>}
    {!proposalStage && <DeliverableReviewPanel projectId={projectId} artifact={artifact} focusedVersion={focusedVersion} onActivityChanged={onActivityChanged} onApprove={onApprove} onUpdated={onUpdated} />}
  </div>;
}

function taskPackageVerificationGaps(lines: string[]) {
  return lines.map((line, index) => {
    const verification = line.split("｜").find((part) => part.trim().startsWith("验证："));
    return !verification || /待定位|待补充|待确认/.test(verification) ? { index, line } : undefined;
  }).filter((item): item is { index: number; line: string } => Boolean(item));
}

function replaceTaskVerification(line: string, value: string) {
  const parts = line.split("｜");
  const verificationIndex = parts.findIndex((part) => part.trim().startsWith("验证："));
  if (verificationIndex === -1) return `${line.trim()}｜验证：${value.trim()}`;
  parts[verificationIndex] = `验证：${value.trim()}`;
  return parts.join("｜");
}

export function TaskPackageArtifact({ projectId, artifact, prototype, requiresPrototype = false, hasUi = true, isBusy = false, executionPaused = false, onRebuild, focusedVersion, onActivityChanged, onSave, onApprove, onUpdated, onCreateTasks }: { projectId: string; artifact: Deliverable; prototype?: Deliverable; requiresPrototype?: boolean; hasUi?: boolean; isBusy?: boolean; executionPaused?: boolean; onRebuild?: () => void; focusedVersion?: number; onActivityChanged: () => void; onSave: (input: { title: string; lines: string[] }) => void; onApprove: () => void; onUpdated: (deliverable: Deliverable) => void; onCreateTasks: (implementationTarget: ImplementationTarget) => void }) {
  const [implementationTarget, setImplementationTarget] = useState<ImplementationTarget>(hasUi ? artifact.implementationTarget || "auto" : "auto");
  const [verificationDrafts, setVerificationDrafts] = useState<Record<number, string>>({});
  useEffect(() => { setImplementationTarget(hasUi ? artifact.implementationTarget || "auto" : "auto"); }, [artifact.version, artifact.implementationTarget, hasUi]);
  const executionLabel = executionPaused ? "验收样本已暂停" : artifact.executionStatus === "completed" ? "实施任务已完成，验证已通过" : artifact.executionStatus === "awaiting-review" ? "实施任务已完成，等待文件审阅或验证" : artifact.executionStatus === "running" ? "Agent 执行中" : artifact.executionStatus === "queued" ? "已加入执行队列" : artifact.executionStatus === "blocked" ? "存在失败或中断任务" : "尚未创建任务";
  const linkedCount = artifact.linkedTaskIds?.length || 0;
  const verificationGaps = taskPackageVerificationGaps(artifact.lines);
  const verificationRequirements = artifact.verificationRequirements || parseTaskVerificationRequirements(artifact.lines, artifact.acceptanceEvidenceMatrix);
  useEffect(() => {
    setVerificationDrafts(Object.fromEntries(verificationGaps.map(({ index, line }) => [index, line.split("｜").find((part) => part.trim().startsWith("验证："))?.replace(/^\s*验证：\s*/, "") || ""])));
  }, [artifact.version, artifact.lines]);
  const prototypeReady = !prototype ? !requiresPrototype : (prototype.status === "approved" && Boolean(prototype.artifact));
  const ownershipStale = Boolean(artifact.acceptancePlan && JSON.stringify(artifact.acceptancePlan.taskBindings.map(item => item.criterion)) !== JSON.stringify(artifact.lines));
  const launchDisabled = executionPaused || isBusy || ownershipStale || artifact.status !== "approved" || !prototypeReady;
  const launchHint = executionPaused ? "这是历史验收样本，已暂停创建或执行新的实施任务。" : artifact.status !== "approved" ? "先批准当前任务包版本，再创建真实 Agent 任务。" : requiresPrototype && !prototype ? "请先生成界面原型，验收并批准后即可创建实施任务。" : !prototype ? "任务会依据项目范围、技术方案和真实验证要求执行，无需页面原型。" : prototype.status !== "approved" ? "先批准当前原型版本，再把它交给 Agent 实现。" : !prototype.artifact ? "当前原型缺少真实 HTML 制品，请重新生成原型。" : "任务会携带批准原型、来源版本、验收标准和项目素材进入执行中心。";
  return <><TextArtifact projectId={projectId} title="Agent 任务包" artifact={artifact} focusedVersion={focusedVersion} onActivityChanged={onActivityChanged} onSave={onSave} onApprove={onApprove} onUpdated={onUpdated} /><div className="task-package-launch">{ownershipStale && <div className="task-package-verification-note" role="status"><strong>任务内容已变化，需要重新确认验收归属</strong><span>旧的需求映射和验证证据不再沿用。重建只更新任务包，其他交付物与历史版本保留。</span>{onRebuild && <WorkbenchButton type="button" className="ghost-button" disabled={isBusy} onClick={onRebuild}>重新规划任务包</WorkbenchButton>}</div>}{verificationRequirements.length > 0 && <section className="task-package-verification-contract" aria-label="结构化验证要求"><div><strong>验证契约</strong><span>平台已从每条任务的验证段提取证据类型；不会替任务虚构命令。</span></div><div className="task-package-verification-contract-list">{verificationRequirements.map((requirement) => <article className={requirement.status === "missing" ? "missing" : "specified"} key={requirement.taskIndex}><header><strong>T{String(requirement.taskIndex + 1).padStart(2, "0")}</strong><span>{requirement.evidenceKinds.map(acceptanceEvidenceLabel).join("、") || "未识别类型"}</span><em>{requirement.status === "missing" ? "待补齐" : "已指定"}</em></header><p>{requirement.instruction || "任务行没有提供具体验证要求"}</p>{requirement.command && <code>命令：{requirement.command}</code>}{requirement.checks?.length ? <small>检查：{requirement.checks.join("；")}</small> : null}</article>)}</div></section>}{verificationGaps.length > 0 && <div className="task-package-verification-note" role="status"><strong>{verificationGaps.length} 项验证要求待补齐</strong><span>任务可以继续审阅，也可以直接补齐具体的测试命令、页面检查或 API 检查。</span>{verificationGaps.slice(0, 3).map((item) => <div className="task-package-verification-edit" key={item.index}><label htmlFor={`task-verification-${item.index}`}>T{String(item.index + 1).padStart(2, "0")} 验证要求</label><div><WorkbenchInput id={`task-verification-${item.index}`} value={verificationDrafts[item.index] || ""} onChange={(event) => setVerificationDrafts((current) => ({ ...current, [item.index]: event.target.value }))} placeholder="例如：pnpm test --filter core 或浏览器/API 检查" /><WorkbenchButton type="button" className="ghost-button" disabled={!verificationDrafts[item.index]?.trim()} onClick={() => onSave({ title: artifact.title, lines: artifact.lines.map((line, index) => index === item.index ? replaceTaskVerification(line, verificationDrafts[item.index]) : line) })}>保存</WorkbenchButton></div></div>)}{verificationGaps.length > 3 && <small>还有 {verificationGaps.length - 3} 项，请使用“编辑内容”统一补齐。</small>}</div>}<Flex className="task-package-launch-main"><div><span className={`execution-status status-${artifact.executionStatus || "idle"}`}>{executionLabel}</span><strong>{linkedCount > 0 ? `已关联 ${linkedCount} 个真实任务` : `当前版本包含 ${artifact.lines.length} 个可执行任务`}</strong><p>{launchHint}</p></div><Flex className="task-package-launch-actions">{linkedCount > 0 ? <span>目标技术栈 · {implementationTargetLabel(artifact.implementationTarget)}</span> : hasUi ? <label>目标前端技术栈<WorkbenchSelect aria-label="目标前端技术栈" value={implementationTarget} disabled={executionPaused} onChange={(event) => setImplementationTarget(event.target.value as ImplementationTarget)}><option value="auto">按技术方案与工作区判断</option><option value="html">HTML / CSS / JavaScript</option><option value="react">React</option><option value="next">Next.js</option><option value="vue">Vue</option></WorkbenchSelect></label> : <span>技术方案与工作区决定实现方式</span>}<WorkbenchButton type="button" className="primary-button" disabled={launchDisabled} onClick={() => onCreateTasks(hasUi ? implementationTarget : "auto")}><Bot size={15} />{executionPaused ? "验收样本已暂停" : linkedCount > 0 ? "打开关联任务" : "创建真实任务"}</WorkbenchButton></Flex></Flex></div></>;
}

export function DeliverableReviewPanel({ projectId, artifact, proposal = false, showProposalRecords = true, focusedVersion, onHistoryViewChange, onCloseHistory, onSelectVersion, approvalBlockedReason, approvalNotice, onActivityChanged, onApprove, onUpdated }: { projectId: string; artifact: Deliverable; proposal?: boolean; showProposalRecords?: boolean; focusedVersion?: number; onHistoryViewChange?: (open: boolean) => void; onCloseHistory?: () => void; onSelectVersion?: (version?: number) => void; approvalBlockedReason?: string; approvalNotice?: string; onActivityChanged: () => void; onApprove?: () => void | Promise<void>; onUpdated: (deliverable: Deliverable) => void }) {
  const [versions, setVersions] = useState<Deliverable[]>([]);
  async function approve() {
    if (isBusy || approvalBlockedReason || !onApprove) return;
    setIsBusy(true); setStatus("");
    try { await onApprove(); }
    catch (error) { setStatus(error instanceof Error ? error.message : "批准失败，请重试"); }
    finally { setIsBusy(false); }
  }
  const [comments, setComments] = useState<DeliverableComment[]>([]);
  const [comparison, setComparison] = useState<DeliverableVersionComparison | null>(null);
  const [documentView, setDocumentView] = useState<DocumentComparisonView | null>(null);
  const documentVersion = isMarkdownDocumentId(artifact.id);
  const [preview, setPreview] = useState<Deliverable | null>(null);
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setDocumentView(null);
    setPreview(null);
    setVersions([]);
    Promise.all([getDeliverableVersions(projectId, artifact.id), getDeliverableComments(projectId, artifact.id)])
      .then(([versionResult, commentResult]) => { if (active) { setVersions(versionResult.versions); setComments(commentResult.comments); setComparison(null); } })
      .catch((error) => { if (active) setStatus(error instanceof Error ? error.message : "交付物审阅信息读取失败"); });
    return () => { active = false; };
  }, [projectId, artifact.id, artifact.version, artifact.status]);

  useEffect(() => {
    if (!focusedVersion || focusedVersion === (artifact.version || 1) || !versions.some((version) => (version.version || 1) === focusedVersion) || comparison?.fromVersion === focusedVersion) return;
    if (documentVersion) setPreview(versions.find(v => (v.version || 1) === focusedVersion) || null);
    else void compare(focusedVersion);
  }, [focusedVersion, versions, artifact.version]);

  async function compare(version: number) {
    if (documentVersion) {
      const previous = versions.find(v => (v.version || 1) === version);
      if (previous) setDocumentView({ previous, current: artifact });
      return;
    }
    setIsBusy(true); setStatus("");
    try { setComparison(await compareDeliverableVersions(projectId, artifact.id, version, artifact.version || 1)); }
    catch (error) { setStatus(error instanceof Error ? error.message : "版本比较失败"); }
    finally { setIsBusy(false); }
  }

  async function restore(version: number) {
    if (!await confirmWorkbenchAction(`采用 v${version} 的内容创建 v${(artifact.version || 1) + 1}？当前 v${artifact.version || 1} 仍可在历史记录中查看。`)) return;
    setIsBusy(true); setStatus("");
    try { const result = await restoreDeliverableVersion(projectId, artifact.id, version, artifact.version || 1); setVersions(result.versions); setComparison(null); onUpdated(result.deliverable); setStatus(`当前为 v${result.deliverable.version}，内容来自 v${version}。`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "版本恢复失败"); }
    finally { setIsBusy(false); }
  }

  async function submitComment() {
    const body = comment.trim(); if (!body) return;
    setIsBusy(true); setStatus("");
    try { const created = await addDeliverableComment(projectId, artifact.id, body); setComments((items) => [...items, created]); setComment(""); setStatus("评论已记录"); onActivityChanged(); }
    catch (error) { setStatus(error instanceof Error ? error.message : "评论保存失败"); }
    finally { setIsBusy(false); }
  }

  async function returnForChanges() {
    const value = comment.trim(); if (!value) return;
    setIsBusy(true); setStatus("");
    try { const updated = await requestDeliverableChanges(projectId, artifact.id, value); onUpdated(updated); setComment(""); setStatus("已退回当前版本"); onActivityChanged(); }
    catch (error) { setStatus(error instanceof Error ? error.message : "退回失败"); }
    finally { setIsBusy(false); }
  }

  const approvalLabel = artifact.id === "task" ? "批准进入实施" : artifact.id === "prototype" ? "批准当前版本" : "确认文档版本";
  const approvalMeaning = artifact.id === "task" ? "确认任务包后才可创建真实 Agent 任务；也可在左侧项目对话完成。" : artifact.id === "prototype" ? "确认当前原型作为实施基准；也可在左侧项目对话完成。" : "仅表示你已确认当前文档版本；内容正确性仍需人工审阅，完整交付时会检查状态。";
  const versionRows = <>
    {versions.map(version => {
      const number = version.version || 1;
      const current = number === (artifact.version || 1);
      const focused = number === focusedVersion;
      // Older Bridges did not record restore provenance. Content equality is the only fact we can show.
      const equalEarlier = documentVersion && current && !version.restoredFromVersion
        ? versions.find(v => (v.version || 1) < number && v.title === version.title && v.lines.join("\n") === version.lines.join("\n"))
        : undefined;
      const origin = version.restoredFromVersion ? `恢复自 v${version.restoredFromVersion}`
        : equalEarlier ? `正文与 v${equalEarlier.version || 1} 相同` : "";
      return <div key={number} className={`deliverable-version-row${current ? " current" : ""}${focused ? " focused" : ""}`}>
        <div>{documentVersion && !current ? <Button type="link" size="small" onClick={() => setPreview(version)} aria-label={`查看 v${number}`}>v{number}</Button> : <strong>v{number}{current ? " · 当前" : ""}</strong>}
          {origin && <small>{origin}</small>}
          <small>{deliverableStatusLabel(version.status)}{version.updatedAt ? ` · ${new Date(version.updatedAt).toLocaleString("zh-CN")}` : ""}</small>
        </div>
        {!current ? <div>
          {onSelectVersion && <WorkbenchButton type="button" disabled={isBusy || focused} onClick={() => onSelectVersion(number)}>{focused ? "预览中" : "预览"}</WorkbenchButton>}
          <WorkbenchButton type="button" disabled={isBusy} onClick={() => void compare(number)}>对比</WorkbenchButton>
          <WorkbenchButton type="button" disabled={isBusy} onClick={() => void restore(number)}><RotateCcw size={12} />{documentVersion ? "用此版作为当前版本" : "用此版恢复"}</WorkbenchButton>
        </div> : focusedVersion !== undefined && focusedVersion !== number && onSelectVersion
          ? <div><WorkbenchButton type="button" disabled={isBusy} onClick={() => onSelectVersion(undefined)}>预览当前</WorkbenchButton></div> : null}
      </div>;
    })}
  </>;
  const historyViewOpen = Boolean(preview || documentView);
  useEffect(() => {
    onHistoryViewChange?.(historyViewOpen);
    return () => { if (historyViewOpen) onHistoryViewChange?.(false); };
  }, [onHistoryViewChange, historyViewOpen]);

  const historyOverlays = <>
    {preview && <Drawer title={`${preview.title} · v${preview.version || 1}`} open onClose={() => { setPreview(null); onCloseHistory?.(); }} size="min(46rem, 100vw)" destroyOnHidden>
      <MarkdownContent text={proposalMarkdown(preview.lines)} />
    </Drawer>}
    {documentView && <DocumentVersionComparison view={documentView} onClose={() => setDocumentView(null)} />}
    {comparison && !documentVersion && <div className="deliverable-comparison"><strong>v{comparison.fromVersion} → v{comparison.toVersion} · {comparison.summary}</strong><pre>{comparison.diff}</pre></div>}
  </>;
  const commentRows = comments.map((item) => <div key={item.id}><strong>v{item.version}</strong><p>{item.body}</p><small>{new Date(item.createdAt).toLocaleString("zh-CN")}</small></div>);
  if (proposal) return <>
    {showProposalRecords && <section className="deliverable-review-panel proposal-history" aria-label="方案记录">
      <section aria-label="方案版本"><strong>方案版本</strong>{versionRows}</section>
      {comments.length > 0 && <section aria-label="评审记录"><strong>评审记录</strong><div className="deliverable-comments">{commentRows}</div></section>}
    </section>}
    {historyOverlays}
    {status && <p className="deliverable-review-status" role="status">{status}</p>}
  </>;
  return <section className="deliverable-review-panel"><Flex className="deliverable-review-head"><div><span className="label">版本与评审</span><strong>当前 v{artifact.version || 1} · {deliverableStatusLabel(artifact.status)}</strong><small className="approval-meaning">{approvalMeaning}</small></div>{artifact.status !== "approved" && <div className="deliverable-approve-action">{(approvalBlockedReason || approvalNotice) && <small className={approvalBlockedReason ? "blocked" : "attention"}>{approvalBlockedReason || approvalNotice}</small>}<WorkbenchButton type="button" className="primary-button" disabled={isBusy || Boolean(approvalBlockedReason)} onClick={() => void approve()}>{approvalLabel}</WorkbenchButton></div>}</Flex><div className="deliverable-review-grid"><WorkbenchSurface className="deliverable-version-panel"><Flex className="panel-heading"><strong>版本记录</strong><span>{versions.length} 个版本</span></Flex>{versionRows}{historyOverlays}</WorkbenchSurface><WorkbenchSurface className="deliverable-comment-panel"><Flex className="panel-heading"><strong>评审记录</strong><span>{comments.length} 条</span></Flex><div className="deliverable-comments">{comments.length === 0 ? <span>还没有评论。</span> : commentRows}</div><div className="deliverable-review-composer"><WorkbenchTextArea aria-label={`${artifact.title}评审意见`} value={comment} onChange={(event) => setComment(event.target.value)} placeholder="写下评审意见或修改要求…" /><div><WorkbenchButton type="button" disabled={isBusy || !comment.trim()} onClick={() => void submitComment()}>添加评论</WorkbenchButton><WorkbenchButton type="button" className="danger" disabled={isBusy || !comment.trim()} onClick={() => void returnForChanges()}>退回修改</WorkbenchButton></div></div></WorkbenchSurface></div>{status && <p className="deliverable-review-status" role="status">{status}</p>}</section>;
}

export function EmptyArtifact({ title }: { title: string }) {
  return <div className="empty-artifact"><span className="label">交付物</span><h2>{title}</h2><p>这个交付物还没有生成。请先回到需求对话并确认项目方向。</p></div>;
}
