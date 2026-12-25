import { WorkbenchButton, WorkbenchDisclosure, WorkbenchSelect, WorkbenchSurface } from "./antd-controls";
import { Play } from "lucide-react";
import { useState } from "react";
import { projectHasUi, projectNeedsImplementation, projectNeedsPrototype, projectWantsProposal } from "../../../src/domain/project/delivery-profile";
import { prototypeApprovalReadiness } from "../../../src/domain/project/prototypeReviewPolicy";
import type { Deliverable, ImplementationTarget, Project, ProjectAcceptanceAudit, ProjectImplementationMode } from "../../../src/domain/project/types";
import type { DeliveryTab } from "./SettingsAndProjectsPages";
import type { AgentConversationFocus } from "./AgentCenterPage";

export function ProjectDecisionCard({ acceptanceAudit, onStartImplementation, project, deliverables, isBusy, onOpen, onApprove, onCreateTasks, onOpenAgent }: { acceptanceAudit?: ProjectAcceptanceAudit; onStartImplementation: (target: ImplementationTarget, mode: ProjectImplementationMode) => void; project: Project; deliverables: Deliverable[]; isBusy: boolean; onOpen: (target: DeliveryTab) => void; onApprove: (id: Deliverable["id"]) => void; onCreateTasks: (target: ImplementationTarget) => void; onOpenAgent: (focus?: AgentConversationFocus) => void }) {
  const prototype = deliverables.find((item) => item.id === "prototype");
  const task = deliverables.find((item) => item.id === "task");
  const readiness = prototypeApprovalReadiness(prototype);
  const hasUi = projectHasUi(project);
  const needsPrototype = projectNeedsPrototype(project);
  const needsImplementation = projectNeedsImplementation(project);
  const started = Boolean(task?.linkedTaskIds?.length);
  const paused = project.role === "acceptance-fixture";
  const taskNeedsReview = Boolean(task && ["review", "changes-requested"].includes(task.status || "draft") || acceptanceAudit?.versionDrift?.taskPackageAction === "review");
  let title = "先查看生成结果";
  let detail = "原型和任务包生成后，这里会提示需要你确认的下一步。";
  let primaryLabel = "查看项目文档";
  let primaryAction = () => onOpen("prd");
  let secondaryLabel = "";
  let secondaryAction: () => void = () => undefined;
  if (paused) {
    title = "验收样本已暂停";
    detail = "保留历史结果供核对，当前项目不再创建实施任务。";
    primaryLabel = needsPrototype ? "查看原型" : "查看方案";
    primaryAction = () => onOpen(needsPrototype ? "prototype" : "technical");
  } else if (!needsImplementation && !needsPrototype) {
    title = "本次只整理方案";
    detail = projectWantsProposal(project) ? "先判断推荐方向和第一步是否合适，需要时再展开详细设计。" : "审阅需求与技术方案即可；后续目标由你决定，本次不创建实施任务。";
    primaryLabel = "查看方案";
    primaryAction = () => onOpen(projectWantsProposal(project) ? "prd" : "technical");
  } else if (!needsImplementation) {
    title = !prototype?.artifact ? "原型还缺少可运行页面" : readiness.status !== "ready" ? "先验收可运行原型" : prototype.status === "approved" ? "原型已确认" : `确认原型 v${prototype.version || 1}`;
    detail = !prototype?.artifact ? "先补齐可运行原型，本次不进入实施。" : readiness.status !== "ready" ? readiness.reason || "检查交互与视觉质量后确认原型。" : "本次只确认原型；可继续在对话中修改，无需进入实施。";
    primaryLabel = "查看原型";
    primaryAction = () => onOpen("prototype");
    if (prototype?.artifact && readiness.status === "ready" && prototype.status !== "approved") { secondaryLabel = "确认当前原型"; secondaryAction = () => onApprove("prototype"); }
  } else if (needsImplementation && taskNeedsReview) {
    title = `审阅实施任务包 v${task?.version || 1}`;
    detail = "当前任务包需要重新审阅；先检查任务和验收要求，再确认是否进入实施。";
    primaryLabel = "审阅 Agent 任务包";
    primaryAction = () => onOpen("task");
  } else if (started) {
    title = task?.executionStatus === "completed" ? "实施任务已完成" : task?.executionStatus === "awaiting-review" ? "实施结果待验证" : "实施任务已创建";
    detail = `已关联 ${task?.linkedTaskIds?.length || 0} 项实施任务。`;
    primaryLabel = task?.executionStatus === "completed" || task?.executionStatus === "awaiting-review" ? "查看关联任务" : "查看执行进度";
    primaryAction = () => onOpenAgent({ tab: "tasks", taskId: task?.linkedTaskIds?.[0] });
  } else if (!hasUi && task?.status === "approved") {
    title = `确认实施任务包 v${task.version || 1}`;
    detail = "检查模块、公共调用接口和测试范围；确认后创建实施任务。";
    primaryLabel = "查看任务包"; primaryAction = () => onOpen("task"); secondaryLabel = "创建实施任务"; secondaryAction = () => onCreateTasks("auto");
  } else if (!hasUi && task?.lines.length) {
    title = "方案已生成，检查实施任务";
    detail = "确认代码调用接口、生命周期和测试范围后进入实施。";
    primaryLabel = "查看任务包"; primaryAction = () => onOpen("task"); secondaryLabel = "确认任务包"; secondaryAction = () => onApprove("task");
  } else if (prototype && !prototype.artifact) {
    title = "原型还缺少可运行页面"; detail = "先补齐原型制品，再确认实施基准。"; primaryLabel = "查看原型缺口"; primaryAction = () => onOpen("prototype");
  } else if (prototype?.artifact && readiness.status !== "ready") {
    title = "先验收可运行原型"; detail = readiness.reason || "原型还需完成交互与视觉验收。"; primaryLabel = "查看原型与验收"; primaryAction = () => onOpen("prototype");
  } else if (prototype?.artifact && prototype.status !== "approved") {
    title = `确认原型 v${prototype.version || 1}`; detail = "先在右侧查看运行效果；确认后，这个版本才可作为实施基准。"; primaryLabel = "查看原型"; primaryAction = () => onOpen("prototype"); secondaryLabel = "确认当前原型"; secondaryAction = () => onApprove("prototype");
  } else if (task?.lines.length && task.status !== "approved") {
    title = `确认实施任务包 v${task.version || 1}`; detail = `包含 ${task.lines.length} 项任务。先阅读任务与验收要求；确认后才可创建真实 Agent 任务，不会立即执行。`; primaryLabel = "查看任务包"; primaryAction = () => onOpen("task"); secondaryLabel = "批准进入实施"; secondaryAction = () => onApprove("task");
  } else if (task?.lines.length && task.status === "approved") {
    title = "实施任务已确认"; detail = `任务包 v${task.version || 1} 已批准；创建 ${task.lines.length} 项真实任务后可在执行中心继续。`; primaryLabel = "查看任务包"; primaryAction = () => onOpen("task"); secondaryLabel = "创建实施任务"; secondaryAction = () => onCreateTasks("auto");
  } else if (prototype?.artifact) {
    title = "原型已确认，等待任务包"; detail = "当前还没有可执行任务包；可在项目对话补充要求并更新成果。"; primaryLabel = "查看原型"; primaryAction = () => onOpen("prototype");
  }
  const decisionLabel = secondaryLabel ? "当前需要你决定" : started || paused ? "当前状态" : "建议下一步";
  const showImplementationOptions = needsImplementation && !started && !paused && !taskNeedsReview && Boolean(task?.lines.length) && (!needsPrototype || Boolean(prototype?.artifact));
  return <WorkbenchSurface className="conversation-decision-card" aria-label="项目下一步">
    <div className="conversation-decision-summary"><span className="label">{decisionLabel}</span><strong>{title}</strong><p>{detail}</p></div>
    <div className="conversation-decision-actions"><WorkbenchButton type="button" className="primary-button" onClick={primaryAction}>{primaryLabel}</WorkbenchButton>{secondaryLabel && <WorkbenchButton type="button" className="ghost-button" disabled={isBusy} onClick={secondaryAction}>{isBusy ? "处理中…" : secondaryLabel}</WorkbenchButton>}</div>
    {showImplementationOptions && <ConversationImplementationOptions hasUi={hasUi} initialTarget={task?.implementationTarget || "auto"} isBusy={isBusy} onStart={onStartImplementation} />}
  </WorkbenchSurface>;
}

