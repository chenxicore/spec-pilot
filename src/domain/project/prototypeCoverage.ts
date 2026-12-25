import type { PrototypeArtifact, PrototypeExpected, PrototypeInteraction, PrototypeInteractionResult, PrototypeValidationChecks, PrototypeValidationCoverage } from "./types";
import { prototypeDependencyIssues } from "./prototypeImpact";
import { prototypePlanIssues } from "./acceptance-plan";

type CoverageArtifact = Pick<PrototypeArtifact, "brief" | "interactions" | "files" | "entryPath">;

function requiredViewports(artifact: CoverageArtifact) {
  return artifact.brief?.version === 2 ? artifact.brief.viewports : [];
}

function interactionViewports(artifact: CoverageArtifact, interaction: NonNullable<PrototypeArtifact["interactions"]>[number]) {
  const required = requiredViewports(artifact).map((viewport) => viewport.id);
  return interaction.viewports ? required.filter((viewport) => interaction.viewports?.includes(viewport)) : required;
}

function concreteResult(expected?: PrototypeExpected) {
  return Boolean(expected && (expected.text?.trim() || expected.value !== undefined || expected.attribute));
}

function lastOperationIndex(steps: PrototypeInteraction["steps"]) {
  for (let index = steps.length - 1; index >= 0; index--) if (steps[index].action !== "assert") return index;
  return -1;
}

/** Repair-start observations, including rejected schema data; never acceptance evidence. */
export function prototypeJourneyRepairTargets(interaction: PrototypeInteraction | Record<string, unknown>, ordered: string[], primaryJourneyProofIds: string[] = []) {
  const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const concrete = (value: unknown) => {
    const expected = record(value), attribute = record(expected.attribute);
    return Boolean(typeof expected.text === "string" && expected.text.trim() || typeof expected.value === "string" || typeof attribute.name === "string" && attribute.name.trim() && typeof attribute.value === "string");
  };
  const declared = [...new Set(strings(interaction.requirementIds))];
  const proofIds = new Set(primaryJourneyProofIds);
  const operationDeclared = declared.filter(id => !proofIds.has(id));
  const journey = record(interaction.journey);
  const points = Array.isArray(journey.checkpoints) ? journey.checkpoints.map(record) : [];
  const pointIds = points.flatMap(point => typeof point.requirementId === "string" ? [point.requirementId] : []);
  // Retain array positions even when individual steps are malformed.
  const steps = Array.isArray(interaction.steps) ? interaction.steps.map(record) : [];
  const operation = (step: Record<string, unknown> | undefined) => Boolean(step && ["click", "input", "select"].includes(String(step.action)));
  return {
    interactionId: interaction.id,
    viewports: interaction.viewports,
    declaredRequirementIds: declared,
    frozenPrimaryOrder: ordered.length && ordered.every(id => operationDeclared.includes(id)) ? ordered : [],
    primaryJourneyRequirementIds: [...proofIds].filter(id => declared.includes(id)),
    missingCheckpointRequirementIds: operationDeclared.filter(id => !pointIds.includes(id)),
    unmappedCheckpointRequirementIds: [...new Set(pointIds.filter(id => !operationDeclared.includes(id)))],
    duplicateCheckpointRequirementIds: [...new Set(pointIds.filter((id, index) => pointIds.indexOf(id) !== index))],
    lastOperationStep: steps.reduce((last, step, index) => operation(step) ? index + 1 : last, 0),
    checkpoints: operationDeclared.map(requirementId => {
      const index = points.findIndex(point => point.requirementId === requirementId);
      const point = points[index];
      const stepNumber = typeof point?.step === "number" && Number.isInteger(point.step) ? point.step : undefined;
      const step = stepNumber && stepNumber > 0 && stepNumber <= steps.length ? steps[stepNumber - 1] : undefined;
      const terminal = index >= 0 && index === points.length - 1;
      return {
        requirementId,
        step: point?.step ?? null,
        action: step?.action,
        selector: step?.selector,
        operationMissing: !operation(step),
        sharedStep: Boolean(point && points.filter(other => other.step === point.step).length > 1),
        orderInvalid: Boolean(stepNumber && index > 0 && typeof points[index - 1].step === "number" && stepNumber <= (points[index - 1].step as number)),
        expectedPath: !point || !stepNumber ? null : terminal ? "expected" : `steps[${stepNumber - 1}].expected`,
        concreteResultMissing: !point || !concrete(terminal ? interaction.expected : step?.expected),
        currentExpected: terminal ? interaction.expected : step?.expected
      };
    })
  };
}

