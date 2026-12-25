import type { DeliveryProfile } from "./delivery-profile";
export type ProjectType = "auto" | "website" | "saas" | "mobile" | "game" | "existing";

export type MaterialType = "idea" | "document" | "prototype" | "code" | "asset";
export type MaterialPurpose = "constraint" | "asset" | "reference";
export type MaterialSourceKind = "document" | "repository" | "prototype" | "asset" | "link" | "note";
export type OfficialMaterialCategory = "asset-kit" | "image" | "illustration" | "icon" | "ui-kit" | "page-kit" | "theme-kit";

export type OfficialMaterialFile = {
  encoding?: "base64";
  path: string;
  label: string;
  mimeType: string;
  role: "preview" | "spec" | "tokens" | "component" | "asset" | "template";
  size: number;
  content: string;
};

export type Material = {
  imageMapping?: ImageAssetMapping;
  type: MaterialType;
  purpose?: MaterialPurpose;
  sourceKind?: MaterialSourceKind;
  sourceUrl?: string;
  workspaceMaterialId?: string;
  officialMaterialId?: string;
  designSystemId?: string;
  officialFiles?: OfficialMaterialFile[];
  label: string;
  content?: string;
  id?: string;
  name?: string;
  size?: number;
  mimeType?: string;
  createdAt?: string;
  storageKey?: string;
  version?: number;
  updatedAt?: string;
};

export type ImageAssetMapping = {
  title: string;
  category: string;
  gallery: string;
  order: number;
  alt: string;
  source: string;
  kind: "photograph" | "illustration" | "generated";
};

export type OfficialMaterial = Material & {
  id: string;
  category: OfficialMaterialCategory;
  description: string;
  tags: string[];
  itemCount: number;
  itemLabel: string;
  dimensions?: string;
  release: string;
  previewPath: string;
  /** Static card preview; deliberately excluded from the material file list. */
  thumbnailPath?: string;
  templateProfile?: {
    category: "website" | "saas" | "data" | "collaboration" | "commerce" | "mobile" | "ai";
    useCase: string;
    interactionFocus: string[];
    mobileSupport: boolean;
  };
  files: OfficialMaterialFile[];
};

export type PrototypeGenerationResource = {
  id: string;
  source: "official" | "design-system" | "starter" | "company-template";
  kind: "starter" | "design-system" | "asset-pack";
  label: string;
  description: string;
  version: string | number;
  files: OfficialMaterialFile[];
};

export type CompanyTemplate = {
  id: string;
  name: string;
  version: number;
  capability: "code" | "visual";
  files: OfficialMaterialFile[];
  manifest: {
    entryPath?: string;
    framework: string;
    preserve: string[];
    replace: string[];
  };
  createdAt: string;
  updatedAt: string;
};

export type CompanyTemplateInput = {
  name: string;
  files: Array<Pick<OfficialMaterialFile, "path" | "mimeType" | "content"> & { encoding?: "base64" }>;
  preserve?: string[];
  replace?: string[];
};

export type PrototypeGenerationInput = {
  visualMode?: "auto" | "editorial" | "product" | "expressive";
  variantCount?: 1 | 2;
  starterId?: string;
  designSystem?: { source: "official" | "design-system"; id: string };
  assetPackIds?: string[];
  assetPackFilePaths?: Record<string, string[]>;
  request?: string;
};

export type PrototypeGenerationContext = {
  selectedAt: string;
  visualMode?: "auto" | "editorial" | "product" | "expressive";
  variantCount?: 1 | 2;
  request?: string;
  starter?: PrototypeGenerationResource;
  designSystem?: PrototypeGenerationResource;
  assetPacks: PrototypeGenerationResource[];
};

export type PrototypeBriefPage = {
  id: string;
  title: string;
  purpose: string;
  route: string;
  primaryAction?: string;
  relatedPages?: string[];
  section?: string;
  parent?: string;
  isNavHidden?: boolean;
};

export type PrototypeBriefState = {
  id: string;
  label: string;
  description: string;
  required: boolean;
};

export type PrototypeMacrostructure =
  | "workbench"
  | "catalogue"
  | "stat-led"
  | "narrative-workflow"
  | "canvas-loop"
  | "split-inspector";

export type PrototypeBriefBase = {
  /** Explicit ownership for new plans; absent on historical frozen artifacts. */
  acceptancePlan?: DeliveryAcceptancePlan;
  productType: string;
  /** Task skeleton decoupled from visual theme tokens and starter chrome. */
  macrostructure?: PrototypeMacrostructure;
  audience: string[];
  goal: string;
  pageMap: PrototypeBriefPage[];
  states: PrototypeBriefState[];
  visualDirection: {
    principles: string[];
    palette: string[];
    typography: string[];
    layout: string[];
    components: string[];
  };
  acceptanceCriteria: string[];
};

export type PrototypeBriefModule = {
  id: string;
  pageId: string;
  title: string;
  purpose: string;
};

export type PrototypeBriefAssetBinding = {
  source: "selected-pack" | "project-material";
  sourceId: string;
  label: string;
  files: string[];
  required: boolean;
};

export type PrototypeBriefViewport = {
  id: "desktop" | "mobile";
  width: number;
  height: number;
  acceptanceCriteria: string[];
};

export type PrototypeBriefInteractionRequirement = {
  id: string;
  label: string;
  /** Frozen planning intent; omission preserves legacy operation semantics. */
  proof?: "operation" | "primary-journey";
};

export type PrototypeBrief = PrototypeBriefBase & ({
  version: 1;
} | {
  version: 2;
  hostChecks?: PrototypeInteraction[];
  /** Opt-in strict state coverage; older frozen snapshots omit this field. */
  stateCoverage?: "required";
  /** New generation runs require a complete journey; old snapshots stay readable. */
  journeyCoverage?: "required";
  /** Ordered core-loop requirements for new snapshots; legacy snapshots omit it. */
  journeyRequirementIds?: string[];
  snapshotId: string;
  createdAt: string;
  facts: string[];
  assumptions: string[];
  modules: PrototypeBriefModule[];
  designSystem: {
    source: "selected" | "starter" | "project-derived";
    resourceId?: string;
    label: string;
    version?: string | number;
    tokenFiles: string[];
  };
  assetBindings: PrototypeBriefAssetBinding[];
  interactionRequirements: PrototypeBriefInteractionRequirement[];
  viewports: PrototypeBriefViewport[];
});