function ConversationImplementationOptions({ hasUi, initialTarget, isBusy, onStart }: { hasUi: boolean; initialTarget: ImplementationTarget; isBusy: boolean; onStart: (target: ImplementationTarget, mode: ProjectImplementationMode) => void }) {
  const [target, setTarget] = useState<ImplementationTarget>(initialTarget);
  const [mode, setMode] = useState<ProjectImplementationMode>("explore");
  return <WorkbenchDisclosure className="conversation-implementation-options" summary={<>其他实施方式</>}>
    <div>
      <label>执行模式<WorkbenchSelect aria-label="项目执行模式" value={mode} disabled={isBusy} onChange={(event) => setMode(event.target.value as ProjectImplementationMode)}><option value="explore">探索执行 · 先审阅任务</option><option value="delivery">正式交付 · 通过门禁后自动执行</option></WorkbenchSelect></label>
      {hasUi && <label>项目技术目标<WorkbenchSelect aria-label="完整项目技术目标" value={target} disabled={isBusy} onChange={(event) => setTarget(event.target.value as ImplementationTarget)}><option value="auto">由 Agent 按项目判断</option><option value="html">HTML / CSS / JavaScript</option><option value="react">React</option><option value="next">Next.js</option><option value="vue">Vue</option></WorkbenchSelect></label>}
      <p>{mode === "explore" ? "仅创建待审阅任务，不自动执行；当前原型与任务包的批准状态保持不变。" : "通过原型、任务包和工作区门禁后自动执行；缺少批准时会提示先完成确认。"}</p>
      <WorkbenchButton type="button" className="ghost-button" disabled={isBusy} onClick={() => onStart(hasUi ? target : "auto", mode)}><Play size={14} />{isBusy ? "正在启动…" : mode === "delivery" ? "启动正式交付" : "探索创建待审阅任务"}</WorkbenchButton>
    </div>
  </WorkbenchDisclosure>;
}
