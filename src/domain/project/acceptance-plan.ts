import { z } from "zod";
import { projectDeliveryProfile, projectNeedsPrototype, projectOutcome } from "./delivery-profile";
import type { AcceptanceEvidenceKind, AcceptanceEvidenceMatrixItem, DeliveryAcceptancePlan, DeliveryRequirementSource, Project, PrototypeBrief } from "./types";

const id = z.string().trim().min(1).max(80);
const reason = z.string().trim().min(8).max(500);
export const acceptanceEvidenceKindSchema = z.enum(["test", "build", "lint", "typecheck", "page", "browser", "api", "database"]);
export function allowedImplementationEvidence(project: Pick<Project, "analysis">) {
  const { capabilities } = projectDeliveryProfile(project);
  return acceptanceEvidenceKindSchema.options.filter(kind => {
    if (kind === "api") return capabilities.includes("http-api");
    if (kind === "page" || kind === "browser") return capabilities.includes("ui");
    return true;
  });
}

export const plannedAcceptanceSchema = z.object({
  assignments: z.array(z.object({
    sourceId: id,
    prototypeRequirementIds: z.array(id).max(16),
    prototypeExclusionReason: reason.optional(),
    implementation: z.array(z.object({ taskId: id, evidenceKinds: z.array(acceptanceEvidenceKindSchema).min(1).max(8) }).strict()).max(64),
    implementationDeferredReason: reason.optional()
  }).strict()).max(512),
  prototypeRequirements: z.array(z.object({ id, label: z.string().trim().min(1).max(300), proof: z.enum(["operation", "primary-journey"]).optional() }).strict()).max(16),
  journeyRequirementIds: z.array(id).max(12),
  journeyExclusionReason: reason.optional()
}).strict();
export const deliveryAcceptancePlanSchema = plannedAcceptanceSchema.extend({
  sources: z.array(z.object({ id, origin: z.enum(["scope", "core-loop"]), label: z.string().min(1), required: z.boolean() }).strict()).max(512),
  taskBindings: z.array(z.object({ taskId: id, criterion: z.string().min(1) }).strict()).max(64)
}).strict();
type PlannedAcceptance = z.infer<typeof plannedAcceptanceSchema>;

/** Stable positions, not keyword matching or deduplication. Explicit out: scope stays visible. */
export function deliveryRequirementSources(project: Project): DeliveryRequirementSource[] {
  return [
    ...project.scope.map((label, index) => ({ id: `scope-${index + 1}`, origin: "scope" as const, label, required: !/^\s*out\s*:/i.test(label) })),
    ...project.analysis.coreLoop.flatMap((item, index) => item.split(/→|->|=>|⇒/).map((label, step) => ({ id: `core-${index + 1}-${step + 1}`, origin: "core-loop" as const, label: label.trim(), required: true })).filter(source => source.label))
  ];
}

export function plannedTaskId(line: string) {
  return /^(T\d{2})\s/u.exec(line)?.[1];
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
function same(left: unknown, right: unknown) { return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right)); }
function duplicate(values: string[]) { return new Set(values).size !== values.length; }

type JourneyOwnershipInput = Pick<PlannedAcceptance, "prototypeRequirements" | "journeyRequirementIds"> & {
  assignments: Array<Pick<PlannedAcceptance["assignments"][number], "sourceId" | "prototypeRequirementIds">>;
};

/** Describes declared ownership gaps without selecting or changing any mapping. */
export function primaryJourneyOwnershipGaps(plan: JourneyOwnershipInput) {
  const operationIds = new Set(plan.prototypeRequirements.filter(item => item.proof !== "primary-journey").map(item => item.id));
  const route = plan.journeyRequirementIds.filter(id => operationIds.has(id));
  return plan.prototypeRequirements.filter(item => item.proof === "primary-journey").flatMap(proof => {
    const owners = plan.assignments.filter(item => item.prototypeRequirementIds.includes(proof.id));
    return owners.filter(owner => route.length < 2 || !plan.journeyRequirementIds.every(id => owner.prototypeRequirementIds.includes(id))).map(owner => ({
      proofId: proof.id,
      sourceId: owner.sourceId,
      currentRequirementIds: [...owner.prototypeRequirementIds],
      orderedOperationIds: [...route],
      missingOperationIds: route.filter(id => !owner.prototypeRequirementIds.includes(id))
    }));
  });
}

