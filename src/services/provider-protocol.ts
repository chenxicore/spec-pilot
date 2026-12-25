import { z } from "zod";
import { isRasterImage } from "../domain/material/imageMapping";
import { deliveryAcceptancePlanSchema } from "../domain/project/acceptance-plan";
import { requiredEvidenceKinds } from "../domain/project/acceptanceCriteria";
import { deliveryProfileCandidateSchema } from "../domain/project/delivery-profile";
import { PROTOTYPE_MACROSTRUCTURES } from "../domain/project/prototypeBrief";
import type { AcceptanceEvidenceMatrixItem } from "../domain/project/types";
import { MAX_PROTOTYPE_ARTIFACT_FILES, MAX_PROTOTYPE_INTERACTION_STEPS, MAX_PROTOTYPE_INTERACTIONS, MAX_PROTOTYPE_JOURNEY_CHECKPOINTS, PROTOTYPE_INTERACTION_ACTIONS } from "../domain/project/types";
import { prototypeRequirementAssessmentsSchema } from "./prototypeSemanticReview";

export function normalizeGeneratedAcceptanceEvidenceMatrix(lines: string[], provided?: AcceptanceEvidenceMatrixItem[]) {
  const lineByKey = new Map(lines.map((line) => [line.trim(), line]));
  const explicitByKey = new Map<string, AcceptanceEvidenceMatrixItem>();
  for (const item of provided || []) {
    const key = item.criterion.trim();
    if (lineByKey.has(key) && !explicitByKey.has(key)) explicitByKey.set(key, item);
  }
  return lines.map((line) => {
    const explicit = explicitByKey.get(line.trim());
    return {
      criterion: line,
      evidenceKinds: explicit?.evidenceKinds?.length ? [...new Set(explicit.evidenceKinds)] : requiredEvidenceKinds(line)
    };
  });
}

export function normalizeAnalysisList(value: unknown) {
  if (Array.isArray(value)) return value.map((item) => typeof item === "string" ? item : JSON.stringify(item));
  if (typeof value === "string") return value.trim() ? [value] : value;
  if (!value || typeof value !== "object") return value;
  return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => {
    if (Array.isArray(item)) return item.map((entry) => `${key}: ${typeof entry === "string" ? entry : JSON.stringify(entry)}`);
    return [`${key}: ${typeof item === "string" ? item : JSON.stringify(item)}`];
  });
}

export const analysisSchema = z.object({
  deliveryProfile: deliveryProfileCandidateSchema.optional(),
  projectKind: z.enum(["game", "web-app", "mobile-app", "saas", "existing-project", "website", "other"]),
  projectName: z.string().trim().min(1).max(40),
  projectType: z.string().min(1),
  summary: z.string().min(1),
  coreLoop: z.preprocess(normalizeAnalysisList, z.array(z.string()).min(1)),
  users: z.preprocess(normalizeAnalysisList, z.array(z.string())),
  scope: z.preprocess(normalizeAnalysisList, z.array(z.string()).min(1)),
  missing: z.preprocess(normalizeAnalysisList, z.array(z.string())),
  questions: z.preprocess(normalizeAnalysisList, z.array(z.string())),
  confidence: z.number().min(0).max(1)
});

