import type { Project } from "../../../src/domain/project/types";

type UnderstandingContext = Pick<Project, "scope" | "summary" | "missing"> & {
  analysis: Pick<Project["analysis"], "questions" | "missing"> & Partial<Pick<Project["analysis"], "users">>;
};

const audienceLabel = /^(?:主要|核心|目标)?(?:用户|客户|受众)(?:群体|人群)?$/;
const scopeOrEvidence = /范围|边界|必须|沿用|兼容|依据|资料|文件|样例|验收|首要|优先|scope|evidence|requirement/i;
const asks = /[?？]|是否|哪[一类个位些种份里项]|怎么|如何|什么|谁|多少|有无|吗$|\b(?:what|which|where|who|how|should|must)\b/i;

function clean(value: string) {
  return value.trim().replace(/^(?:待确认(?:信息|事项)?|需确认|问题|missing|questions?)\s*[:：]\s*/i, "")
    .replace(/[。；;\s]+$/, "").trim();
}
function key(value: string) {
  return value.toLowerCase().replace(/[\s\p{P}]/gu, "");
}
function suppliedQuestion(text: string) {
  const end = text.search(/[?？]/);
  const first = end < 0 ? text : text.slice(0, end);
  if (!asks.test(text) || !first || first.length > 160) return undefined;
  return first + (/[\u3400-\u9fff]/.test(first) ? "？" : "?");
}

function questionForGap(text: string) {
  const gap = text.replace(/^(?:(?:尚未|未|需要)提供|缺少|缺失|缺乏)\s*/, "")
    .replace(/(?:仍?待(?:补充|确认|提供)|尚未(?:明确|提供)|不明确)$/, "").trim();
  if (!key(gap) || /^(?:无|暂无|待定|待确认|无缺失|无待确认项|none|n\/a)$/i.test(gap)) return undefined;
  // Natural questions never get here. Split lists of independent labels, not shared modifiers
  // such as “A、B 两方的职责” or ordinary words containing 和/与.
  const labelEnds = /(?:节点|边界|条件|预算|资料|材料|样例|环境|范围|方式|要求|流程|机制|约束|格式|标准|用户|受众)$/;
  const pieces = gap.split(/[、；;，]|(?:和|与)(?=[^、；;，和与]{2,20}$)/).map(item => item.trim());
  const topics = pieces.length > 1 && pieces.every(item => item.length >= 2 && labelEnds.test(item)) ? pieces : [gap];
  const evidence = topics.find(item => /资料|材料|文件|文档|样例|样本|数据来源/.test(item));
  if (evidence) {
    if (/(?:现有|已有|既有|当前项目|原有)/.test(gap)) return "本次有必须沿用的现有规则或实现吗？如果有，请指出作为依据的文件或文档。";
    return `可以提供一份${evidence}作为参考吗？`;
  }
  const topic = topics.find(item => /人工(?:介入|确认|审批)/.test(item)) ?? topics[0];
  if (topic.length > 65) return undefined;
  if (audienceLabel.test(topic)) return "这次优先服务哪类用户？";
  if (/人工(?:介入|确认|审批)/.test(topic)) return "哪些步骤需要先由人确认，再继续执行？";
  if (/部署环境/.test(topic)) return "这次要部署在哪种环境里？";
  if (/终止条件|停止条件/.test(topic)) return "出现什么情况时应该停止执行？";
  if (/预算/.test(topic)) return `这次的${topic}上限是多少？`;
  return `你希望这次怎么处理「${topic}」？`;
}

/** Uses only the current analysis; selecting a question is not a new decision or a generation gate. */
export function understandingQuestion(project: UnderstandingContext): string | undefined {
  const facts = [project.summary, ...project.scope].map(clean)
    .filter(fact => !/待确认|未确定|未明确|[?？]/.test(fact)).map(key);
  const candidates = [...project.analysis.questions, ...project.missing, ...project.analysis.missing];
  let best: { rank: number; value: string } | undefined;
  for (const candidate of candidates) {
    const text = clean(candidate);
    if (!text || /[{}\[\]]/.test(text)) continue;
    const question = suppliedQuestion(text);
    // A repeated positive statement or an explicit yes/no scope item adds no decision.
    const subject = key(text.replace(/^(?:本次|本轮)?(?:是否需要|是否要|是否|要不要)/, "").replace(/(?:吗)?[?？]?$/, ""));
    if (subject && facts.includes(subject)) continue;
    const topic = text.replace(/(?:是(?:谁|哪些人|哪类人)|有哪些|待确认)?[?？]?$/, "");
    if (audienceLabel.test(topic) && project.analysis.users?.some(user => user.trim() && !/待定|待确认|未明确|待补充/.test(user))) continue;
    const value = question ?? questionForGap(text);
    if (!value) continue;
    const rank = (scopeOrEvidence.test(text) ? 2 : 0) + (question ? 1 : 0);
    if (!best || rank > best.rank) best = { rank, value };
  }
  return best?.value;
}
