import { z } from "zod";
import type { AcceptanceEvidenceMatrixItem, Deliverable, Project, ProjectInput, ProjectAnalysis } from "./types";

export const deliveryCapabilities = ["ui", "library", "http-api", "cli", "worker"] as const;
/** The furthest artifact the user wants from this project run.  Older
 * projects omit this field and retain the historical full-delivery behavior. */
export const projectOutcomes = ["plan", "prototype", "delivery"] as const;
export type ProjectOutcome = typeof projectOutcomes[number];
export const projectOutcomeLabels: Record<ProjectOutcome, string> = {
  plan: "先看方案",
  prototype: "看界面原型",
  delivery: "准备开发"
};
export const deliveryCapabilityLabels: Record<typeof deliveryCapabilities[number], string> = {
  ui: "用户界面", library: "引擎 / SDK / 核心库", "http-api": "HTTP 接口服务", cli: "命令行工具", worker: "后台任务"
};
export const deliveryProfileCandidateSchema = z.object({
  capabilities: z.array(z.enum(deliveryCapabilities)).max(5).refine((items) => new Set(items).size === items.length, "能力重复"),
  outOfScope: z.array(z.string().trim().min(1).max(300)).max(20),
  outcome: z.enum(projectOutcomes).optional(),
  planningDepth: z.enum(["proposal", "detailed"]).optional()
}).strict();
const uiKind = /^(?:任何|所有|全部|独立的?)?(?:网页|网站|页面|前端(?:页面|界面)?|(?:图形)?(?:用户)?界面|ui|gui|user interfaces?)$/i;
const excludes = /(?:不需要|不做|不提供|不包含|不涉及|不要|不含|没有|无需|排除|无(?=\s*(?:图形|用户|界面|页面|网页|前端|ui|gui))|\bwithout\s+|\bno\s+)/i;

function uiScopeTerms(line: string) {
  return line.split(/[，,；;。\n、]|以及|和|或|与|及/).map(item => item.trim());
}

/** Only a whole UI exclusion conflicts. Omitting e.g. a login screen or UI animations is valid. */
export function profileExcludesUi(outOfScope: readonly string[]) {
  return outOfScope.some(line => uiScopeTerms(line).some(term => {
    const marker = term.match(excludes);
    const name = marker ? term.slice(marker.index! + marker[0].length).trim() : term;
    return uiKind.test(name);
  }));
}

export const deliveryProfileSchema = deliveryProfileCandidateSchema.extend({
  handoffProposalVersion: z.number().int().positive().optional(),
  clarification: z.object({
    question: z.string().trim().min(1).max(500),
    answer: z.string().trim().min(1).max(2000)
  }).strict().optional()
}).refine(profile => profile.outcome === "plan" || profile.capabilities.length > 0, {
  path: ["capabilities"], message: "原型或开发需要明确交付形态；仅整理方案时可保持待定。"
}).refine(profile => profile.outcome !== "prototype" || profile.capabilities.includes("ui"), {
  path: ["capabilities"], message: "界面原型需要选择用户界面。"
}).refine(profile => profile.outcome === "plan" || !profile.capabilities.includes("ui") || !profileExcludesUi(profile.outOfScope), {
  path: ["outOfScope"], message: "当前范围已排除用户界面，请先调整排除范围。"
});
export type DeliveryProfile = z.infer<typeof deliveryProfileSchema>;

export const proposalHandoffSchema = z.object({
  nextOutcome: z.enum(["prototype", "delivery"]),
  capabilities: deliveryProfileCandidateSchema.shape.capabilities,
  proposalVersion: z.number().int().positive(),
  prototypeVersion: z.number().int().positive().optional(),
  starterId: z.string().trim().min(1).max(200).optional()
});
export type ProposalHandoff = z.infer<typeof proposalHandoffSchema>;

// Older projects retain their original UI workflow. Never infer from a project name.
export function projectDeliveryProfile(project: Pick<Project, "analysis">): DeliveryProfile {
  return project.analysis.deliveryProfile || { capabilities: ["ui"], outOfScope: [] };
}
export function projectHasUi(project: Pick<Project, "analysis">) {
  return projectDeliveryProfile(project).capabilities.includes("ui");
}

export function projectOutcome(project: Pick<Project, "analysis">): ProjectOutcome {
  const profile = projectDeliveryProfile(project);
  // A prototype is only meaningful for a UI capability.  Keep old records
  // and malformed imported records deterministic rather than opening a dead
  // prototype step for a headless project.
  if (profile.outcome === "prototype" && !profile.capabilities.includes("ui")) return "plan";
  return profile.outcome || "delivery";
}

export function projectNeedsPrototype(project: Pick<Project, "analysis">) {
  return projectHasUi(project) && projectOutcome(project) !== "plan";
}