export type PrototypeStarter = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: "draft" | "published";
  sourceProjectId: string;
  sourceProjectName: string;
  artifact: PrototypeArtifact;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  source: {
    providerId: string;
    providerName: string;
    model?: string;
  };
  isSanitized?: boolean;
  sanitizationSummary?: {
    replacedTermsCount: number;
    sanitizedFiles: string[];
    generatedStarterDoc: boolean;
  };
};

export type DesignSystem = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: "draft" | "published";
  sourceProjectId: string;
  sourceProjectName: string;
  files: OfficialMaterialFile[];
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  source: {
    providerId: string;
    providerName: string;
    model?: string;
  };
};

export type ProjectTemplate = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: "draft" | "published";
  sourceProjectId: string;
  sourceProjectName: string;
  projectType: ProjectType;
  starterPrompt: string;
  scope: string[];
  deliverables: Array<Pick<Deliverable, "id" | "title" | "lines">>;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  source: {
    providerId: string;
    providerName: string;
    model?: string;
  };
};

export type MaterialSnapshot = {
  imageMapping?: ImageAssetMapping;
  materialId: string;
  version: number;
  type: MaterialType;
  purpose?: MaterialPurpose;
  sourceKind?: MaterialSourceKind;
  sourceUrl?: string;
  label: string;
  name?: string;
  size?: number;
  mimeType?: string;
  content?: string;
  storageKey?: string;
  officialFiles?: OfficialMaterialFile[];
  capturedAt: string;
};

export type MaterialStorageStats = {
  materialCount: number;
  currentVersions: number;
  historyVersions: number;
  taskSnapshots: number;
  storedFiles: number;
  totalBytes: number;
};

export type MaterialVersionComparison = {
  binary: boolean;
  fromVersion: number;
  toVersion: number;
  summary: string;
  diff: string;
};

export type ResourceReference = { kind: "workspace" | "official" | "design-system"; id: string };

export type ProjectInput = {
  idea: string;
  projectType: ProjectType;
  materials: Array<Material & { contentBase64?: string }>;
  companyTemplateId?: string;
};

export type WorkflowStageId = "discovery" | "planning" | "prototype" | "implementation" | "verification" | "repair" | "handoff";

export type WorkflowReference = {
  workflowId: string;
  workflowVersion: number;
  stageId: WorkflowStageId;
  skillName: string;
  skillVersion: number;
  checksum: string;
  selectedSkills?: Array<{ id: string; version: number; checksum: string; reason: string }>;
};

export type WorkflowSkillReferenceFile = { path: string; content: string };

export type AppliedEvolutionRuleRecord = {
  id: string;
  targetType: "skill" | "starter";
  targetId: string;
  category: "negative-constraint" | "contract-preservation" | "validation-prerequisite";
  ruleVersion: string;
  appliedAt: string;
};

export type WorkflowSkillSnapshot = WorkflowReference & {
  instructions: string;
  references: WorkflowSkillReferenceFile[];
  capturedAt: string;
  specialistSkills?: Array<{ id: string; version: number; checksum: string; reason: string; instructions: string; references: WorkflowSkillReferenceFile[] }>;
};

export type ProjectAnalysis = {
  deliveryProfile?: DeliveryProfile;
  projectKind: "game" | "web-app" | "mobile-app" | "saas" | "existing-project" | "website" | "other";
  projectName?: string;
  projectType: string;
  summary: string;
  coreLoop: string[];
  users: string[];
  scope: string[];
  missing: string[];
  questions: string[];
  confidence: number;
  source: {
    providerId: string;
    providerName: string;
    model?: string;
    role?: AgentRole;
    routeReason?: string;
    createdAt: string;
    workflow?: WorkflowReference;
  };
};

export type ProjectTruthPhase = "discovery" | "context-ready" | "implementing" | "verifying" | "stale" | "blocked" | "completed";

export type ProjectTruthSource = {
  id: string;
  kind: "analysis" | "material" | "deliverable" | "revision" | "agent-task" | "runtime";
  label: string;
  refId?: string;
  detail: string;
  updatedAt: string;
};

export type ProjectTruth = {
  version: 1;
  goal: string;
  nonGoals: string[];
  confirmedRequirements: string[];
  constraints: string[];
  assumptions: string[];
  openQuestions: string[];
  acceptanceCriteria: string[];
  currentState: {
    phase: ProjectTruthPhase;
    label: string;
    detail: string;
    updatedAt: string;
  };
  sources: ProjectTruthSource[];
  updatedAt: string;
};

export type ProjectTraceabilityTask = {
  id: string;
  title: string;
  status: AgentTaskStatus;
  files: string[];
  validations: Array<Pick<ValidationResult, "kind" | "status" | "command">>;
  acceptanceCriteria: Array<{ id: string; label: string; category: "requirement" | "process"; status: "passed" | "gap"; requiredEvidenceKinds: Array<ValidationResult["kind"] | "page" | "browser" | "api" | "database">; evidenceKinds: Array<ValidationResult["kind"] | "page" | "browser" | "api" | "database">; validationKinds: ValidationResult["kind"][] }>;
  stale?: StaleMarker;
};

export type ProjectTraceabilityRequirement = {
  id: string;
  label: string;
  source: "project-scope" | "core-loop";
  tasks: ProjectTraceabilityTask[];
};

export type ProjectTraceability = {
  version: 1;
  updatedAt: string;
  requirements: ProjectTraceabilityRequirement[];
  unlinkedTasks: ProjectTraceabilityTask[];
  summary: {
    requirementCount: number;
    linkedRequirementCount: number;
    verifiedRequirementCount: number;
    taskCount: number;
    fileCount: number;
    validationCount: number;
    staleObjectCount: number;
  };
};

export type ProjectEvaluationStatus = "passed" | "attention" | "failed" | "gap";
export type ProjectEvaluationItemId = "requirement-coverage" | "prototype-consistency" | "functionality" | "page-runtime" | "api-health" | "data-persistence" | "tests" | "build";
export type ProjectEvaluationItem = {
  id: ProjectEvaluationItemId;
  label: string;
  status: ProjectEvaluationStatus;
  detail: string;
  evidence: string[];
  updatedAt?: string;
};
export type ProjectEvaluation = {
  version: 1;
  status: ProjectEvaluationStatus;
  items: ProjectEvaluationItem[];
  gaps: string[];
  updatedAt: string;
};