export function normalizePrototypeExpectedAttribute(value: unknown) {
  if (typeof value !== "string") return value;
  const source = value.trim();
  if (!source) return value;
  try {
    const parsed = JSON.parse(source) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* continue with compact name=value syntax */ }
  const separator = source.includes("=") ? source.indexOf("=") : source.indexOf(":");
  if (separator <= 0 || separator >= source.length - 1) return value;
  const name = source.slice(0, separator).trim();
  const attributeValue = source.slice(separator + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  return name && attributeValue ? { name, value: attributeValue } : value;
}

export const prototypeExpectedAttributeSchema = z.preprocess(normalizePrototypeExpectedAttribute, z.object({ name: z.string().trim().min(1).max(100), value: z.string().max(1000) }).strict().optional());

export const prototypeExpectedSchema = z.object({ selector: z.string().trim().min(1).max(300), text: z.string().max(1000).optional(), value: z.string().max(1000).optional(), hidden: z.boolean().optional(), attribute: prototypeExpectedAttributeSchema }).strict();

export const prototypeInteractionStepSchema = z.object({
  action: z.enum(PROTOTYPE_INTERACTION_ACTIONS),
  selector: z.string().trim().min(1).max(300),
  value: z.string().max(1000).optional(),
  expected: prototypeExpectedSchema.optional()
}).strict().superRefine((step, context) => {
  if (step.action === "click" && step.value !== undefined) context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "click 不接受 value；填写控件请使用 input" });
  if (step.action === "assert" && (!step.expected || step.value !== undefined)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["expected"], message: "assert 必须提供 expected，且只读取状态" });
});

export const acceptanceEvidenceKindSchema = z.enum(["test", "build", "lint", "typecheck", "page", "browser", "api", "database"]);

export const deliverableItemsSchema = z.array(z.object({
    id: z.enum(["prd", "prototype", "technical", "plan", "task"]),
    title: z.string().min(1),
    lines: z.array(z.string()).min(1),
    acceptanceEvidenceMatrix: z.array(z.object({ criterion: z.string().trim().min(1).max(300), evidenceKinds: z.array(acceptanceEvidenceKindSchema).min(1).max(8) })).max(32).nullable().optional()
  }));

/**
 * A planning response may carry one canonical decision record alongside the
 * user-facing deliverables.  It is deliberately kept out of Deliverable so
 * existing persisted versions remain unchanged; the record gives the bounded
 * correction pass a stable source for recommendations, contracts and trade
 * offs instead of asking each document to invent them independently.
 */
// Preserve structured model examples losslessly, while keeping the canonical
// string contract consumed by document checks and existing persisted records.
const planningChoiceSchema = z.union([
  z.string().trim().min(1).max(8000),
  z.record(z.unknown()).refine(value => Object.keys(value).length > 0 && JSON.stringify(value).length <= 8000, "配置示例须为非空对象且最多8000字符").transform(value => JSON.stringify(value))
]);
const planningFactSchema = z.union([
  z.string().trim().min(1).max(1000),
  z.object({ source: z.string().trim().min(1).max(400), statement: z.string().trim().min(1).max(600) }).strict()
    .transform(value => `${value.statement}（来源：${value.source}）`).pipe(z.string().max(1000))
]);
export const planningMasterPlanSchema = z.object({
  recommendation: z.string().trim().min(1).max(1600),
  rationale: z.array(z.string().trim().min(1).max(600)).min(1).max(8),
  scope: z.object({
    included: z.array(z.string().trim().min(1).max(300)).min(1).max(24),
    excluded: z.array(z.string().trim().min(1).max(300)).max(24)
  }).strict(),
  decisions: z.array(z.object({
    area: z.string().trim().min(1).max(120),
    choice: planningChoiceSchema,
    reason: z.string().trim().min(1).max(600),
    alternatives: z.array(z.string().trim().min(1).max(300)).max(6)
  }).strict()).min(1).max(16),
  modules: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    responsibility: z.string().trim().min(1).max(500),
    inputs: z.array(z.string().trim().min(1).max(240)).max(12),
    outputs: z.array(z.string().trim().min(1).max(240)).max(12),
    boundary: z.string().trim().min(1).max(500)
  }).strict()).min(1).max(24),
  contracts: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    input: z.string().trim().min(1).max(1000),
    output: z.string().trim().min(1).max(1000),
    errors: z.array(z.string().trim().min(1).max(300)).max(12)
  }).strict()).min(1).max(16),
  flow: z.array(z.object({
    // A canonical positive integer string is transport noise, not a new design decision.
    step: z.preprocess(value => typeof value === "string" && /^[1-9]\d?$/.test(value) ? Number(value) : value, z.number().int().min(1).max(32)),
    actor: z.string().trim().min(1).max(120),
    action: z.string().trim().min(1).max(500),
    result: z.string().trim().min(1).max(500),
    failure: z.string().trim().min(1).max(500)
  }).strict()).min(2).max(32),
  failureRecovery: z.array(z.string().trim().min(1).max(600)).min(1).max(12),
  milestone: z.object({
    goal: z.string().trim().min(1).max(500),
    proof: z.string().trim().min(1).max(500),
    checks: z.array(z.string().trim().min(1).max(300)).min(1).max(12)
  }).strict(),
  facts: z.array(planningFactSchema).min(1).max(24),
  assumptions: z.array(z.string().trim().min(1).max(600)).max(24)
}).strict();

