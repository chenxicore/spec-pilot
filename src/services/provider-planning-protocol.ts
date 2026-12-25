import { parseJson, tryJson } from './provider-json';
import { clampPrototypeBriefList, normalizePrototypeBrief } from './provider-protocol';

export function normalizeDeliverablesList(items: unknown) {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (!item || typeof item !== "object") return item;
    const rec = { ...item as Record<string, unknown> };
    if (typeof rec.id !== "string" || !rec.id.trim()) {
      const alias = rec.deliverableId ?? rec.type ?? rec.kind ?? rec.key;
      if (typeof alias === "string" && alias.trim()) rec.id = alias.trim();
    }
    if (typeof rec.title !== "string" || !rec.title.trim()) {
      const alias = rec.name ?? rec.label;
      if (typeof alias === "string" && alias.trim()) rec.title = alias.trim();
    }
    if (!Array.isArray(rec.lines)) {
      const rawLines = rec.content ?? rec.details ?? rec.items;
      if (Array.isArray(rawLines)) rec.lines = rawLines;
      else if (typeof rawLines === "string" && rawLines.trim()) rec.lines = [rawLines];
    }
    if (rec.acceptanceEvidenceMatrix === undefined && rec.acceptance_evidence_matrix !== undefined) {
      rec.acceptanceEvidenceMatrix = rec.acceptance_evidence_matrix;
    }
    if (rec.acceptanceEvidenceMatrix === null || rec.acceptanceEvidenceMatrix === undefined) {
      delete rec.acceptanceEvidenceMatrix;
    }
    return rec;
  });
}

export function looksLikeDeliverableItem(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const hasId = [record.id, record.deliverableId, record.type, record.kind, record.key].some((item) => typeof item === "string" && item.trim());
  const hasContent = [record.lines, record.content, record.details, record.items, record.title, record.name, record.label].some((item) => Array.isArray(item) || (typeof item === "string" && item.trim()));
  return hasId && hasContent;
}

export function isDeliverableArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0 && value.some(looksLikeDeliverableItem);
}

/**
 * Open Design's daemon exposes model output as an event stream rather than a
 * single JSON response.  Keep the planning normalizer tolerant of a captured
 * run envelope so a real provider replay follows the same path as CLI/model
 * responses.  Only text-delta events are joined; tool/status events are
 * intentionally ignored.
 */
export function collectProviderEventText(value: unknown): string {
  if (typeof value === "string") {
    const chunks: string[] = [];
    for (const line of value.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const payload = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
      if (payload === "[DONE]") continue;
      const parsed = tryJson(payload);
      if (parsed !== undefined) {
        const chunk = collectProviderEventText(parsed);
        if (chunk) chunks.push(chunk);
      }
    }
    return chunks.join("");
  }
  if (Array.isArray(value)) return value.map(collectProviderEventText).join("");
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (["text_delta", "text", "message_delta"].includes(type)) {
    const text = [record.delta, record.text, record.content].find((item): item is string => typeof item === "string");
    return text || "";
  }
  if (record.data !== undefined) return collectProviderEventText(record.data);
  if (record.events !== undefined) return collectProviderEventText(record.events);
  return "";
}

