import type { AgentTask, Deliverable, PrototypeArtifact, PrototypeGenerationContext, PrototypeQualityFinding, PrototypeVisualReview } from "./types";

const prototypeScopeMarkers = /前端|页面|界面|导航|工作台|登录|响应式|交互|原型|浏览器|端到端|联调|冒烟|用户流程|(?:前端|页面|客户端)路由|\b(?:ui|e2e|interaction)\b/i;
const explicitVisualEvidenceMarkers = /视觉|截图|像素|设计一致|原型一致|还原度|动效|可访问性|无障碍/i;
const prototypeFileMarkers = /(?:^|\/)(?:public|pages|components|views|screens|styles?|ui)(?:\/|$)|(?:^|\/)index\.html$|(?:^|\/)(?:app|main)\.(?:js|ts)$|\.(?:html?|css|scss|sass|less|jsx|tsx)$/i;

/**
 * 原型一致性是前端体验和端到端流程的验收项，不是数据库、API 或基础设施任务的通用门槛。
 * 标题或验收标准可以显式要求复核；实现完成后也会根据实际变更路径判断，避免纯配置任务消耗模型复核。
 */
export function shouldReviewPrototype(task: Pick<AgentTask, "title"> & Partial<Pick<AgentTask, "acceptanceCriteria" | "changes">>) {
  const runtimeChanged = Boolean(task.changes?.some((change) => prototypeFileMarkers.test(change.path) && hasRuntimePrototypeChange(change.diff)));
  if (runtimeChanged) return true;
  if (task.acceptanceCriteria?.some((criterion) => explicitVisualEvidenceMarkers.test(criterion))) return true;
  // Baseline/discovery tasks establish the implementation starting point. They
  // may collect browser evidence, but they do not change product behavior; a
  // prototype review here would judge the pre-existing workspace before the
  // implementation tasks have had a chance to align it with the approved
  // prototype. Review starts when a later task changes UI/runtime behavior.
  const headline = task.title.split("｜")[0].replace(/^\s*T\d+\s+/i, "").trim();
  const baselineOnly = /^(?:(?:原型契约与)?(?:工程|运行|项目|技术)?基线(?:[与及和]资料(?:核对)?)?(?:核对|审计|记录|复核)?|(?:prototype contract and )?(?:engineering |runtime |project )?baseline(?: audit| review| inventory)?)$/i.test(headline);
  if (baselineOnly) return false;
  if (prototypeScopeMarkers.test(task.title)) return true;
  return false;
}

function hasRuntimePrototypeChange(diff: string) {
  if (!diff.trim()) return true;
  const changedLines = diff.split("\n")
    .filter((line) => /^[+-](?![+-])/.test(line))
    .map((line) => line.slice(1).trim())
    .filter(Boolean);
  if (changedLines.length === 0) return false;
  return changedLines.some((line) => !isEvidenceOnlyComment(line));
}

function isEvidenceOnlyComment(line: string) {
  return /^(?:<!--\s*)?Evidence:\s*(?:\[task_[^\]]+:AC-\d{2}\]\s*)+(?:-->\s*)?$/.test(line);
}

export type PrototypeApprovalReadiness =
  | { status: "ready"; notice?: string }
  | { status: "not-ready"; code: string; reason: string };

/**
 * Asset findings describe missing product inputs. They stay visible in the
 * review and approval record, but release summaries can show them separately
 * from executable prototype defects.
 */
export function visualReviewHasOnlyAssetFindings(review?: Pick<PrototypeVisualReview, "findings">) {
  const findings = review?.findings || [];
  return findings.length > 0 && findings.every((finding) => finding.resolution === "asset");
}

/** Include reviews saved before manual confirmation became an explicit field. */
export function visualReviewManualConfirmation(review?: Pick<PrototypeVisualReview, "overall" | "checks" | "issues" | "findings" | "manualConfirmation">) {
  if (!review || review.overall !== "attention" || review.findings?.length) return undefined;
  if (review.manualConfirmation) return review.manualConfirmation;
  if (!review.issues.length || !review.issues.every((issue) => issue.includes("标记为需关注，但未返回具体问题"))) return undefined;
  const checkIds = (Object.keys(review.checks) as Array<keyof PrototypeVisualReview["checks"]>).filter((id) => review.checks[id].status !== "passed");
  return checkIds.length ? { checkIds, reason: "评审未指出可复现的具体缺陷；请核对现有截图与运行页面，再决定是否需要修复。" } : undefined;
}