export const prototypeBriefPageSchema = z.object({
  id: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(120),
  purpose: z.string().trim().min(1).max(300),
  route: z.string().trim().min(1).max(160),
  primaryAction: z.string().trim().min(1).max(160).optional(),
  relatedPages: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  section: z.string().trim().min(1).max(80).optional(),
  parent: z.string().trim().min(1).max(80).optional(),
  isNavHidden: z.boolean().optional()
});

export function normalizePrototypeBriefList(value: unknown) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return value.trim() ? [value] : value;
  if (!value || typeof value !== "object") return value;
  return Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    if (typeof item === "string") return `${key}: ${item}`;
    return `${key}: ${JSON.stringify(item)}`;
  });
}

export function clampPrototypeBriefString(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : value;
}

export function clampPrototypeBriefList(value: unknown, maxLength: number, maxItems: number) {
  const normalized = normalizePrototypeBriefList(value);
  if (!Array.isArray(normalized)) return normalized;
  return normalized
    .slice(0, maxItems)
    .map((item) => clampPrototypeBriefString(item, maxLength));
}

export function normalizePrototypeBrief(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const brief = value as Record<string, unknown>;
  const pageMap = Array.isArray(brief.pageMap)
    ? brief.pageMap.slice(0, 24).map((page, idx) => {
      if (!page || typeof page !== "object" || Array.isArray(page)) return page;
      const item = page as Record<string, unknown>;
      const rawId = item.id || `page-${idx + 1}`;
      const rawTitle = item.title || item.name || item.label || item.page;
      return {
        ...item,
        id: clampPrototypeBriefString(rawId, 80),
        title: clampPrototypeBriefString(rawTitle, 120),
        purpose: clampPrototypeBriefString(item.purpose || item.description || item.summary || item.entry || rawTitle, 300),
        // A missing route is a planning error, not evidence for another HTML page.
        route: clampPrototypeBriefString(item.route || item.path, 160),
        primaryAction: clampPrototypeBriefString(item.primaryAction || item.action || (Array.isArray(item.actions) ? item.actions[0] : undefined), 160),
        relatedPages: clampPrototypeBriefList(item.relatedPages, 80, 12),
        section: clampPrototypeBriefString(item.section || item.group || item.category, 80),
        parent: clampPrototypeBriefString(item.parent || item.parentId, 80),
        isNavHidden: typeof item.isNavHidden === "boolean" ? item.isNavHidden : (typeof item.hidden === "boolean" ? item.hidden : undefined)
      };
    })
    : brief.pageMap;
  const states = Array.isArray(brief.states)
    ? brief.states.slice(0, 24).map((state, index) => {
      if (typeof state === "string" && state.trim()) {
        const [label] = state.split(/[：:]/, 1);
        return { id: `state-${index + 1}`, label: label.trim().slice(0, 120), description: state.trim().slice(0, 300), required: true };
      }
      if (!state || typeof state !== "object" || Array.isArray(state)) return state;
      const item = state as Record<string, unknown>;
      return {
        ...item,
        id: clampPrototypeBriefString(item.id, 80),
        label: clampPrototypeBriefString(item.label, 120),
        description: clampPrototypeBriefString(item.description, 300)
      };
    })
    : brief.states;
  const rawMacrostructure = typeof brief.macrostructure === "string" ? brief.macrostructure.trim() : "";
  const macrostructure = (PROTOTYPE_MACROSTRUCTURES as readonly string[]).includes(rawMacrostructure)
    ? rawMacrostructure
    : undefined;
  return {
    ...brief,
    ...(macrostructure ? { macrostructure } : { macrostructure: undefined }),
    productType: clampPrototypeBriefString(brief.productType, 80),
    audience: clampPrototypeBriefList(brief.audience, 160, 12),
    goal: clampPrototypeBriefString(brief.goal, 500),
    pageMap,
    states,
    visualDirection: normalizePrototypeBriefVisualDirection(brief.visualDirection),
    acceptanceCriteria: clampPrototypeBriefList(brief.acceptanceCriteria, 300, 16)
  };
}