function journeyCheckpointIssues(interaction: PrototypeInteraction, ordered: string[], primaryJourneyProofIds: Set<string> = new Set(), requirementLabels: Map<string, string> = new Map()) {
  const checkpoints = interaction.journey?.checkpoints || [];
  const scope = new Set((interaction.requirementIds || []).filter(id => !primaryJourneyProofIds.has(id)));
  const checkpointIds = checkpoints.map(item => item.requirementId);
  const issues: string[] = [];
  const proofCheckpoints = checkpointIds.filter(id => primaryJourneyProofIds.has(id));
  if (proofCheckpoints.length) issues.push(`流程级证明不能绑定单个操作检查点：${proofCheckpoints.join("、")}`);
  const missing = [...scope].filter(id => !checkpointIds.includes(id));
  const duplicate = [...new Set(checkpointIds.filter((id, index) => checkpointIds.indexOf(id) !== index))];
  const unmapped = [...new Set(checkpointIds.filter(id => !scope.has(id) && !primaryJourneyProofIds.has(id)))];
  const describe = (ids: string[]) => ids.map(id => requirementLabels.has(id) ? `${id}（${requirementLabels.get(id)}）` : id).join("、");
  if (!checkpoints.length || missing.length || duplicate.length || unmapped.length) {
    const detail = [missing.length ? `缺少：${describe(missing)}` : "", duplicate.length ? `重复：${describe(duplicate)}` : "", unmapped.length ? `未声明：${describe(unmapped)}` : ""].filter(Boolean).join("；");
    issues.push(`缺少有序主流程检查点 journey.checkpoints（须逐项覆盖本场景声明的 requirementIds，需求 ID 不重复）${detail ? `；${detail}` : ""}`);
  }
  // Branches carry their own operation order. A scene claiming the whole primary
  // route must retain its frozen order, even when it also covers other requirements.
  if (ordered.every(id => scope.has(id))) {
    const primaryProjection = checkpointIds.filter(id => ordered.includes(id));
    if (primaryProjection.length !== ordered.length || primaryProjection.some((id, index) => id !== ordered[index])) {
      issues.push("主流程检查点须按 Brief journeyRequirementIds 的完整顺序覆盖，不能用孤立场景替代");
    }
  }
  let previous = 0;
  for (const [index, checkpoint] of checkpoints.entries()) {
    const validStep = Number.isInteger(checkpoint.step) && checkpoint.step > 0 && checkpoint.step <= interaction.steps.length;
    if (!validStep || checkpoint.step <= previous) issues.push(`主流程检查点 step 必须为严格递增的真实步骤序号（从 1 开始）：${checkpoint.requirementId} step=${checkpoint.step}`);
    if (!interaction.requirementIds?.includes(checkpoint.requirementId)) issues.push(`主流程检查点缺少需求映射：${checkpoint.requirementId}`);
    previous = checkpoint.step;
    // Continue collecting independent defects, but never index a malformed step.
    if (!validStep) continue;
    const step = interaction.steps[checkpoint.step - 1];
    if (step.action === "assert") issues.push(`主流程检查点须绑定真实业务操作，assert 只读取状态：${checkpoint.requirementId} 第 ${checkpoint.step} 步`);
    if (index < checkpoints.length - 1 && !concreteResult(step.expected)) issues.push(`主流程检查点第 ${checkpoint.step} 步缺少可核对的业务结果 steps[].expected：${checkpoint.requirementId}（hidden 单独不算业务结果，需提供 text、value 或 attribute）`);
  }
  if (checkpoints.length && previous !== lastOperationIndex(interaction.steps) + 1) issues.push("主流程末端检查点须对应最后一个实际操作，最终 expected 验证该操作结果，禁止止于前面的保存反馈");
  if (!concreteResult(interaction.expected)) issues.push("主流程末端缺少可核对的最终业务结果");
  return issues;
}