export function projectNeedsImplementation(project: Pick<Project, "analysis">) {
  return projectOutcome(project) === "delivery";
}

export function prototypeScopeIssue(project: Pick<Project, "analysis">) {
  if (projectNeedsPrototype(project)) return undefined;
  if (!projectHasUi(project)) return { code: "UI_CAPABILITY_REQUIRED", message: "当前项目未选择用户界面。" } as const;
  return { code: "PROTOTYPE_NOT_REQUESTED", message: "当前目标为「先看方案」，仅生成方案文档。" } as const;
}

export function implementationScopeIssue(project: Pick<Project, "analysis">) {
  if (projectNeedsImplementation(project)) return undefined;
  return { code: "IMPLEMENTATION_NOT_REQUESTED", message: "当前项目的交付目标不包含实施任务。" } as const;
}

export function requiredProjectDeliverables(project: Pick<Project, "analysis">): Deliverable["id"][] {
  if (isPrototypeFirst(project)) return ["prototype"];
  if (projectWantsProposal(project)) return ["prd"];
  const outcome = projectOutcome(project);
  const base: Deliverable["id"][] = projectHasUi(project) && outcome !== "plan" ? ["prd", "prototype", "technical", "plan"] : ["prd", "technical", "plan"];
  return outcome === "delivery" ? [...base, "task"] : base;
}
/** Only request templates for outputs this workflow actually delivers. */
export function templateDeliverableIds(project: Pick<Project, "analysis">, items: Deliverable[]): Deliverable["id"][] {
  if (!projectDeliveryProfile(project).handoffProposalVersion) return requiredProjectDeliverables(project);
  return [...new Set<Deliverable["id"]>(["prd", ...(projectNeedsPrototype(project) ? ["prototype" as const] : []),
    ...(projectNeedsImplementation(project) ? ["task" as const] : []), ...items.map(item => item.id)])];
}
export function isPrototypeFirst(project: Pick<Project, "analysis">) {
  const profile = projectDeliveryProfile(project);
  return project.analysis.source?.providerId === "user-input" && profile.outcome === "prototype" && !profile.handoffProposalVersion;
}

/** Explicit marker for new proposal-first projects; absent preserves old documents. */
export function projectWantsProposal(project: Pick<Project, "analysis">) {
  return projectOutcome(project) === "plan" && projectDeliveryProfile(project).planningDepth === "proposal";
}
export function clarificationInstruction(project: Pick<Project, "analysis">) {
  const clarification = projectDeliveryProfile(project).clarification;
  const pending = "其余未获用户答复的问题保留为待确认，勿自行假定答案。";
  return clarification
    ? `项目理解确认时用户的原话：${JSON.stringify(clarification)}。将回答作为对应问题的已确认需求体现在本次成果中。${pending}`
    : pending;
}
export function deliveryScopeInstruction(project: Pick<Project, "analysis">) {
  const { clarification, ...profile } = projectDeliveryProfile(project);
  return `${clarificationInstruction(project)}项目能力边界：${JSON.stringify(profile)}。本次目标产出：${projectOutcome(project)}（${projectOutcomeLabels[projectOutcome(project)]}）。${profile.capabilities.length ? "" : "技术形态待定；空列表表示尚未选择形态，不代表项目无界面，也不代表不需要其他能力。"}仅实施已选择的能力及需求明确的模块，未选择的能力不自动添加。library 指由其他程序导入调用的引擎/SDK/核心库，不等于 HTTP API 或 CLI。outOfScope 为明确排除范围。界面原型仅覆盖 ui 部分；未选择落地实现时只生成对应方案或原型，不创建实施任务。图片可能是流程图或数据说明，按材料用途理解，不自动当成页面。`;
}

// For headless projects, a code-level interface/data structure is not HTTP/database evidence.
// Explicit applicable evidence is retained and functional assertions always require real tests.
export function headlessEvidenceMatrix(project: Project, criteria: string[], provided?: AcceptanceEvidenceMatrixItem[]): AcceptanceEvidenceMatrixItem[] {
  const capabilities = projectDeliveryProfile(project).capabilities;
  return criteria.map((criterion) => {
    const explicit = provided?.find((item) => item.criterion === criterion)?.evidenceKinds || [];
    return { criterion, evidenceKinds: [...new Set(["test" as const, ...explicit.filter((kind) => kind !== "page" && kind !== "browser" && (kind !== "api" || capabilities.includes("http-api")))])] };
  });
}