export function normalizePrototypeBriefVisualDirection(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const direction = value as Record<string, unknown>;
  const limits: Record<string, [number, number]> = {
    principles: [200, 12],
    palette: [160, 12],
    typography: [160, 12],
    layout: [200, 12],
    components: [200, 16]
  };
  return Object.fromEntries(Object.entries(limits).map(([key, [maxLength, maxItems]]) => [key, clampPrototypeBriefList(direction[key], maxLength, maxItems)]));
}

export const prototypeInteractionsSchema = z.array(z.object({
      id: z.string().trim().min(1).max(80),
      label: z.string().trim().min(1).max(120),
      description: z.string().trim().min(1).max(300),
      requirementIds: z.array(z.string().trim().min(1).max(80)).min(1).max(16).optional(),
      stateId: z.string().trim().min(1).max(80).optional(),
      moduleIds: z.array(z.string().trim().min(1).max(100)).min(1).max(16).optional(),
      fileDependencies: z.array(z.string().trim().min(1).max(200)).min(1).max(64).optional(),
      viewports: z.array(z.enum(["desktop", "mobile", "tablet"])).min(1).max(3).optional(),
      journey: z.object({ goal: z.string().trim().min(1).max(300), outcome: z.string().trim().min(1).max(300), checkpoints: z.array(z.object({ requirementId: z.string().trim().min(1).max(80), step: z.number().int().min(1).max(MAX_PROTOTYPE_INTERACTION_STEPS) })).min(1).max(MAX_PROTOTYPE_JOURNEY_CHECKPOINTS).optional() }).optional(),
      steps: z.array(prototypeInteractionStepSchema).max(MAX_PROTOTYPE_INTERACTION_STEPS),
      expected: prototypeExpectedSchema
    }).refine((item) => item.steps.some(step => step.action !== "assert") || Boolean(item.stateId), { path: ["steps"], message: "操作步骤不能为空，除非声明初始状态" })).min(1).max(MAX_PROTOTYPE_INTERACTIONS);

export const prototypeBriefContentSchema = {
  acceptancePlan: deliveryAcceptancePlanSchema.optional(),
  productType: z.string().trim().min(1).max(80),
  macrostructure: z.enum(PROTOTYPE_MACROSTRUCTURES).optional(),
  audience: z.array(z.string().trim().min(1).max(160)).min(1).max(12),
  goal: z.string().trim().min(1).max(500),
  pageMap: z.array(prototypeBriefPageSchema).min(1).max(24),
  states: z.array(z.object({
    id: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(300),
    required: z.boolean()
  })).min(1).max(24),
  visualDirection: z.preprocess(normalizePrototypeBriefVisualDirection, z.object({
    principles: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
    palette: z.array(z.string().trim().min(1).max(160)).min(1).max(12),
    typography: z.array(z.string().trim().min(1).max(160)).min(1).max(12),
    layout: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
    components: z.array(z.string().trim().min(1).max(200)).min(1).max(16)
  })),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(300)).min(1).max(16)
};