export function prototypeContractCoverageIssues(artifact: CoverageArtifact) {
  if (artifact.brief?.version !== 2) return artifact.brief?.acceptancePlan ? prototypePlanIssues(artifact.brief) : [];
  const requirementIds = new Set(artifact.brief.interactionRequirements.map((requirement) => requirement.id));
  const requirementLabels = new Map(artifact.brief.interactionRequirements.map(requirement => [requirement.id, requirement.label]));
  const primaryJourneyProofIds = new Set(artifact.brief.interactionRequirements.filter(requirement => requirement.proof === "primary-journey").map(requirement => requirement.id));
  const stateIds = new Set(artifact.brief.states.map((state) => state.id));
  const interactions = artifact.interactions || [];
  const issues: string[] = prototypePlanIssues(artifact.brief);
  if (artifact.brief.hostChecks && JSON.stringify(interactions) !== JSON.stringify(artifact.brief.hostChecks)) issues.push("验收操作与平台冻结的浏览器检查不同");
  const journeys = interactions.filter((interaction) => interaction.journey);
  const ordered = artifact.brief.journeyRequirementIds;
  const checkpointIssues = new Map<PrototypeInteraction, string[]>();
  if (ordered?.length) {
    if (new Set(ordered).size !== ordered.length || ordered.some(id => !requirementIds.has(id))) issues.push("Brief 主流程检查点包含重复或不存在的需求 ID");
    if (ordered.some(id => primaryJourneyProofIds.has(id))) issues.push("Brief 主流程顺序只能包含 operation 要求，primary-journey proof 必须绑定完整流程而不能成为检查点");
    for (const journey of journeys) {
      const defects = journeyCheckpointIssues(journey, ordered, primaryJourneyProofIds, requirementLabels);
      checkpointIssues.set(journey, defects);
      const scope = ordered.every(id => journey.requirementIds?.includes(id))
        ? `全局主流程顺序：${ordered.join(" → ")}`
        : `本场景需求范围：${(journey.requirementIds || []).join("、")}（按自身实际操作排序）`;
      for (const issue of defects) issues.push(`完整流程“${journey.label}”${issue}；${scope}`);
    }
  }
  if (primaryJourneyProofIds.size && (!ordered || ordered.length < 2)) {
    issues.push("存在 primary-journey proof 时必须冻结至少两个 operation 要求组成的主流程顺序");
  }
  if (artifact.brief.journeyCoverage === "required" || ordered?.length) {
    for (const viewport of artifact.brief.viewports) {
      const hasPrimary = journeys.some(interaction => {
        if (!interactionViewports(artifact, interaction).includes(viewport.id)) return false;
        if (!ordered?.length) return true; // Keep older snapshots' continuous-journey contract.
        return ordered.every(id => interaction.requirementIds?.includes(id))
          && [...primaryJourneyProofIds].every(id => interaction.requirementIds?.includes(id))
          && checkpointIssues.get(interaction)?.length === 0
          && interaction.steps.filter(step => step.action !== "assert").length >= 2;
      });
      if (!hasPrimary) issues.push(`${viewport.id} 缺少完整主流程场景（入口 → 操作 → 业务结果）：交互顶层须有 journey:{goal,outcome}、对应 viewports、requirementIds，且非末步须有 steps[].expected；Brief 有 journeyRequirementIds 时须由同一条有效流程完整有序覆盖，子流程不可拼凑或跨视口替代`);
    }
  }
  for (const journey of journeys) {
    const actions = journey.steps.filter(step => step.action !== "assert");
    const lastActionIndex = lastOperationIndex(journey.steps);
    if (actions.length < 2 || !journey.steps.slice(0, lastActionIndex).some((step) => step.expected)) issues.push(`完整流程“${journey.label}”缺少中间步骤断言`);
    if (!journey.requirementIds?.some((id) => requirementIds.has(id))) issues.push(`完整流程“${journey.label}”缺少需求映射`);
    if (!journey.expected.text && journey.expected.value === undefined && !journey.expected.attribute) issues.push(`完整流程“${journey.label}”缺少可核对的业务结果`);
  }
  for (const requirement of artifact.brief.interactionRequirements) {
    if (!interactions.some((interaction) => interaction.requirementIds?.includes(requirement.id))) issues.push(`核心交互要求未映射到验收场景：${requirement.label}（${requirement.id}）`);
  }
  for (const proofId of primaryJourneyProofIds) {
    const mappedJourneys = journeys.filter(interaction => interaction.requirementIds?.includes(proofId));
    for (const viewport of artifact.brief.viewports) {
      const valid = mappedJourneys.some(interaction => interactionViewports(artifact, interaction).includes(viewport.id)
        && (!ordered?.length || ordered.every(id => interaction.requirementIds?.includes(id)))
        && (interaction.requirementIds || []).filter(id => !primaryJourneyProofIds.has(id)).length >= 2
        && (checkpointIssues.get(interaction) || []).length === 0
        && interaction.steps.filter(step => step.action !== "assert").length >= 2);
      if (!valid) issues.push(`流程级证明 ${proofId} 在 ${viewport.id} 缺少绑定同一连续主流程的有效证据`);
    }
  }
  for (const interaction of interactions) {
    const unknown = (interaction.requirementIds || []).filter((id) => !requirementIds.has(id));
    if (unknown.length) issues.push(`交互“${interaction.label}”引用了不存在的 Brief requirement：${unknown.join("、")}`);
    if (interaction.stateId && !(artifact.brief.hostChecks && interaction.steps.every(step => step.action === "assert")) && !(interaction.requirementIds || []).some((id) => requirementIds.has(id))) issues.push(`状态场景“${interaction.label}”缺少有效的 Brief requirement 映射`);
    if (interaction.stateId && !stateIds.has(interaction.stateId)) issues.push(`交互“${interaction.label}”引用了不存在的 Brief state：${interaction.stateId}`);
    if (!interaction.steps.some(step => step.action !== "assert") && !interaction.stateId) issues.push(`交互“${interaction.label}”缺少操作步骤或初始状态映射`);
  }
  if (artifact.brief.stateCoverage === "required" || interactions.some((interaction) => interaction.stateId)) {
    for (const state of artifact.brief.states.filter((item) => item.required)) {
      if (!interactions.some((interaction) => interaction.stateId === state.id)) issues.push(`必需状态未映射到独立验收场景：${state.label}（${state.id}）`);
    }
  }
  issues.push(...prototypeDependencyIssues(artifact));
  return issues;
}

