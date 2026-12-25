import type { Deliverable } from "./types";

export type DocumentSection = { title: string; items: string[] };

export type PlanningMasterPlan = {
  recommendation: string;
  rationale: string[];
  scope: { included: string[]; excluded: string[] };
  decisions: Array<{ area: string; choice: string; reason: string; alternatives: string[] }>;
  modules: Array<{ name: string; responsibility: string; inputs: string[]; outputs: string[]; boundary: string }>;
  contracts: Array<{ name: string; input: string; output: string; errors: string[] }>;
  flow: Array<{ step: number; actor: string; action: string; result: string; failure: string }>;
  failureRecovery: string[];
  milestone: { goal: string; proof: string; checks: string[] };
  facts: string[];
  assumptions: string[];
};

export type PlanningQualityContext = {
  format?: "proposal";
  sourceIdea?: string;
  summary?: string;
  scope?: string[];
  coreLoop?: string[];
  questions?: string[];
};

export function parseDocumentLine(line: string): { section: string; detail: string } | undefined {
  const match = /^【([^【】]{2,16})】\s*([\s\S]+)$/u.exec(line.trim());
  return match ? { section: match[1].trim(), detail: match[2].trim() } : undefined;
}

export function documentSections(lines: string[]): DocumentSection[] | undefined {
  const parsed = lines.map(parseDocumentLine);
  if (!parsed.length || parsed.some((item) => !item)) return undefined;
  const sections: DocumentSection[] = [];
  for (const item of parsed) {
    const entry = item!;
    const section = sections.find((candidate) => candidate.title === entry.section);
    if (section) section.items.push(entry.detail);
    else sections.push({ title: entry.section, items: [entry.detail] });
  }
  return sections;
}