export type ProjectAcceptanceAuditTask = {
  id: string;
  title: string;
  status: AgentTaskStatus;
  sourcePrototypeVersion?: number;
  currentPrototypeVersion?: number;
  interactionCount: number;
  matrixStatus: "present" | "missing" | "not-required";
  browserCriterionIds: string[];
  mappedCriterionIds: string[];
  /** Explicit host-bound task tests, distinct from prototype interaction mappings. */
  taskTestCriterionIds?: string[];
  evidencedCriterionIds: string[];
  gaps: string[];
};

export type ProjectAcceptanceAudit = {
  version: 1;
  status: "passed" | "gap";
  prototypeVersion?: number;
  prototypeInteractionCount: number;
  /** Historical execution contexts stay visible as drift, never as current coverage. */
  versionDrift?: {
    currentPrototypeVersion?: number;
    currentTaskPackageVersion?: number;
    /** The current task package may already be rebuilt and waiting for human review. */
    currentTaskPackageStatus?: Deliverable["status"];
    /** The next user action for the current task package, never an automatic approval. */
    taskPackageAction?: "review" | "rebuild";
    tasks: Array<{
      id: string;
      title: string;
      sourcePrototypeVersion?: number;
      sourceDeliverableVersion?: number;
      reason: string;
    }>;
    rebuildHint: string;
    nextActionHint?: string;
  };
  summary: {
    currentTaskCount: number;
    contractTaskCount: number;
    matrixTaskCount: number;
    browserCriterionCount: number;
    mappedCriterionCount: number;
    taskTestCriterionCount?: number;
    evidencedCriterionCount: number;
  };
  tasks: ProjectAcceptanceAuditTask[];
  gaps: string[];
  checkedAt: string;
};

export type TaskPackageRebuildResult = {
  deliverable: Deliverable;
  previousVersion?: number;
  prototypeVersion?: number;
  revisionId: string;
};

export type ProjectReleaseReadinessAction = "prototype" | "tasks" | "runtime" | "settings" | "files";
export type ProjectReleaseReadinessItem = {
  id: "prototype-quality" | "prototype-runtime" | "implementation-coverage" | "agent-runtime" | "browser-automation" | "workspace" | "verification";
  label: string;
  status: "passed" | "blocked" | "attention";
  detail: string;
  action: ProjectReleaseReadinessAction;
  taskId?: string;
};
export type ProjectReleaseReadiness = {
  version: 1;
  status: "ready" | "blocked";
  summary: { passed: number; total: number };
  items: ProjectReleaseReadinessItem[];
  checkedAt: string;
};

export type Project = {
  id: string;
  name: string;
  /** Verbatim initial request; later confirmed scope and revisions take precedence. Legacy projects may omit it. */
  sourceIdea?: string;
  agentWorkspace?: boolean;
  nativeWorkspace?: boolean;
  workspaceAcceptance?: import("./workspace-acceptance").WorkspaceAcceptancePlan;
  nativeWorkspaceThreadResetAt?: string;
  memory?: import("./project-memory").ProjectMemory;
  selectedStarter?: { id: string; label: string };
  /** Primary product projects are developed normally; fixtures only verify the execution chain. */
  role?: "primary-product" | "acceptance-fixture";
  type: string;
  summary: string;
  scope: string[];
  missing: string[];
  materials: Material[];
  companyTemplate?: CompanyTemplate;
  analysis: ProjectAnalysis;
  truth?: ProjectTruth;
  createdAt: string;
  updatedAt?: string;
  workspacePath?: string;
  runtimeConfig?: ProjectRuntimeConfig;
  /** MCP services explicitly allowed for this project; omitted means all verified services. */
  mcpAllowedServerIds?: string[];
  /** Derived lightweight progress indicator for project list cards (never persisted). */
  progressSummary?: string;
};

export type ProjectRuntimeConfig = {
  providerId: AgentProfile["id"] | "";
  workspacePath: string;
  startCommand?: string;
  port?: number;
  pageCheckPath?: string;
  apiHealthCheckPath?: string;
  databaseCheckCommand?: string;
  testCommand: string;
  buildCommand: string;
  lintCommand: string;
  typecheckCommand: string;
};

export type ImplementationTarget = "auto" | "html" | "react" | "next" | "vue";
export type ProjectImplementationMode = "explore" | "delivery";
export type AcceptanceEvidenceKind = ValidationResult["kind"] | "page" | "browser" | "api" | "database";
export type AcceptanceEvidenceMatrixItem = { criterion: string; evidenceKinds: AcceptanceEvidenceKind[] };
export type DeliveryRequirementSource = {
  id: string;
  origin: "scope" | "core-loop";
  label: string;
  required: boolean;
};
export type DeliveryAcceptancePlan = {
  sources: DeliveryRequirementSource[];
  assignments: Array<{
    sourceId: string;
    prototypeRequirementIds: string[];
    prototypeExclusionReason?: string;
    implementation: Array<{ taskId: string; evidenceKinds: AcceptanceEvidenceKind[] }>;
    implementationDeferredReason?: string;
  }>;
  prototypeRequirements: PrototypeBriefInteractionRequirement[];
  journeyRequirementIds: string[];
  /** Independent single-action tools need not be glued into an artificial journey. */
  journeyExclusionReason?: string;
  /** Platform-frozen text bindings prevent an edited T01 from inheriting old coverage. */
  taskBindings: Array<{ taskId: string; criterion: string }>;
};
export type AgentTaskAcceptanceEvidenceMatrixItem = { criterionId: string; requiredEvidenceKinds: AcceptanceEvidenceKind[] };
export type PrototypeInteractionAcceptanceMapping = { interactionId: string; acceptanceCriterionIds: string[] };
/** Structured verification intent extracted from a task-package line.
 *
 * The human-facing task line remains the source text, but this field gives the
 * review and execution layers a stable place to show what evidence is needed
 * without having to re-parse free-form text in every consumer.
 */
export type TaskVerificationRequirement = {
  taskIndex: number;
  instruction: string;
  /** A concrete shell command when the task line contains one; never guessed. */
  command?: string;
  /** Non-command checks such as browser/API/page/database observations. */
  checks?: string[];
  evidenceKinds: AcceptanceEvidenceKind[];
  status: "specified" | "missing";
};