export const prototypeBriefSchema = z.discriminatedUnion("version", [
  z.object({ version: z.literal(1), ...prototypeBriefContentSchema }),
  z.object({
    version: z.literal(2),
    hostChecks: prototypeInteractionsSchema.optional(),
    stateCoverage: z.literal("required").optional(),
    ...prototypeBriefContentSchema,
    snapshotId: z.string().trim().min(8).max(80),
    createdAt: z.string().datetime(),
    facts: z.array(z.string().trim().min(1).max(500)).min(1).max(24),
    assumptions: z.array(z.string().trim().min(1).max(500)).max(24),
    modules: z.array(z.object({
      id: z.string().trim().min(1).max(100),
      pageId: z.string().trim().min(1).max(80),
      title: z.string().trim().min(1).max(120),
      purpose: z.string().trim().min(1).max(300)
    })).min(1).max(24),
    designSystem: z.object({
      source: z.enum(["selected", "starter", "project-derived"]),
      resourceId: z.string().trim().min(1).max(120).optional(),
      label: z.string().trim().min(1).max(160),
      version: z.union([z.string().trim().min(1).max(80), z.number()]).optional(),
      tokenFiles: z.array(z.string().trim().min(1).max(240)).max(24)
    }),
    assetBindings: z.array(z.object({
      source: z.enum(["selected-pack", "project-material"]),
      sourceId: z.string().trim().min(1).max(160),
      label: z.string().trim().min(1).max(160),
      files: z.array(z.string().trim().min(1).max(240)).max(80),
      required: z.boolean()
    })).max(24),
    interactionRequirements: z.array(z.object({ id: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(300), proof: z.enum(["operation", "primary-journey"]).optional() })).min(1).max(16),
    journeyCoverage: z.literal("required").optional(),
    journeyRequirementIds: z.array(z.string().trim().min(1).max(80)).min(1).max(16).optional(),
    viewports: z.array(z.object({
      id: z.enum(["desktop", "mobile"]),
      width: z.number().int().min(320).max(3840),
      height: z.number().int().min(480).max(2160),
      acceptanceCriteria: z.array(z.string().trim().min(1).max(300)).min(1).max(8)
    })).length(2)
  })
]);

// Planning owns one top-level acceptancePlan. The embedded plan is injected
// only after source/task validation and platform freezing; a Provider's nested
// copy must neither require platform fields nor become a second authority.
export const planningPrototypeBriefSchema = z.discriminatedUnion("version", [
  prototypeBriefSchema.options[0].omit({ acceptancePlan: true }),
  prototypeBriefSchema.options[1].omit({ acceptancePlan: true, hostChecks: true })
]);

export const prototypeArtifactSchema = z.object({
    contractVersion: z.literal(1),
    entryPath: z.string().trim().min(1).max(200),
    files: z.array(z.object({
      path: z.string().trim().min(1).max(200),
      mimeType: z.string().trim().min(1).max(100),
      encoding: z.literal("base64").optional(),
      content: z.string().min(1).max(12 * 1024 * 1024)
    }).refine(file => file.encoding === "base64" ? isRasterImage(file.mimeType) : file.content.length <= 500_000, "Invalid file encoding or text size")).min(1).max(MAX_PROTOTYPE_ARTIFACT_FILES),
    interactions: prototypeInteractionsSchema,
    brief: prototypeBriefSchema.optional()
  });

export const designSystemSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(300),
  tags: z.array(z.string().trim().min(1).max(30)).min(1).max(8),
  previewHtml: z.string().min(100),
  tokensCss: z.string().min(30),
  designMarkdown: z.string().min(100)
});

export const projectTemplateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(300),
  tags: z.array(z.string().trim().min(1).max(30)).min(1).max(8),
  projectType: z.enum(["auto", "website", "saas", "mobile", "game", "existing"]),
  starterPrompt: z.string().trim().min(20).max(1000),
  scope: z.array(z.string().trim().min(1).max(200)).min(1).max(30),
  deliverables: deliverableItemsSchema
});

export const prototypeConsistencyStatusSchema = z.enum(["passed", "attention", "failed"]);