// Ignore Markdown decoration and placeholders when checking for a readable body.
function hasDocumentBody(blocks: string[]) {
  const rows = blocks.join("\n").split(/\r?\n/u).map(line => line.trim());
  const divider = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/u;
  return rows.some((line, index) => {
    if (/^(?:#{1,6}(?:\s|$)|`{3,}|~{3,})/u.test(line)) return false;
    if (divider.test(line) || (line.includes("|") && divider.test(rows[index + 1] || ""))) return false;
    const body = line.replace(/^【[^【】]+】\s*/u, "").replace(/^(?:>\s*|[-*+]\s+|\d+[.)]\s+)*/u, "");
    return body.split("|").some(cell => {
      const words = cell.replace(/[^\p{L}\p{N}]+/gu, "");
      return words.length > 0 && !/^(?:TODO|TBD|待定|待确认|待评估|待核实|待补充|后续补充)$/iu.test(words);
    });
  });
}

export function documentQualityIssues(deliverables: Pick<Deliverable, "id" | "lines">[], format?: "proposal"): string[] {
  const issues: string[] = [];
  for (const deliverable of deliverables) {
    if (deliverable.id === "task") {
      if (deliverable.lines.length === 0) issues.push("task 至少需要一个有界可执行任务");
      const taskIds = new Set<string>();
      for (const line of deliverable.lines) {
        const id = /^T\d{2}\s/u.exec(line)?.[0].trim();
        if (!id || taskIds.has(id)) issues.push("task 缺少唯一的 T01 等任务编号");
        if (id) taskIds.add(id);
        if (line.length < 60 || line.length > 300 || !["上下文：", "验收：", "验证：", "回滚："].every((label) => line.includes(label))) issues.push(`task「${id || line.slice(0, 12)}」缺少可执行上下文、验收、验证或回滚信息`);
      }
      continue;
    }
    if (format === "proposal" && deliverable.id === "prd") {
      if (!hasDocumentBody(deliverable.lines)) issues.push("prd 主方案缺少可供审阅的正文");
      continue;
    }
    if (!["prd", "technical", "plan"].includes(deliverable.id)) continue;
    const legacy = documentSections(deliverable.lines);
    if (legacy) {
      for (const section of legacy) {
        if (!hasDocumentBody(section.items)) issues.push(`${deliverable.id}「${section.title}」缺少具体方案`);
      }
    } else {
      const body = deliverable.lines.join("\n").trim();
      if (!/^#{1,6}[ \t]+\S/u.test(body) || !hasDocumentBody(deliverable.lines)) {
        issues.push(`${deliverable.id} 缺少 Markdown 文档标题或可供审阅的正文`);
      }
    }
  }
  return issues;
}

/**
 * Check that the user-facing documents actually agree with the canonical
 * decision record.  This is intentionally separate from the legacy structural
 * checks: old persisted plans do not have a master plan and remain readable,
 * while new provider responses get a semantic review before prototype work.
 */
export function planningSemanticIssues(
  deliverables: Pick<Deliverable, "id" | "lines">[],
  masterPlan: PlanningMasterPlan,
  context?: PlanningQualityContext
): string[] {
  // Proposal quality is reviewed against user intent and evidence by the bounded
  // decision reviewer; implementation module/contract coverage is not its goal.
  if (context?.format === "proposal") return [];
  const issues: string[] = [];
  const byId = new Map(deliverables.map((item) => [item.id, item.lines.join("\n")])) as Map<string, string>;
  const prd = byId.get("prd") || "";
  const technical = byId.get("technical") || "";
  const plan = byId.get("plan") || "";
  const task = byId.get("task") || "";
  const recommendationMarkers = /(推荐|建议|取舍|理由|优先|采用|选用|选择|因为|因此|recommend|because|we chose)/iu;
  if (byId.has("prd") && !recommendationMarkers.test(prd) && !textCovers(masterPlan.recommendation, prd)) issues.push("prd 未说明推荐方案及取舍理由");
  if (byId.has("technical") && !recommendationMarkers.test(technical) && !masterPlan.decisions.some(decision => textCovers(decision.choice, technical))) issues.push("technical 未说明推荐架构及选型理由");
  // Descriptive module names can differ in CJK/Latin typography. Ignore only
  // horizontal spacing; retain line boundaries and exact contract identifiers.
  const moduleText = `${prd}\n${technical}`.replace(/[ \t\u3000]+/gu, "");
  for (const module of masterPlan.modules) {
    const name = module.name.trim();
    if ((byId.has("prd") || byId.has("technical")) && name.length >= 2 && !moduleText.includes(name.replace(/[ \t\u3000]+/gu, ""))) {
      issues.push(`masterPlan 模块「${name}」未在 PRD 或 technical 中落地`);
    }
  }
  for (const contract of masterPlan.contracts) {
    const name = contract.name.trim();
    if (name.length >= 2 && !new RegExp(escapeRegExp(name), "u").test(`${technical}\n${task}`)) {
      issues.push(`masterPlan 契约「${name}」未在 technical 或 task 中落地`);
    }
  }
  // Legacy documents have named sections. New Markdown places the same
  // decisions in narrative, tables or lists under project-specific headings.
  const flowText = documentEvidence(deliverables, "prd", "流程与状态");
  if (masterPlan.flow.length >= 2 && byId.has("prd")) {
    const covered = masterPlan.flow.filter(step => textCovers(`${step.action} ${step.result}`, flowText)).length;
    if (covered < Math.max(2, Math.ceil(masterPlan.flow.length / 2))) issues.push("masterPlan 核心流程没有在 PRD 中出现具体步骤");
  }
  if (byId.has("plan") && !textCovers(masterPlan.milestone.goal, documentEvidence(deliverables, "plan", "阶段与依赖"))) {
    issues.push("plan 未复用 masterPlan 的首个里程碑目标");
  }
  const openShape = context?.questions?.some(question => /(产品形态|使用形式|界面|页面|核心库|HTTP|CLI|交付)/iu.test(question));
  if (openShape && /(已明确|已经确定|不再作为开放选型).{0,50}(核心库|无页面|无界面|网页|HTTP|CLI)/u.test([prd, technical, plan].join("\n"))) {
    issues.push("文档把仍待确认的产品形态写成已确认；请放入 assumptions 并改成建议或候选");
  }
  return issues;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function documentEvidence(deliverables: Pick<Deliverable, "id" | "lines">[], id: Deliverable["id"], legacyTitle: string) {
  const lines = deliverables.find(item => item.id === id)?.lines || [];
  const legacySection = documentSections(lines)?.find(section => section.title === legacyTitle);
  return (legacySection?.items || lines).join("\n");
}

const coverageSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const coverageStopWords = new Set(["一个", "一份", "本次", "当前", "本轮", "进行", "完成", "生成", "得到", "进入", "通过", "明确", "至少", "首个", "结果", "目标", "可验证", "the", "a", "an", "and", "or", "to", "of", "is"]);
function textCovers(source: string, evidence: string) {
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
  const words = [...new Set([...coverageSegmenter.segment(normalize(source))]
    .filter(part => part.isWordLike && part.segment.length >= 2 && !coverageStopWords.has(part.segment))
    .map(part => part.segment))];
  if (!words.length) return false;
  const haystack = normalize(evidence);
  const hits = words.filter(word => haystack.includes(word)).length;
  return hits >= Math.min(2, words.length) && hits / words.length >= 0.35;
}