export type Deliverable = {
  /** Set on a document version explicitly restored from a historical snapshot. */
  restoredFromVersion?: number;
  id: "prd" | "prototype" | "technical" | "plan" | "task";
  title: string;
  lines: string[];
  markdownFile?: { kind: "proposal" | "prd" | "technical" | "plan"; fileName: string; sha256: string };
  artifact?: PrototypeArtifact;
  version?: number;
  status?: "draft" | "review" | "approved" | "changes-requested";
  reviewReason?: string;
  updatedAt?: string;
  linkedTaskIds?: string[];
  executionStatus?: "idle" | "queued" | "running" | "awaiting-review" | "blocked" | "completed";
  implementationTarget?: ImplementationTarget;
  implementationMode?: ProjectImplementationMode;
  acceptanceEvidenceMatrix?: AcceptanceEvidenceMatrixItem[];
  acceptancePlan?: DeliveryAcceptancePlan;
  verificationRequirements?: TaskVerificationRequirement[];
  implementationContext?: Array<Pick<Deliverable, "id" | "title" | "lines" | "version">>;
  prototypeValidation?: PrototypeInteractionValidation;
  source?: {
    providerId: string;
    providerName: string;
    model?: string;
    role?: AgentRole;
    routeReason?: string;
    workflow?: WorkflowReference;
  };
};

export type PrototypeArtifact = {
  previewTiming?: { startedAt: string; readyAt: string };
  kind: "html";
  contractVersion?: 1;
  entryPath: string;
  files: Array<{
    encoding?: "base64";
    path: string;
    mimeType: string;
    content: string;
  }>;
  interactions?: PrototypeInteraction[];
  brief?: PrototypeBrief;
  visualReview?: PrototypeVisualReview;
  visualReviewPending?: { requestedAt: string; reason: string };
  generationContext?: PrototypeGenerationContext;
  variants?: PrototypeArtifactVariant[];
  selectedVariantId?: string;
  repair?: {
    baseVersion: number;
    reviewCheckedAt: string;
    findings: PrototypeVisualFinding[];
    changedFiles: string[];
    validationImpact?: PrototypeRepairValidationImpact;
    wiring?: PrototypeWiringComparison;
  };
  generatedAt: string;
};

export type PrototypeFile = PrototypeArtifact["files"][number];

export type PrototypeQualityTier = "floor" | "reflex" | "finish";
export type PrototypeQualitySeverity = "blocker" | "warning" | "info";
export type PrototypeQualityFinding = {
  id: string;
  gate: string;
  tier: PrototypeQualityTier;
  severity: PrototypeQualitySeverity;
  blocking: boolean;
  message: string;
  recommendation?: string;
};
export type PrototypeQualityReport = {
  version: 1;
  passed: boolean;
  findings: PrototypeQualityFinding[];
  summary: {
    floorFails: number;
    reflexFindings: number;
    finishFindings: number;
  };
  checkedAt: string;
};
export type PrototypeWiringSnapshot = {
  links: string[];
  fields: string[];
  handlers: string[];
  selectors: string[];
  headings: string[];
};
export type PrototypeWiringComparison = {
  preserved: PrototypeWiringSnapshot;
  missing: Partial<PrototypeWiringSnapshot>;
  dropped: string[];
};

export type PrototypeFunctionalRepair = { request: string; filePaths: string[]; interactionIds: string[] };
export type PrototypeRepairInput = { version: number; reviewCheckedAt: string; findingIds: string[] } | ({ version: number } & PrototypeFunctionalRepair);

/**
 * A bounded quality-improvement attempt.  This is deliberately separate from
 * the provider/job implementation details so the UI, persistence layer and
 * future repair modes can share one lifecycle and one evidence record.
 */
export type ImprovementRunTrigger = "browser" | "visual" | "quality" | "provider";
export type ImprovementRunStatus = "queued" | "running" | "awaiting-validation" | "validated" | "promoted" | "failed" | "interrupted";
export type ImprovementRun = {
  id: string;
  projectId: string;
  baseVersion: number;
  candidateVersion?: number;
  trigger: ImprovementRunTrigger;
  findingIds: string[];
  allowedFiles: string[];
  acceptanceChecks: string[];
  maxAttempts: 1 | 2 | 3;
  timeoutMs: number;
  status: ImprovementRunStatus;
  evidence: {
    before: string[];
    after?: string[];
    regressions?: string[];
    quality?: PrototypeQualityReport;
    wiring?: PrototypeWiringComparison;
  };
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  error?: { code: string; message: string };
  /** The legacy repair/review job that currently executes this run. */
  jobId?: string;
};

export const PROTOTYPE_INTERACTION_ACTIONS = ["click", "input", "select", "assert"] as const;
export const MAX_PROTOTYPE_ARTIFACT_FILES = 64;

// Leave room for real menu/input/submit/query prerequisites; runner deadlines remain independent.
export const MAX_PROTOTYPE_INTERACTION_STEPS = 64;
export const MAX_PROTOTYPE_JOURNEY_CHECKPOINTS = 16;
export const MAX_PROTOTYPE_INTERACTIONS = 24;
export type PrototypeRepairPhase = "preparing" | "editing" | "validating" | "reviewing" | "saving";
export type PrototypeRepairActivity = { summary: string; at: string };
export type PrototypeRepairProgress = { phase: PrototypeRepairPhase; workspace?: string; activity?: PrototypeRepairActivity };
export type PrototypeRepairJob = {
  id: string;
  kind?: "repair" | "visual-review";
  projectId: string;
  baseVersion: number;
  findingIds: string[];
  functionalRepair?: PrototypeFunctionalRepair;
  status: "running" | "completed" | "failed" | "interrupted";
  phase: PrototypeRepairPhase;
  activity?: PrototypeRepairActivity;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  resultVersion?: number;
  workspace?: string;
  improvementRunId?: string;
  allowedFiles?: string[];
  acceptanceChecks?: string[];
  error?: { code: string; message: string };
};

export type PrototypeArtifactVariant = {
  id: string;
  label: string;
  visualMode: "editorial" | "product" | "expressive";
  kind: "html";
  contractVersion?: 1;
  entryPath: string;
  files: PrototypeArtifact["files"];
  interactions?: PrototypeInteraction[];
  brief?: PrototypeBrief;
  visualReview?: PrototypeVisualReview;
  generatedAt: string;
};