export function normalizePrototypeReviewNote(value: unknown) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return String(value ?? "");
  const note = value as Record<string, unknown>;
  for (const key of ["message", "issue", "description", "detail", "recommendation", "title"]) {
    if (typeof note[key] === "string" && note[key].trim()) return note[key];
  }
  return JSON.stringify(value);
}

export const prototypeReviewNotesSchema = z.preprocess(
  (value) => Array.isArray(value) ? value.map(normalizePrototypeReviewNote).filter(Boolean) : value,
  z.array(z.string()).max(12).default([])
);

export const prototypeConsistencyCheckSchema = z.object({ status: prototypeConsistencyStatusSchema, evidence: z.array(z.string()).min(1).max(8), issues: prototypeReviewNotesSchema });

export const prototypeConsistencySchema = z.object({
  overall: z.union([prototypeConsistencyStatusSchema, prototypeConsistencyCheckSchema]),
  checks: z.object({ structure: prototypeConsistencyCheckSchema, interactions: prototypeConsistencyCheckSchema, states: prototypeConsistencyCheckSchema }),
  evidence: z.array(z.string()).max(12).default([]),
  issues: prototypeReviewNotesSchema,
  recommendations: prototypeReviewNotesSchema
}).transform((value) => ({
  ...value,
  overall: typeof value.overall === "string" ? value.overall : value.overall.status,
  evidence: value.evidence.length ? value.evidence : Object.values(value.checks).flatMap((check) => check.evidence).slice(0, 12),
  issues: value.issues.length || typeof value.overall === "string" ? value.issues : value.overall.issues
}));

export const prototypeVisualReviewSchema = z.object({
  requirementAssessments: prototypeRequirementAssessmentsSchema.optional(),
  overall: z.union([prototypeConsistencyStatusSchema, prototypeConsistencyCheckSchema]),
  checks: z.object({
    hierarchy: prototypeConsistencyCheckSchema,
    productFit: prototypeConsistencyCheckSchema,
    completeness: prototypeConsistencyCheckSchema,
    responsive: prototypeConsistencyCheckSchema
  }),
  evidence: z.array(z.string()).max(12).default([]),
  issues: prototypeReviewNotesSchema,
  recommendations: prototypeReviewNotesSchema,
  findings: z.preprocess(
    (value) => Array.isArray(value) ? value.map(normalizePrototypeVisualFinding).filter(Boolean) : value,
    z.array(z.object({
      id: z.string().trim().min(1).max(80),
      severity: z.enum(["blocker", "high", "medium", "low"]),
      category: z.enum(["hierarchy", "productFit", "completeness", "responsive"]),
      resolution: z.enum(["code", "asset", "preference"]),
      resolutionInferred: z.boolean().optional(),
      viewport: z.enum(["desktop", "mobile", "both"]).optional(),
      target: z.string().trim().max(300).optional(),
      requirementIds: z.array(z.string().trim().min(1).max(80)).max(16).optional(),
      moduleIds: z.array(z.string().trim().min(1).max(80)).max(16).optional(),
      suggestedFilePaths: z.array(z.string().trim().min(1).max(240)).max(16).optional(),
      verificationCommands: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
      evidence: z.string().trim().min(1).max(600),
      issue: z.string().trim().min(1).max(600),
      recommendation: z.string().trim().max(600)
    })).max(24).default([])
  ),
  findingAssessments: z.array(z.object({
    findingId: z.string().trim().min(1).max(80),
    status: z.enum(["resolved", "unresolved"]),
    evidence: z.string().trim().min(1).max(600),
    recommendation: z.string().trim().max(600).optional()
  })).max(24).default([])
}).transform((value) => ({
  ...value,
  overall: typeof value.overall === "string" ? value.overall : value.overall.status,
  evidence: value.evidence.length ? value.evidence : (typeof value.overall === "object" && value.overall.evidence?.length ? value.overall.evidence : Object.values(value.checks).flatMap((check) => check.evidence)).slice(0, 12),
  issues: value.issues.length || typeof value.overall === "string" ? value.issues : (value.overall.issues || [])
}));