export function inferDeliveryProfile(input: ProjectInput, analysis: Pick<ProjectAnalysis, "projectKind">): DeliveryProfile {
  const text = deliveryEvidenceText(input);
  const typedUi = ["website", "saas", "mobile", "game"].includes(input.projectType);
  const namedUiProduct = ["game", "web-app", "mobile-app", "saas", "website"].includes(analysis.projectKind)
    && /(?:小游戏|网页游戏|手游|网站|官网|应用程序|\bapp\b|\bsaas\b|\bwebsite\b|\bdashboard\b)/i.test(text);
  const uiClauses = text.split(/[。；;，,\n]|但是|但|不过|而是|并(?:且)?(?:需要|提供)/);
  const noUi = uiClauses.some(clause => {
    const marker = clause.match(excludes);
    return marker && profileExcludesUi([clause.slice(marker.index! + marker[0].length)]);
  });
  const uiEvidence = uiClauses.map(clause => clause.split(excludes)[0]).join(" ");
  const profile = deliveryCapabilities.filter(item => {
    if (item === "ui") return !noUi && (explicitlyRequestsCapability(uiEvidence, "ui") || namedUiProduct || typedUi);
    return explicitlyRequestsCapability(text, item) && !explicitlyExcludesCapability(text, item);
  });
  const outOfScope = noUi ? ["网页、页面和用户界面"] : [];
  return { capabilities: profile, outOfScope, ...(!profile.length ? { outcome: "plan", planningDepth: "proposal" } as const : {}) };
}

// Look for capabilities in the user's requirements, not in visual references,
// example assets, provider output or serialized project metadata.
function deliveryEvidenceText(input: ProjectInput) {
  return `${input.idea} ${input.materials.filter(m => m.purpose === "constraint" || (!m.purpose && ["idea", "document", "code"].includes(m.type))).map(m => `${m.name || m.label} ${m.content || ""}`).join(" ")}`.toLowerCase();
}

function explicitlyExcludesCapability(text: string, capability: typeof deliveryCapabilities[number]) {
  const terms: Record<typeof deliveryCapabilities[number], string> = {
    ui: "(?:网页|网站|页面|界面|前端|ui)",
    library: "(?:引擎|sdk|核心库|函数库|library)",
    "http-api": "(?:http|rest|网络服务|接口服务|api(?: 服务)?)",
    cli: "(?:命令行|cli|终端工具)",
    worker: "(?:后台任务|异步任务|定时任务|worker|任务队列)"
  };
  const term = terms[capability];
  // Keep a negated enumeration together ("没有页面、原型或 HTTP 服务"),
  // but end it at a contrasting positive request even without punctuation.
  const clauses = text.split(/(?:但是|但|不过|而是|并(?:且)?需要|并(?:且)?提供)/);
  return clauses.some((clause) => new RegExp(`(?:不需要|不要|不做|不提供|排除|不包含|没有|无需|不涉及)[^。；;，,]{0,32}${term}|无\\s*${term}|${term}[^。；;，,]{0,16}(?:不需要|不要|不做|不提供|排除|不包含)`, "i").test(clause));
}

export function enforceExplicitDeliveryBoundary(input: ProjectInput, modelProfile: DeliveryProfile | undefined, analysis: Pick<ProjectAnalysis, "projectKind">): DeliveryProfile {
  const inferred = inferDeliveryProfile(input, analysis);
  if (!modelProfile) return inferred;
  // A proposal can explicitly leave several alternatives undecided. Do not
  // convert words mentioned for comparison into selected implementation shapes.
  const nextCapabilities = modelProfile.outcome === "plan" && !modelProfile.capabilities.length ? [] : inferred.capabilities;
  const outcome = !nextCapabilities.length || (modelProfile.outcome === "prototype" && !nextCapabilities.includes("ui")) ? "plan" : modelProfile.outcome;
  return { capabilities: nextCapabilities, outOfScope: [...new Set([...modelProfile.outOfScope, ...inferred.outOfScope])], ...(outcome ? { outcome } : {}), ...(outcome === "plan" ? { planningDepth: modelProfile.planningDepth || "proposal" } : {}) };
}

function explicitlyRequestsCapability(text: string, capability: typeof deliveryCapabilities[number]) {
  const patterns: Record<typeof deliveryCapabilities[number], RegExp> = {
    ui: /网页|网站|官网|页面|界面|前端|后台管理|管理后台|小程序|手机应用|移动端|桌面应用|仪表盘|可视化看板|dashboard|front.?end|user interface|\bui\b/i,
    library: /引擎|sdk|核心库|函数库|library|代码调用|供其他(?:程序|服务|项目)调用|可(?:被)?导入|npm 包|crate/i,
    "http-api": /\bhttps?\s*(?:api|服务|接口)|\bhttp\b(?!:\/\/)|\brest(?:ful)?\b|web api|接口服务|api 服务|网络服务|服务端|后端服务/i,
    cli: /命令行|\bcli\b|终端工具/i,
    worker: /后台任务|异步任务|定时任务|worker|任务队列/i
  };
  return patterns[capability].test(text);
}