export type PrototypeScreenshot = {
  viewport: "desktop" | "mobile";
  width: number;
  height: number;
  mimeType: "image/png";
  dataUrl: string;
};

/** A screenshot captured after a declared interaction reaches a Brief state. */
export type PrototypeStateScreenshot = PrototypeScreenshot & {
  interactionId: string;
  stateId: string;
  label: string;
};

/** Required-state screenshot coverage; missing evidence is not a visual code defect. */
export type PrototypeStateEvidence = {
  expectedCount: number;
  capturedCount: number;
  missing: Array<{
    stateId: string;
    label: string;
    viewport: "desktop" | "mobile";
    interactionId?: string;
    reason: string;
  }>;
};

/** A review finding that can be handed directly to the repair Agent. */
export type PrototypeVisualFinding = {
  id: string;
  severity: "blocker" | "high" | "medium" | "low";
  category: "hierarchy" | "productFit" | "completeness" | "responsive";
  resolution?: "code" | "asset" | "preference";
  /** The provider omitted a valid resolution and the platform inferred one; never auto-repair from this alone. */
  resolutionInferred?: boolean;
  viewport?: "desktop" | "mobile" | "both";
  target?: string;
  /** Frozen Prototype Brief requirements affected by this finding. */
  requirementIds?: string[];
  /** Frozen Prototype Brief modules/pages affected by this finding. */
  moduleIds?: string[];
  /** Provider-suggested files to inspect; never treated as an automatic allow-list. */
  suggestedFilePaths?: string[];
  /** Concrete commands or checks to run after the repair. */
  verificationCommands?: string[];
  evidence: string;
  issue: string;
  recommendation: string;
};

export type PrototypeVisualFindingAssessment = {
  findingId: string;
  status: "resolved" | "unresolved";
  evidence: string;
  recommendation?: string;
};

export type PrototypeRequirementAssessment = {
  requirementId: string;
  status: "matched" | "mismatched" | "unverified";
  interactionIds: string[];
  evidence: string;
  recommendation?: string;
};

export type PrototypeVisualReview = {
  overall: PrototypeConsistencyStatus;
  checks: {
    hierarchy: PrototypeConsistencyCheck;
    productFit: PrototypeConsistencyCheck;
    completeness: PrototypeConsistencyCheck;
    responsive: PrototypeConsistencyCheck;
  };
  evidence: string[];
  issues: string[];
  recommendations: string[];
  /** Structured, actionable findings; optional for reviews created before this field existed. */
  findings?: PrototypeVisualFinding[];
  /** Explicit disposition of every finding targeted by the immediately preceding repair. */
  findingAssessments?: PrototypeVisualFindingAssessment[];
  /** Current review's semantic comparison; historical reviews may omit it. */
  requirementAssessments?: PrototypeRequirementAssessment[];
  /** A reviewer marked a check for attention but supplied no actionable issue. This is not a repair target. */
  manualConfirmation?: {
    checkIds: Array<keyof PrototypeVisualReview["checks"]>;
    reason: string;
  };
  screenshots: PrototypeScreenshot[];
  /** Optional state evidence captured from executable interaction contracts. */
  stateScreenshots?: PrototypeStateScreenshot[];
  /** Expected-vs-captured accounting, including failed and unmapped required states. */
  stateEvidence?: PrototypeStateEvidence;
  checkedAt: string;
  providerId: AgentProfile["id"];
  providerName: string;
  model?: string;
  role?: AgentRole;
  routeReason?: string;
};

export type PrototypeExpected = {
  selector: string;
  text?: string;
  value?: string;
  hidden?: boolean;
  attribute?: { name: string; value: string };
};

export type PrototypeInteraction = {
  id: string;
  label: string;
  description: string;
  /** Stable Prototype Brief requirement IDs covered by this scenario. */
  requirementIds?: string[];
  /** One final Brief state proved by this scenario's result assertion. */
  stateId?: string;
  /** Frozen Prototype Brief modules exercised by this scenario. */
  moduleIds?: string[];
  /** Artifact-relative files whose changes require this scenario to run again. */
  fileDependencies?: string[];
  /** Omitted means applicable at every supported viewport. */
  viewports?: Array<"desktop" | "mobile" | "tablet">;
  /** A continuous entry → action → outcome scenario, not isolated button checks. */
  journey?: { goal: string; outcome: string; checkpoints?: Array<{ requirementId: string; step: number }> };
  steps: Array<{
    action: (typeof PROTOTYPE_INTERACTION_ACTIONS)[number];
    selector: string;
    value?: string;
    /** Observable checkpoint before the following step is allowed to run. */
    expected?: PrototypeExpected;
  }>;
  expected: PrototypeExpected;
};

export type PrototypeInteractionResult = {
  interactionId: string;
  status: "passed" | "failed" | "skipped";
  message: string;
  viewport?: "desktop" | "mobile" | "tablet";
  phase?: "reset" | "action" | "assertion" | "complete" | "applicability";
  resetState?: "fresh-page" | "failed" | "not-run";
  classification?: "runner" | "page" | "contract";
  /** Bounded facts from the failed browser step, never a replacement for acceptance. */
  diagnostic?: {
    step?: number;
    selector: string;
    matches: number;
    target?: PrototypeDomObservation;
    /** The topmost rendered node at the target's hit point when a visible control is covered. */
    obstructing?: PrototypeDomObservation;
    related: PrototypeDomObservation[];
    visibleControls: PrototypeDomObservation[];
  };
};

export type PrototypeDomObservation = {
  tag: string;
  id?: string;
  text: string;
  visible: boolean;
  attributes: Record<string, string>;
};

export type PrototypeInteractionValidation = {
  evidenceScope?: "prototype";
  version: number;
  passed: boolean;
  checkedAt: string;
  results: PrototypeInteractionResult[];
  /** Per-interaction, per-viewport browser results used to compute coverage. */
  evidence?: PrototypeInteractionResult[];
  checks?: PrototypeValidationChecks;
  coverage?: PrototypeValidationCoverage;
  /** Interactions that still need current-version browser evidence after a scoped repair. */
  pendingInteractionIds?: string[];
  /** Previous prototype version that supplied unchanged interaction evidence. */
  inheritedFromVersion?: number;
};

export type PrototypeRepairValidationImpact = {
  fullRevalidation: boolean;
  affectedInteractionIds: string[];
  preservedInteractionIds: string[];
  reasons: string[];
};