/** Normalize older/provider-specific finding shapes without losing actionable context. */
export function normalizePrototypeVisualFinding(value: unknown, index = 0) {
  if (typeof value === "string" && value.trim()) {
    return { id: `finding-${index + 1}`, severity: "medium", category: "completeness", resolution: visualFindingResolution(value), resolutionInferred: true, evidence: value.trim(), issue: value.trim(), recommendation: "" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const finding = value as Record<string, unknown>;
  const text = (keys: string[], fallback = "") => keys.map((key) => finding[key]).find((candidate): candidate is string => typeof candidate === "string" && !!candidate.trim())?.trim() || fallback;
  const rawSeverity = text(["severity", "priority"], "medium").toLowerCase();
  const severity = rawSeverity === "critical" || rawSeverity === "urgent" ? "blocker" : ["blocker", "high", "medium", "low"].includes(rawSeverity) ? rawSeverity : "medium";
  const rawCategory = text(["category", "check", "area"], "completeness");
  const category = (["hierarchy", "productFit", "completeness", "responsive"] as const).includes(rawCategory as never) ? rawCategory : "completeness";
  const rawViewport = text(["viewport", "view"], "").toLowerCase();
  const viewport = (["desktop", "mobile", "both"] as const).includes(rawViewport as never) ? rawViewport : undefined;
  const issue = text(["issue", "problem", "description", "message"]);
  if (!issue) return undefined;
  const rawResolution = text(["resolution", "resolutionType", "type", "kind"], "").toLowerCase();
  const resolutionExplicit = (["code", "asset", "preference"] as const).includes(rawResolution as never);
  const resolution = resolutionExplicit ? rawResolution : visualFindingResolution(`${issue} ${text(["recommendation", "fix", "action"], "")}`, category);
  const ids = (keys: string[]) => {
    const raw = keys.map((key) => finding[key]).find((candidate) => Array.isArray(candidate) || typeof candidate === "string");
    const values = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[，,]/) : [];
    return [...new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))].slice(0, 16);
  };
  const requirementIds = ids(["requirementIds", "requirement_ids", "requirements"]);
  const moduleIds = ids(["moduleIds", "module_ids", "modules"]);
  const list = (keys: string[], max: number) => {
    const raw = keys.map((key) => finding[key]).find((candidate) => Array.isArray(candidate) || typeof candidate === "string");
    const values = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,，]/) : [];
    return [...new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))].slice(0, max);
  };
  const suggestedFilePaths = list(["suggestedFilePaths", "suggested_file_paths", "files", "filePaths"], 16);
  const verificationCommands = list(["verificationCommands", "verification_commands", "commands", "checks"], 12);
  return { id: text(["id", "key"], `finding-${index + 1}`), severity, category, resolution, ...(!resolutionExplicit ? { resolutionInferred: true } : {}), ...(viewport ? { viewport } : {}), ...(text(["target", "selector", "file"]) ? { target: text(["target", "selector", "file"]) } : {}), ...(requirementIds.length ? { requirementIds } : {}), ...(moduleIds.length ? { moduleIds } : {}), ...(suggestedFilePaths.length ? { suggestedFilePaths } : {}), ...(verificationCommands.length ? { verificationCommands } : {}), evidence: text(["evidence", "observed"], issue), issue, recommendation: text(["recommendation", "fix", "action"], "") };
}

export function visualFindingResolution(text: string, category: string = "completeness") {
  if (/(?:缺少|替换|补充).{0,12}(?:素材|图片|照片|摄影|图像|asset|image|photo)|(?:素材|图片|照片|摄影|图像|asset|image|photo).{0,12}(?:缺失|占位|placeholder)/i.test(text)) return "asset";
  if (category === "hierarchy" && /(?:偏好|风格|审美|氛围|调性|taste|aesthetic|preference)/i.test(text)) return "preference";
  return "code";
}