export function findPlanningEnvelope(value: unknown, depth = 0, seen = new Set<object>()): Record<string, unknown> | unknown[] | undefined {
  if (depth > 6 || value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const eventText = collectProviderEventText(value);
    if (eventText) {
      try {
        const parsedEvents = tryJson(eventText) ?? parseJson(eventText);
        const foundEvents = findPlanningEnvelope(parsedEvents, depth + 1, seen);
        if (foundEvents !== undefined) return foundEvents;
      } catch { /* fall through to ordinary JSON/code-block parsing */ }
    }
    let parsed = tryJson(value);
    if (parsed === undefined) {
      try { parsed = parseJson(value); } catch { parsed = undefined; }
    }
    return parsed === undefined ? undefined : findPlanningEnvelope(parsed, depth + 1, seen);
  }
  if (typeof value !== "object") return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (isDeliverableArray(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPlanningEnvelope(item, depth + 1, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const eventText = collectProviderEventText(record.events);
  if (eventText) {
    try {
      const parsed = tryJson(eventText) ?? parseJson(eventText);
      const found = findPlanningEnvelope(parsed, depth + 1, seen);
      if (found !== undefined) return found;
    } catch { /* continue with ordinary nested-envelope discovery */ }
  }
  const directKeys = ["deliverables", "items", "deliverableItems", "outputs", "artifacts"];
  for (const key of directKeys) {
    const candidate = record[key];
    if (isDeliverableArray(candidate)) return { ...record, deliverables: candidate };
    if (typeof candidate === "string") {
      const found = findPlanningEnvelope(candidate, depth + 1, seen);
      if (found !== undefined) return { ...record, ...(Array.isArray(found) ? { deliverables: found } : found) };
    }
  }
  for (const key of ["result", "content", "text", "message", "data", "output", "payload", "response", "choices"]) {
    const nested = record[key];
    const found = findPlanningEnvelope(nested, depth + 1, seen);
    if (found !== undefined) return { ...record, ...(Array.isArray(found) ? { deliverables: found } : found) };
  }
  return undefined;
}

/** Normalize only the observed, unambiguous spelling alias. Keep both keys on
 * a collision so strict validation rejects it rather than choosing a mapping. */
export function normalizePlannedAcceptance(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const plan = value as Record<string, unknown>;
  if (!Array.isArray(plan.assignments)) return value;
  return { ...plan, assignments: plan.assignments.map((assignment: unknown) => {
    if (!assignment || typeof assignment !== "object" || Array.isArray(assignment)) return assignment;
    const item = assignment as Record<string, unknown>;
    if (Object.hasOwn(item, "prototypeRequirementIds") || !Object.hasOwn(item, "prototypeRequirementsIds")) return assignment;
    const { prototypeRequirementsIds, ...rest } = item;
    return { ...rest, prototypeRequirementIds: prototypeRequirementsIds };
  }) };
}

export function normalizePlanningResult(value: unknown) {
  const envelope = findPlanningEnvelope(value);
  if (Array.isArray(envelope)) return { deliverables: normalizeDeliverablesList(envelope) };
  if (envelope && typeof envelope === "object") {
    const record = envelope as Record<string, unknown>;
    const normalizedDeliverables = normalizeDeliverablesList(record.deliverables);
    const masterPlan = record.masterPlan ?? record.master_plan ?? record.decisionSummary;
    let normalizedBrief = normalizePrototypeBrief(record.prototypeBrief ?? record.prototype_brief ?? record.brief);
    if (normalizedBrief && typeof normalizedBrief === "object" && !Array.isArray(normalizedBrief)) {
      const briefObj = { ...(normalizedBrief as Record<string, unknown>) };
      const hasFullBriefShape = Array.isArray(briefObj.pageMap) && briefObj.pageMap.length > 0;
      if (hasFullBriefShape) {
        if (briefObj.version !== 1 && briefObj.version !== 2) {
          briefObj.version = 1;
        }
        if (typeof briefObj.productType !== "string" || !briefObj.productType.trim()) {
          briefObj.productType = typeof briefObj.projectType === "string" && briefObj.projectType.trim() ? briefObj.projectType.trim().slice(0, 80) : "项目界面";
        }
        if (!Array.isArray(briefObj.audience) || briefObj.audience.length === 0) {
          briefObj.audience = ["项目需求中明确的目标用户"];
        }
        if (typeof briefObj.goal !== "string" || !briefObj.goal.trim()) {
          briefObj.goal = "完成需求明确的核心流程并呈现可观察结果";
        }
        if (!Array.isArray(briefObj.states) || briefObj.states.length === 0) {
          briefObj.states = [
            { id: "initial", label: "初始", description: "进入主流程后可开始操作。", required: true },
            { id: "loading", label: "加载中", description: "执行查询或同步时展示当前进度。", required: true },
            { id: "success", label: "成功", description: "核心操作完成后展示明确结果和下一步。", required: true },
            { id: "error", label: "错误", description: "输入或操作失败时保留原因和重试入口。", required: true }
          ];
        } else {
          briefObj.states = (briefObj.states as Array<Record<string, unknown>>).map((s, idx) => ({
            ...s,
            id: typeof s?.id === "string" && s.id.trim() ? s.id : `state-${idx + 1}`,
            label: typeof s?.label === "string" && s.label.trim() ? s.label : `状态 ${idx + 1}`,
            description: typeof s?.description === "string" && s.description.trim() ? s.description : `展示状态 ${idx + 1} 的界面反馈`,
            required: typeof s?.required === "boolean" ? s.required : true
          }));
        }
        const rawDir = (briefObj.visualDirection && typeof briefObj.visualDirection === "object" && !Array.isArray(briefObj.visualDirection))
          ? (briefObj.visualDirection as Record<string, unknown>)
          : typeof briefObj.visualDirection === "string" && briefObj.visualDirection.trim()
            ? { principles: [briefObj.visualDirection.trim().slice(0, 200)] }
            : {};
        const ensureList = (val: unknown, fallback: string) =>
          Array.isArray(val) && val.length > 0 ? val : [fallback];
        briefObj.visualDirection = {
          principles: ensureList(rawDir.principles, "主任务优先，信息密度符合产品形态"),
          palette: ensureList(rawDir.palette, "依据项目资料和已选设计体系确定"),
          typography: ensureList(rawDir.typography, "正文保持可读，标题与数据建立清晰层级"),
          layout: ensureList(rawDir.layout, "依据主流程和所选模板组织导航与内容"),
          components: ensureList(rawDir.components, "仅使用需求涉及的组件与状态反馈")
        };
        const rawCriteria = briefObj.acceptanceCriteria ?? briefObj.acceptance_criteria ?? briefObj.criteria ?? briefObj.acceptance;
        const normalizedCriteria = clampPrototypeBriefList(rawCriteria, 300, 16);
        if (Array.isArray(normalizedCriteria) && normalizedCriteria.length > 0) {
          briefObj.acceptanceCriteria = normalizedCriteria;
        } else {
          const delivArray = Array.isArray(normalizedDeliverables) ? (normalizedDeliverables as Array<Record<string, unknown>>) : [];
          const taskOrProtoLines = delivArray
            .filter((d) => d && (d.id === "prototype" || d.id === "task") && Array.isArray(d.lines))
            .flatMap((d) => d.lines as unknown[])
            .filter((line): line is string => typeof line === "string" && line.trim().length > 0)
            .slice(0, 12)
            .map((line) => line.trim().slice(0, 300));
          briefObj.acceptanceCriteria = taskOrProtoLines.length > 0
            ? taskOrProtoLines
            : ["入口页面可运行", "核心流程可操作", "关键状态有可见反馈"];
        }
        normalizedBrief = briefObj;
      }
    }
    return {
      ...record,
      ...(record.acceptancePlan !== undefined ? { acceptancePlan: normalizePlannedAcceptance(record.acceptancePlan) } : {}),
      deliverables: normalizedDeliverables,
      ...(masterPlan !== undefined ? { masterPlan } : {}),
      prototypeBrief: normalizedBrief
    };
  }
  return value;
}