export type PrototypeRequirementCoverage = {
  requirementId: string;
  label: string;
  interactionIds: string[];
  passed: boolean;
  message: string;
};

export type PrototypeViewportCoverage = {
  viewport: "desktop" | "mobile";
  width: number;
  height: number;
  interactionIds: string[];
  passed: boolean;
  message: string;
};

export type PrototypeValidationCoverage = {
  snapshotId: string;
  passed: boolean;
  requirements: PrototypeRequirementCoverage[];
  states?: PrototypeRequirementCoverage[];
  viewports: PrototypeViewportCoverage[];
};

export type PrototypeValidationViewport = {
  viewport: "desktop" | "mobile" | "tablet";
  width: number;
  height: number;
  overflow: boolean;
  brokenImages: number;
  /** Website-like prototypes must expose their primary entry action in the first viewport. */
  aboveFold?: {
    passed: boolean;
    titleVisible: boolean;
    actionVisible: boolean;
    target?: string;
    reason?: string;
  };
  /** Interactions whose rendered states contributed to this layout check. */
  interactionIds?: string[];
};

export type PrototypeValidationChecks = {
  viewports: PrototypeValidationViewport[];
};

export type DeliverableComment = {
  id: string;
  deliverableId: Deliverable["id"];
  version: number;
  body: string;
  createdAt: string;
};

export type DeliverableVersionComparison = {
  fromVersion: number;
  toVersion: number;
  summary: string;
  diff: string;
};

export type ProjectRevisionTarget = {
  deliverableId: Deliverable["id"];
  version?: number;
};

export type ProjectRevisionScope = "target-only" | "cascade";

export type ProjectRevisionCascadeAdvisory = {
  summary: string;
  affectedDeliverables: Deliverable["id"][];
  reason: string;
  syncedRevisionId?: string;
};

export type ProjectRevision = {
  /** Discussion records share history storage but never invalidate deliverables. */
  kind?: "discussion" | "understanding";
  reply?: string;
  source?: ProjectAnalysis["source"];
  id: string;
  projectId: string;
  request: string;
  /** Original conversational wording when a reference was resolved for generation. */
  userMessage?: string;
  target?: ProjectRevisionTarget;
  scope?: ProjectRevisionScope;
  resultVersion?: number;
  cascadeAdvisory?: ProjectRevisionCascadeAdvisory;
  conversationRun?: import("./conversation-run").ConversationRun;
  workspaceTurn?: import("./workspace-turn").WorkspaceTurnEvidence;
  steeringMessages?: string[];
  affectedDeliverables: Deliverable["id"][];
  createdAt: string;
  impact?: ProjectRevisionImpact;
};

export type StaleMarker = {
  staleAt: string;
  reason: string;
  revisionId: string;
};

export type ProjectImpactObject = {
  kind: "deliverable" | "task" | "file" | "validation" | "runtime";
  id: string;
  label: string;
  staleAt: string;
  reason: string;
};

export type ProjectRevisionImpact = {
  summary: string;
  staleObjects: ProjectImpactObject[];
};

export type ProjectReview = {
  projectId: string;
  checks: Record<string, boolean>;
  status: "pending" | "approved" | "changes-requested";
  updatedAt: string;
};

export const PROJECT_REVIEW_ITEMS = ["项目目标和用户范围", "页面范围与核心路径", "交付物之间的上下文一致", "Agent 任务边界与验收标准"] as const;

export type AgentRole = "thinking" | "execution" | "review";
export type AgentRoleConfig = { providerId: AgentProfile["id"] | ""; model?: string };
export type AgentRouting = Record<AgentRole, AgentRoleConfig>;

export type AppSettings = {
  modelEndpoint: string;
  modelName: string;
  modelApiKey: string;
  defaultProviderId: string;
  agentProfiles: AgentProfile[];
  agentRouting: AgentRouting;
  workspacePath: string;
  testCommand: string;
  buildCommand: string;
  lintCommand: string;
  typecheckCommand: string;
  disabledSkillIds?: string[];
  mcpServers?: McpServerConfig[];
  mcpCallEvidence?: McpCallEvidence[];
};

export type McpTransport = "stdio" | "sse" | "http";
export type McpServerConfig = {
  id: string;
  label: string;
  transport: McpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  authMode?: "none" | "oauth" | "api-key";
  test?: McpConnectionTest;
};

export type McpToolRisk = "read" | "write" | "destructive" | "unknown";
export type McpToolInputSchema = {
  type?: "object";
  properties?: Record<string, { type?: string; title?: string; description?: string; enum?: unknown[]; default?: unknown; [key: string]: unknown }>;
  required?: string[];
  [key: string]: unknown;
};
export type McpToolSummary = { name: string; description?: string; inputSchema?: McpToolInputSchema; risk?: McpToolRisk };
export type McpConnectionTest = {
  status: "untested" | "passed" | "failed";
  testedAt?: string;
  configFingerprint?: string;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  tools?: McpToolSummary[];
  error?: string;
};
export type McpCallEvidence = {
  id: string;
  projectId?: string;
  serverId: string;
  toolName: string;
  argumentsHash: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  resultSummary?: string;
  error?: string;
};
export type ProjectMcpPermissions = {
  projectId: string;
  /** null means the project inherits all currently verified MCP services. */
  serverIds: string[] | null;
};

export type WorkflowSkillSummary = {
  id: string;
  name: string;
  description: string;
  version: number;
  source: "built-in" | "user";
  editable: boolean;
  enabled?: boolean;
  requiredForCoding?: boolean;
  kind?: "stage" | "specialist";
  applicability?: SkillApplicability;
};

export type SkillApplicability = {
  stages: WorkflowStageId[];
  /** Empty means any capability. Nonempty lists use OR matching. */
  capabilities: Array<"ui" | "library" | "http-api" | "cli" | "worker">;
  projectKinds?: string[];
  keywords?: string[];
};

export type WorkflowSkillDetail = WorkflowSkillSummary & {
  body: string;
  references: string[];
};

export type AgentProfile = {
  id: "embedded" | "codex" | "claude" | "opencode" | "grok" | "copilot" | "gemini" | "hermes" | "kimi" | "pi" | "antigravity";
  name: string;
  kind: "model" | "cli";
  enabled: boolean;
  command?: string;
  endpoint?: string;
  model?: string;
  apiKey?: string;
  capabilities: Array<"analysis" | "planning" | "implementation" | "testing">;
};