export function buildPrototypeValidationCoverage(artifact: CoverageArtifact, evidence: PrototypeInteractionResult[], checks?: PrototypeValidationChecks): PrototypeValidationCoverage | undefined {
  if (artifact.brief?.version !== 2) return undefined;
  const brief = artifact.brief;
  const interactions = artifact.interactions || [];
  const browserPasses = (interactionId: string, viewport: "desktop" | "mobile") => evidence.some((result) => result.interactionId === interactionId && result.viewport === viewport && result.status === "passed");
  const requirements = brief.interactionRequirements.map((requirement) => {
    const mapped = interactions.filter((interaction) => interaction.requirementIds?.includes(requirement.id));
    const hasViewportTarget = mapped.some((interaction) => interactionViewports(artifact, interaction).length > 0);
    const passed = mapped.length > 0 && hasViewportTarget && mapped.every((interaction) => interactionViewports(artifact, interaction).every((viewport) => browserPasses(interaction.id, viewport)));
    return {
      requirementId: requirement.id,
      label: requirement.label,
      interactionIds: mapped.map((interaction) => interaction.id),
      passed,
      message: !mapped.length ? "缺少对应交互场景" : !hasViewportTarget ? "场景未覆盖 Brief 目标视口" : passed ? "映射场景及适用视口均通过" : "映射场景缺少通过的逐视口证据"
    };
  });
  const states = brief.stateCoverage === "required" || interactions.some((interaction) => interaction.stateId)
    ? brief.states.filter((state) => state.required).map((state) => {
      const mapped = interactions.filter((interaction) => interaction.stateId === state.id);
      const hasViewportTarget = mapped.some((interaction) => interactionViewports(artifact, interaction).length > 0);
      const passed = mapped.length > 0 && hasViewportTarget && mapped.every((interaction) => interactionViewports(artifact, interaction).every((viewport) => browserPasses(interaction.id, viewport)));
      return { requirementId: state.id, label: state.label, interactionIds: mapped.map((interaction) => interaction.id), passed,
        message: !mapped.length ? "缺少对应状态场景" : !hasViewportTarget ? "状态场景未覆盖 Brief 目标视口" : passed ? "状态场景及适用视口均通过" : "状态场景缺少通过的逐视口证据" };
    }) : undefined;
  const viewports = brief.viewports.map((target) => {
    const applicable = interactions.filter((interaction) => interaction.requirementIds?.some((id) => brief.interactionRequirements.some((requirement) => requirement.id === id)) && interactionViewports(artifact, interaction).includes(target.id));
    const layouts = checks?.viewports.filter((viewport) => viewport.viewport === target.id && viewport.width === target.width && viewport.height === target.height) || [];
    const legacyFullLayout = layouts.some((layout) => layout.interactionIds === undefined);
    const layoutInteractionIds = new Set(layouts.flatMap((layout) => layout.interactionIds || []));
    const interactionsPassed = applicable.length > 0 && applicable.every((interaction) => browserPasses(interaction.id, target.id));
    const layoutPassed = layouts.length > 0 && layouts.every((layout) => !layout.overflow && layout.brokenImages === 0 && (layout.aboveFold?.passed ?? true)) && (legacyFullLayout || applicable.every((interaction) => layoutInteractionIds.has(interaction.id)));
    const passed = interactionsPassed && layoutPassed;
    return {
      viewport: target.id,
      width: target.width,
      height: target.height,
      interactionIds: applicable.map((interaction) => interaction.id),
      passed,
      message: !applicable.length ? "没有映射到该视口的核心交互" : !interactionsPassed ? "缺少该视口的交互通过证据" : !layouts.length ? "缺少该尺寸的布局检查" : layouts.some((layout) => layout.overflow || layout.brokenImages > 0) ? "布局存在溢出或坏图" : layouts.some((layout) => layout.aboveFold && !layout.aboveFold.passed) ? "首屏主标题或主行动不可见" : !layoutPassed ? "布局检查未覆盖该视口的全部核心交互" : "核心交互与布局检查均通过"
    };
  });
  const requiresContractCoverage = brief.journeyCoverage === "required" || Boolean(brief.journeyRequirementIds?.length) || Boolean(brief.acceptancePlan) || brief.interactionRequirements.some(item => item.proof === "primary-journey");
  return { snapshotId: brief.snapshotId, passed: (!requiresContractCoverage || prototypeContractCoverageIssues(artifact).length === 0) && requirements.every((item) => item.passed) && (!states || states.every((item) => item.passed)) && viewports.every((item) => item.passed), requirements, ...(states ? { states } : {}), viewports };
}