/** Deterministic Hallmark Floor static checks shared by initial v1 approval, starter publication, and RSI candidate promotion. */
export function staticFloorQualityFindings(
  artifact: Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief" | "generationContext">,
  generationContext?: PrototypeGenerationContext
): PrototypeQualityFinding[] {
  const effectiveContext = generationContext || artifact.generationContext;
  const selectedStarterPaths = new Set((effectiveContext?.starter?.files || []).map((file) => file.path));
  const selectedStarterContents = new Set((effectiveContext?.starter?.files || []).map((file) => file.content));
  const isStarterFile = (file: { path: string; content: string }) =>
    Boolean(effectiveContext?.starter) && (selectedStarterPaths.has(file.path) || selectedStarterContents.has(file.content));
  const css = artifact.files
    .filter((file) => (file.mimeType === "text/css" || file.path === artifact.entryPath) && !isStarterFile(file))
    .map((file) => file.content)
    .join("\n");
  const findings: PrototypeQualityFinding[] = [];
  const add = (id: string, gate: string, message: string, recommendation: string) => {
    findings.push({ id, gate, tier: "floor", severity: "blocker", blocking: true, message, recommendation });
  };
  if (/transition\s*:\s*all\b|transition-property\s*:\s*all\b/i.test(css)) {
    add("motion-transition-all", "10a", "CSS 使用 transition: all，可能造成不可控的布局或状态动画", "只列出实际需要过渡的 transform、opacity 或颜色属性");
  }
  if (/(?:^|[;{\s])(?:width|min-width)\s*:\s*100vw\b/i.test(css)) {
    add("layout-100vw", "34", "页面使用 100vw 宽度，可能把滚动条宽度算入布局", "使用 width: 100% 并由容器负责内边距");
  }
  if (/overflow-x\s*:\s*hidden\b/i.test(css)) {
    add("layout-overflow-hidden", "34", "使用 overflow-x: hidden 隐藏溢出，可能掩盖真实布局问题", "修复溢出来源并使用 overflow-x: clip 作为明确的裁剪策略");
  }
  return findings;
}

/** Keep prototype approval and starter publication on the same quality gate. */
export function prototypeApprovalReadiness(prototype?: Pick<Deliverable, "artifact" | "prototypeValidation" | "version">): PrototypeApprovalReadiness {
  const artifact = prototype?.artifact;
  const entry = artifact?.files.find((file) => file.path === artifact.entryPath && file.mimeType === "text/html");
  if (!artifact || !entry) return { status: "not-ready", code: "PROTOTYPE_ARTIFACT_REQUIRED", reason: "当前原型缺少可运行 HTML 制品" };

  const floorFindings = staticFloorQualityFindings(artifact, artifact.generationContext);
  if (floorFindings.length > 0) {
    return {
      status: "not-ready",
      code: "PROTOTYPE_STATIC_FLOOR_FAILED",
      reason: `静态质量 Floor 门禁未通过（${floorFindings[0].gate}）：${floorFindings[0].message}`
    };
  }

  if (!prototype?.prototypeValidation?.passed || prototype.prototypeValidation.version !== (prototype.version || 1)) {
    return { status: "not-ready", code: "PROTOTYPE_INTERACTION_VALIDATION_REQUIRED", reason: "请先通过当前原型版本的核心交互验收" };
  }
  if (artifact.brief?.version === 2) {
    const coverage = prototype.prototypeValidation.coverage;
    const gap = [...(coverage?.requirements || []), ...(coverage?.viewports || [])].find((item) => !item.passed);
    if (!coverage || coverage.snapshotId !== artifact.brief.snapshotId || !coverage.passed) {
      return { status: "not-ready", code: "PROTOTYPE_BRIEF_COVERAGE_REQUIRED", reason: `Prototype Brief 覆盖证据不完整${gap ? `：${gap.message}` : ""}` };
    }
  }

  const review = artifact.visualReview;
  if (artifact.visualReviewPending) return { status: "not-ready", code: "PROTOTYPE_VISUAL_REVIEW_PENDING", reason: "当前版本待视觉复评，请完成独立评审后再批准" };
  if (!review) return { status: "not-ready", code: "PROTOTYPE_VISUAL_REVIEW_REQUIRED", reason: "当前版本缺少视觉质量评审，请重新生成或完成视觉评审" };
  if (review.overall === "failed" || Object.values(review.checks).some((check) => check.status === "failed")) {
    return { status: "not-ready", code: "PROTOTYPE_VISUAL_REVIEW_FAILED", reason: `视觉质量评审未通过${review.issues[0] ? `：${review.issues[0]}` : ""}` };
  }

  const blockingFindings = (review.findings || []).filter((finding) => finding.severity === "blocker" || finding.severity === "high");
  if (blockingFindings.length > 0) {
    return { status: "not-ready", code: "PROTOTYPE_VISUAL_FINDINGS_BLOCK_APPROVAL", reason: `视觉评审还有 ${blockingFindings.length} 个高优先级问题：${blockingFindings[0].issue}` };
  }

  if (review.overall === "attention") {
    if (review.stateEvidence?.missing.length) return { status: "ready", notice: `必需状态截图已采集 ${review.stateEvidence.capturedCount}/${review.stateEvidence.expectedCount}；有 ${review.stateEvidence.missing.length} 项视觉证据待人工核对，确认后再批准。` };
    const manualConfirmation = visualReviewManualConfirmation(review);
    if (manualConfirmation) return { status: "ready", notice: `视觉评审的${manualConfirmation.checkIds.join("、")}项待人工核对；未定位可执行修复问题。请确认后批准。` };
    const issueCount = Math.max(review.findings?.length || 0, review.issues.length);
    return { status: "ready", notice: issueCount ? `视觉评审仍有 ${issueCount} 个关注项，请确认后批准。` : "视觉评审标记为需关注，请确认各项证据后批准。" };
  }
  return { status: "ready" };
}