export type ProviderModelOption = { id: string; label: string };
export type ProviderModelCatalog = { providerId: AgentProfile["id"]; models: ProviderModelOption[]; source: "agent" | "configured" | "unavailable"; message: string };

export type ProviderDiagnostic = {
  id: "configuration" | "command" | "version" | "authentication" | "request";
  label: string;
  status: "passed" | "failed" | "pending";
  detail: string;
};

export type RuntimeReadiness = {
  status: "ready" | "no-provider" | "provider-unavailable";
  activeProviderId?: AgentProfile["id"];
  activeProviderName?: string;
  thinkingProvider?: { name: string; model?: string; available: boolean };
  workspace?: {
    path: string;
    status: "populated" | "empty" | "missing" | "not-directory";
    fileCount: number;
    message: string;
  };
  providers: Array<{
    id: AgentProfile["id"];
    name: string;
    enabled: boolean;
    available: boolean;
    reason?: string;
    diagnostics: ProviderDiagnostic[];
    protocol?: string;
  }>;
};

export type ProviderTestResult = {
  providerId: AgentProfile["id"];
  providerName: string;
  ok: boolean;
  message: string;
  latencyMs: number;
  model?: string;
  testedAt: string;
  diagnostics: ProviderDiagnostic[];
};

export type StorageHealth = {
  status: "memory" | "empty" | "ok" | "recovered";
  backupAvailable: boolean;
  recoveredAt?: string;
  schemaVersion: number;
  migratedFromVersion?: number;
};

export type AgentTaskStatus = "running" | "queued" | "awaiting-review" | "done" | "failed" | "cancelled" | "interrupted";
export type AgentResumeStage = "implementation" | ValidationResult["kind"];
export type AgentExecutionStage = AgentResumeStage | "prototype-review";
export type AgentTaskMode = "delivery" | "maintenance";
export type AgentReviewMode = "manual" | "automatic";
export type AgentVerificationStatus = "pending" | "passed" | "gaps" | "failed";

export type CodeSecurityReview = {
  status: "passed" | "failed" | "unverified";
  summary: string;
  /** Digest of the reviewed candidate and checks, not file contents. */
  fingerprint: string;
  findings: Array<{ path: string; line?: number; rule: string; message: string }>;
};

export type AgentTestSummary = { passed: number; failed: number; skipped: number; coverage: number };

/** Persisted identity for a detached Provider process so a restarted Bridge can probe and recover it. */
export type AgentProcessHandle = {
  pid: number;
  runToken: string;
  command: string;
  cwd: string;
  startedAt: string;
  status: "running" | "exited";
  recordPath?: string;
  ownerToken?: string;
  logOffset?: number;
  eventOffset?: number;
  exitCode?: number | null;
  exitReason?: string;
  adoptedAt?: string;
  lastProbedAt?: string;
  exitedAt?: string;
};

export type PrototypeConsistencyStatus = "passed" | "attention" | "failed";
export type PrototypeConsistencyCheck = { status: PrototypeConsistencyStatus; evidence: string[]; issues: string[] };
export type PrototypeConsistencyReview = {
  overall: PrototypeConsistencyStatus;
  checks: { structure: PrototypeConsistencyCheck; interactions: PrototypeConsistencyCheck; states: PrototypeConsistencyCheck };
  evidence: string[];
  issues: string[];
  recommendations: string[];
  checkedAt: string;
  providerId: AgentProfile["id"];
  providerName: string;
  model?: string;
  role?: AgentRole;
  routeReason?: string;
};

export type AgentRunStepStatus = "pending" | "running" | "done" | "blocked" | "unreported";

export type AgentRunStep = {
  id: string;
  title: string;
  status: AgentRunStepStatus;
  evidence: string[];
};

export type AgentToolCallLedgerEntry = {
  fingerprint: string;
  toolName: string;
  canonicalArgs: string;
  stepId: string;
  workspaceRevision: number;
  count: number;
  lastOutput: string;
  firstTurn: number;
  lastTurn: number;
};

export type AgentRunState = {
  objective: string;
  nonGoals: string[];
  plan: AgentRunStep[];
  currentStep: string;
  allowedPaths: string[];
  turnCount: number;
  maxTurns: number;
  toolCallCount: number;
  maxToolCalls: number;
  workspaceRevision: number;
  repeatedCalls: Record<string, number>;
  toolLedger: AgentToolCallLedgerEntry[];
  lastCheckpointId?: string;
  status: "running" | "paused" | "completed" | "failed";
  pauseReason?: string;
  updatedAt: string;
};

export type ExecutionControlBaseline = {
  inputFingerprint: string;
  codeBaseline: string;
  acceptanceFingerprint: string;
  capturedAt: string;
  workspaceFileCount?: number;
  checkpointId?: string;
};

export type AgentCallStatus = "running" | "succeeded" | "failed" | "cancelled" | "timed-out" | "interrupted";
export type AgentCallRecord = {
  id: string; projectId: string; taskId: string; updatedAt: string; omittedCalls: number;
  calls: Array<{ id: string; providerId?: string; providerName?: string; model?: string; startedAt: string; finishedAt?: string; status: AgentCallStatus; detail?: string; format: "text" | "messages"; request: string; requestTruncated: boolean; reply: string; replyTruncated: boolean; tools: Array<{ name: string; status: string; updatedAt: string }> }>;
};