/** Also accepts a partially invalid planning envelope for the sole correction. */
export function planningJourneyOwnershipGaps(candidate: unknown) {
  const ownershipSchema = plannedAcceptanceSchema.pick({ prototypeRequirements: true, journeyRequirementIds: true }).extend({
    assignments: z.array(plannedAcceptanceSchema.shape.assignments.element.pick({ sourceId: true, prototypeRequirementIds: true }).strip()).max(512)
  }).strip();
  const plan = candidate && typeof candidate === "object" ? (candidate as { acceptancePlan?: unknown }).acceptancePlan : undefined;
  const parsed = ownershipSchema.safeParse(plan);
  return parsed.success ? primaryJourneyOwnershipGaps(parsed.data) : [];
}

/** Structural coverage only: applicability still needs review against the real input. */
export function acceptancePlanIssues(project: Project, plan: PlannedAcceptance, taskLines: string[]): string[] {
  const issues: string[] = [];
  const sources = deliveryRequirementSources(project);
  if (sources.length > 512) issues.push("源需求超过512项，请有界拆分项目；需求未截断");
  const required = sources.filter(source => source.required);
  const ids = plan.assignments.map(item => item.sourceId);
  if (duplicate(ids)) issues.push("验收归属包含重复源需求");
  for (const source of required) if (!ids.includes(source.id)) issues.push(`源需求缺少验收归属：${source.id} ${source.label}`);
  for (const sourceId of ids) if (!required.some(source => source.id === sourceId)) issues.push(`归属引用未知或排除范围的源需求：${sourceId}`);
  const prototypeIds = plan.prototypeRequirements.map(item => item.id);
  const primaryJourneyProofIds = plan.prototypeRequirements.filter(item => item.proof === "primary-journey").map(item => item.id);
  if (duplicate(prototypeIds)) issues.push("原型需求ID重复");
  if (taskLines.length > 64) issues.push("实施任务超过64项，请有界拆分；任务未截断");
  const taskIds = taskLines.map(plannedTaskId);
  if (taskIds.some(taskId => !taskId) || duplicate(taskIds.filter((taskId): taskId is string => Boolean(taskId)))) issues.push("实施任务缺少唯一T01编号");
  const needsPrototype = projectNeedsPrototype(project);
  const delivery = projectOutcome(project) === "delivery";
  const allowedEvidence = allowedImplementationEvidence(project);
  if (!needsPrototype && (prototypeIds.length || plan.journeyRequirementIds.length)) issues.push("当前目标不包含原型验收");
  if (!delivery && taskLines.length) issues.push("当前目标不包含实施任务");
  if (needsPrototype && !prototypeIds.length) issues.push("原型目标缺少交互要求");
  for (const item of plan.assignments) {
    const prefix = item.sourceId;
    const targets = item.prototypeRequirementIds;
    if (duplicate(targets) || targets.some(target => !prototypeIds.includes(target))) issues.push(`${prefix} 原型映射重复或不存在`);
    if (targets.length ? !needsPrototype || Boolean(item.prototypeExclusionReason) : !item.prototypeExclusionReason) issues.push(`${prefix} 须明确原型映射或不适用原因，二者互斥`);
    if (duplicate(item.implementation.map(target => target.taskId))) issues.push(`${prefix} 实施任务映射重复`);
    if (delivery ? !item.implementation.length || Boolean(item.implementationDeferredReason) : item.implementation.length || !item.implementationDeferredReason) issues.push(`${prefix} 实施目标须有任务，非实施目标须明确延期原因`);
    for (const target of item.implementation) {
      if (!taskIds.includes(target.taskId)) issues.push(`${prefix} 引用不存在的实施任务 ${target.taskId}`);
      if (duplicate(target.evidenceKinds) || !target.evidenceKinds.includes("test")) issues.push(`${prefix} 实施证据须包含test且不重复`);
      if (target.evidenceKinds.some(kind => !allowedEvidence.includes(kind))) issues.push(`${prefix} 实施证据与项目能力冲突`);
    }
  }
  for (const prototypeId of prototypeIds) if (!plan.assignments.some(item => item.prototypeRequirementIds.includes(prototypeId))) issues.push(`原型要求没有源需求：${prototypeId}`);
  for (const taskId of taskIds) if (taskId && !plan.assignments.some(item => item.implementation.some(target => target.taskId === taskId))) issues.push(`实施任务没有源需求：${taskId}`);
  const journey = plan.journeyRequirementIds;
  if (duplicate(journey) || journey.some(target => !prototypeIds.includes(target))) issues.push("主流程包含重复或不存在的原型要求");
  if (primaryJourneyProofIds.length) {
    if (journey.length < 2 || plan.journeyExclusionReason) issues.push(`流程级证明 ${primaryJourneyProofIds.join("、")} 必须依附至少两个操作级要求组成的连续主流程`);
    if (journey.some(id => primaryJourneyProofIds.includes(id))) issues.push(`流程级证明 ${primaryJourneyProofIds.join("、")} 不能作为单个操作检查点加入主流程顺序`);
    for (const proofId of primaryJourneyProofIds) {
      const owners = plan.assignments.filter(item => item.prototypeRequirementIds.includes(proofId));
      if (!owners.length) issues.push(`流程级证明 ${proofId} 没有源需求归属，必须与同一源归属中的完整操作级主路径共同绑定`);
    }
    for (const gap of primaryJourneyOwnershipGaps(plan)) {
      const source = required.find(item => item.id === gap.sourceId);
      issues.push(`${gap.sourceId}${source ? `「${source.label}」` : ""} 流程级证明 ${gap.proofId} 必须与同一源归属中的完整操作级主路径共同绑定；当前=[${gap.currentRequirementIds.join(",")}]，有序操作主路径=[${gap.orderedOperationIds.join(",")}]，缺少操作=[${gap.missingOperationIds.join(",")}]${gap.orderedOperationIds.length < 2 ? "；操作级主路径少于两项" : ""}`);
    }
  }
  if (needsPrototype && prototypeIds.length > 1 && journey.length < 2 && !plan.journeyExclusionReason) issues.push("多交互原型须选择至少两个有序主流程检查点，或明确无连续主流程的原因；独立交互仍须验收");
  if (journey.length === 1) issues.push("主流程须包含至少两个交互要求");
  if (journey.length && plan.journeyExclusionReason) issues.push("主流程与无主流程原因互斥");
  return issues;
}