export type AgentTask = {
  workspaceSource?: import("./workspace-turn").WorkspaceTaskSource;
  id: string;
  title: string;
  agent: string;
  status: AgentTaskStatus;
  progress: number;
  detail: string;
  sourceDeliverableId?: Deliverable["id"];
  sourceDeliverableVersion?: number;
  sourcePrototypeVersion?: number;
  acceptancePlan?: DeliveryAcceptancePlan;
  plannedTaskId?: string;
  decisionSnapshot?: { version: number; ids: string[] };
  implementationTarget?: ImplementationTarget;
  implementationMode?: ProjectImplementationMode;
  implementationContext?: Array<Pick<Deliverable, "id" | "title" | "lines" | "version">>;
  mode?: AgentTaskMode;
  reviewMode?: AgentReviewMode;
  runtimeRepair?: boolean;
  verificationStatus?: AgentVerificationStatus;
  prototypeArtifact?: PrototypeArtifact;
  prototypeReview?: PrototypeConsistencyReview;
  securityReview?: CodeSecurityReview;
  /** Preserve the original comparison point across repairs and partial file decisions. */
  securityBaselineCheckpointId?: string;
  acceptanceCriteria?: string[];
  acceptanceEvidenceMatrix?: AgentTaskAcceptanceEvidenceMatrixItem[];
  verificationRequirements?: TaskVerificationRequirement[];
  /** Frozen mapping from prototype interactions to this task's acceptance criteria. */
  prototypeAcceptanceMappings?: PrototypeInteractionAcceptanceMapping[];
  materialIds?: string[];
  materialSnapshots?: MaterialSnapshot[];
  checkpointId?: string;
  workspacePath?: string;
  allowedPaths?: string[];
  runState?: AgentRunState;
  changes?: FileChange[];
  validations?: ValidationResult[];
  tests?: AgentTestSummary;
  resumeFrom?: AgentResumeStage;
  executionStage?: AgentExecutionStage;
  stageStartedAt?: string;
  lastActivityAt?: string;
  lastHeartbeatAt?: string;
  deadlineAt?: string;
  failure?: { code: string; stage: AgentExecutionStage; message: string; occurredAt: string };
  providerId?: AgentProfile["id"];
  providerName?: string;
  model?: string;
  routingRole?: AgentRole;
  routingReason?: string;
  /** Provider-native session id used only to resume this task's next bounded attempt. */
  providerSessionId?: string;
  /** Sidecar reference; request/reply bodies are loaded only when expanded. */
  callRecordId?: string;
  callRecordIds?: string[];
  process?: AgentProcessHandle;
  workflow?: WorkflowSkillSnapshot;
  /** Distilled RSI rules actually injected into this task's execution prompt. */
  appliedEvolutionRules?: AppliedEvolutionRuleRecord[];
  /** Pre-execution frozen baseline of input material content, workspace code files, and acceptance contract. */
  controlBaseline?: ExecutionControlBaseline;
  dependsOnTaskIds?: string[];
  requirementIds?: string[];
  stale?: StaleMarker;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
};

export type AgentTimelineItem = {
  id: string;
  color: "green" | "blue" | "orange" | "red";
  title: string;
  detail: string;
  time: string;
};

export type AgentTaskStats = {
  total: number;
  progressTotal: number;
  changeTotal: number;
  status: Record<AgentTaskStatus, number>;
  validations: Array<{
    kind: ValidationResult["kind"];
    passed: number;
    failed: number;
    skipped: number;
    evidenceTaskId?: string;
    evidence?: ValidationResult;
  }>;
};

export type AgentTaskPage = {
  tasks: AgentTask[];
  total: number;
  nextCursor?: string;
  hasMore: boolean;
};

export type AgentTaskQueryFilter = "all" | "running" | "review" | "attention" | "queued" | "done";

export type AgentState = {
  projectId: string;
  tasks: AgentTask[];
  taskStats?: AgentTaskStats;
  taskNextCursor?: string;
  hasMoreTasks?: boolean;
  timeline: AgentTimelineItem[];
  logs: string[];
  logOffset?: number;
  logStart?: number;
  logTotal?: number;
  hasEarlierLogs?: boolean;
  tests: AgentTestSummary;
  validations: ValidationResult[];
  changes: FileChange[];
  rollback: { version: string; checkedAt: string; canRollback: boolean; checkpointId?: string; workspacePath?: string };
  runtime?: ProjectRuntimeProcess;
};

export type ProjectRuntimeProcess = {
  status: "idle" | "starting" | "running" | "stopped" | "failed";
  /** Identity of the process generation that produced the current checks. */
  runId?: string;
  configFingerprint?: string;
  command?: string;
  workspacePath?: string;
  port?: number;
  url?: string;
  pid?: number;
  startedAt?: string;
  finishedAt?: string;
  exitCode?: number | null;
  signal?: string | null;
  error?: string;
  logs: string[];
  checks?: ProjectRuntimeCheckSuite;
  staleChecks?: StaleMarker;
  repair?: ProjectRuntimeRepair;
};

export type ProjectRuntimeRepair = {
  status: "idle" | "running" | "passed" | "failed" | "stopped";
  attempt: number;
  maxAttempts: number;
  taskId?: string;
  message: string;
  startedAt?: string;
  finishedAt?: string;
};

export type ProjectRuntimeCheckResult = {
  kind: "page" | "api" | "database";
  label: string;
  status: "passed" | "failed" | "skipped";
  target: string;
  message: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  statusCode?: number;
  output?: string[];
  acceptanceCriterionRefs?: string[];
  expectedAcceptanceCriterionRefs?: string[];
};

export type ProjectRuntimeCheckSuite = {
  status: "running" | "passed" | "failed" | "skipped";
  runId?: string;
  configFingerprint?: string;
  startedAt: string;
  finishedAt?: string;
  results: ProjectRuntimeCheckResult[];
};

export type AgentLogPage = {
  logs: string[];
  start: number;
  end: number;
  total: number;
  retainedFrom: number;
  hasMore: boolean;
};

export type AgentLogSearchResult = {
  position: number;
  log: string;
};

export type AgentLogSearchResponse = {
  query: string;
  results: AgentLogSearchResult[];
  total: number;
  retainedFrom: number;
};

export type ValidationResult = {
  /** Prototype simulations are never implementation acceptance evidence. */
  evidenceScope?: "prototype" | "implementation";
  kind: "test" | "build" | "lint" | "typecheck";
  command: string;
  status: "passed" | "failed" | "skipped";
  output: string[];
  acceptanceCriterionIds?: string[];
  acceptanceEvidence?: Array<{ criterionId: string; evidenceKinds: Array<"page" | "browser" | "api" | "database"> }>;
  /** Captured by the host before execution, never supplied by test output. */
  acceptanceContext?: {
    projectId: string;
    taskId: string;
    sourcePrototypeVersion?: number;
    sourceDeliverableId?: string;
    sourceDeliverableVersion?: number;
    criterionFingerprints: Record<string, string>;
  };
  stale?: StaleMarker;
};

export type FileChange = {
  path: string;
  type: "added" | "modified" | "deleted";
  binary: boolean;
  diff: string;
  review?: "pending" | "accepted" | "rejected";
  stale?: StaleMarker;
};