export function freezeAcceptancePlan(project: Project, plan: PlannedAcceptance, taskLines: string[]): DeliveryAcceptancePlan {
  const issues = acceptancePlanIssues(project, plan, taskLines);
  if (issues.length) throw new Error(issues.join("；"));
  return structuredClone({ ...plan, sources: deliveryRequirementSources(project), taskBindings: taskLines.map(criterion => ({ taskId: plannedTaskId(criterion)!, criterion })) });
}

export function frozenAcceptancePlanIssues(project: Project, plan: DeliveryAcceptancePlan, taskLines?: string[]) {
  const parsed = deliveryAcceptancePlanSchema.safeParse(plan);
  if (!parsed.success) return ["冻结验收归属协议无效"];
  taskLines ||= parsed.data.taskBindings.map(item => item.criterion);
  const issues = acceptancePlanIssues(project, plan, taskLines);
  if (!same(plan.sources, deliveryRequirementSources(project))) issues.push("源需求已变化，请重新规划验收归属");
  if (!same(plan.taskBindings, taskLines.map(criterion => ({ taskId: plannedTaskId(criterion), criterion })))) issues.push("实施任务正文已变化，请重建任务包及验收归属");
  return issues;
}

export function prototypePlanIssues(brief: PrototypeBrief) {
  const plan = brief.acceptancePlan;
  if (!plan) return [];
  const issues: string[] = [];
  if (brief.version !== 2 || !same(brief.interactionRequirements, plan.prototypeRequirements)) issues.push("冻结原型交互要求与验收归属不一致");
  if (brief.version === 2 && !same(brief.journeyRequirementIds || [], plan.journeyRequirementIds)) issues.push("冻结原型主流程与验收归属不一致");
  if (brief.version === 2 && (brief.journeyCoverage === "required") !== (plan.journeyRequirementIds.length > 1)) issues.push("冻结原型主流程门禁与验收归属不一致");
  return issues;
}

/** Ownership adds obligations to existing task checks; it never replaces richer evidence. */
export function acceptancePlanEvidenceMatrix(plan: DeliveryAcceptancePlan, lines: string[], matrix: AcceptanceEvidenceMatrixItem[] = []): AcceptanceEvidenceMatrixItem[] {
  return lines.map(criterion => {
    const taskId = plannedTaskId(criterion);
    const kinds: AcceptanceEvidenceKind[] = matrix.find(row => row.criterion === criterion)?.evidenceKinds || [];
    return { criterion, evidenceKinds: [...new Set([...kinds, ...plan.assignments.flatMap(item => item.implementation.filter(target => target.taskId === taskId).flatMap(target => target.evidenceKinds))])] };
  });
}

export function taskPlanSourceIds(plan: DeliveryAcceptancePlan, taskId: string) {
  return plan.assignments.filter(item => item.implementation.some(target => target.taskId === taskId)).map(item => item.sourceId);
}

export function acceptanceSourceTraceId(sourceId: string) { return sourceId.replace(/^scope-(\d+)$/, "requirement_$1"); }
