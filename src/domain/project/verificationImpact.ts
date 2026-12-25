import type { DeliveryProfile } from "./delivery-profile";
import type {
  AcceptanceEvidenceKind,
  AgentTask,
  ProjectTraceability,
  ProjectTraceabilityTask
} from "./types";

type DeliveryCapability = DeliveryProfile["capabilities"][number];

export type VerificationPreservedEvidence = {
  taskId: string;
  taskTitle: string;
  kind: string;
  command: string;
  status: "passed";
};

export type VerificationImpactReport = {
  version: 1;
  changedFiles: string[];
  fullRevalidation: boolean;
  affectedRequirementIds: string[];
  preservedRequirementIds: string[];
  affectedTaskIds: string[];
  preservedTaskIds: string[];
  requiredChecks: AcceptanceEvidenceKind[];
  reusedCheckKinds: string[];
  preservedEvidence: VerificationPreservedEvidence[];
  reasons: string[];
};

const GLOBAL_IMPACT_FILE_PATTERN = /^(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|pnpm-workspace\.yaml|tsconfig(?:\.[^/]+)?\.json|vite\.config\.[^/]+|vitest\.config\.[^/]+|playwright\.config\.[^/]+|prisma\/schema\.prisma|drizzle\.config\.[^/]+|pyproject\.toml|Cargo\.toml|go\.mod|\.env(?:\.[^/]+)?)$/i;

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export function normalizeChangedFilePath(filePath: string): string {
  return filePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function isGlobalConfigFile(filePath: string): boolean {
  const normalized = normalizeChangedFilePath(filePath);
  const baseName = normalized.split("/").pop() || normalized;
  return GLOBAL_IMPACT_FILE_PATTERN.test(normalized) || GLOBAL_IMPACT_FILE_PATTERN.test(baseName);
}

function filterByCapabilities(
  kinds: Iterable<AcceptanceEvidenceKind>,
  capabilities?: DeliveryCapability[]
): AcceptanceEvidenceKind[] {
  const uniqueKinds = unique([...kinds]);
  if (!capabilities) return uniqueKinds;
  const hasUi = capabilities.includes("ui");
  const hasApi = capabilities.includes("http-api");
  return uniqueKinds.filter((kind) => {
    if ((kind === "page" || kind === "browser") && !hasUi) return false;
    if (kind === "api" && !hasApi) return false;
    return true;
  });
}

const STYLE_OR_ASSET_FILE = /\.(?:css|scss|sass|less|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot|mp4|webm)$/i;
const DOC_ONLY_FILE = /\.(?:md|mdx|txt)$/i;
const HTML_FILE = /\.(?:html|htm)$/i;
const TEST_ONLY_FILE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[^/]+$/i;
const TYPECHECK_FILE = /\.(?:ts|tsx|mts|cts|py)$/i;
const LINT_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i;

function isNonBehavioralAsset(path: string): boolean {
  return STYLE_OR_ASSET_FILE.test(path) || DOC_ONLY_FILE.test(path) || TEST_ONLY_FILE.test(path);
}

function inferChecksForChangedPath(filePath: string, capabilities?: DeliveryCapability[]): AcceptanceEvidenceKind[] {
  const path = normalizeChangedFilePath(filePath).toLowerCase();
  if (DOC_ONLY_FILE.test(path)) return [];
  if (STYLE_OR_ASSET_FILE.test(path)) {
    return filterByCapabilities(["build", "page", "browser"], capabilities);
  }
  if (HTML_FILE.test(path)) {
    return filterByCapabilities(["build", "page", "browser", "test"], capabilities);
  }
  const checks = new Set<AcceptanceEvidenceKind>(["test"]);
  if (TYPECHECK_FILE.test(path)) checks.add("typecheck");
  if (LINT_FILE.test(path)) checks.add("lint");
  if (TEST_ONLY_FILE.test(path)) {
    return filterByCapabilities(checks, capabilities);
  }
  checks.add("build");
  if (/(?:\.(?:tsx|jsx|vue|svelte)|(?:^|\/)(?:app|ui|components|pages|views)\/)/.test(path)) {
    checks.add("page");
    checks.add("browser");
  }
  if (/(?:^|\/)(?:server|api|routes|controllers|handlers)\//.test(path)) {
    checks.add("api");
  }
  if (/(?:^|\/)(?:db|database|migrations|storage|models)\/|\.sql$|schema/.test(path)) {
    checks.add("database");
  }
  return filterByCapabilities(checks, capabilities);
}

function collectActiveTasks(traceability: ProjectTraceability): ProjectTraceabilityTask[] {
  const byId = new Map<string, ProjectTraceabilityTask>();
  for (const requirement of traceability.requirements) {
    for (const task of requirement.tasks) {
      if (!task.stale && !byId.has(task.id)) byId.set(task.id, task);
    }
  }
  for (const task of traceability.unlinkedTasks) {
    if (!task.stale && !byId.has(task.id)) byId.set(task.id, task);
  }
  return [...byId.values()];
}

function collectTaskChecks(
  task: ProjectTraceabilityTask,
  options: {
    forceFull: boolean;
    downstreamAffected: boolean;
    taskChangedFiles: string[];
    capabilities?: DeliveryCapability[];
  }
): AcceptanceEvidenceKind[] {
  const kinds = new Set<AcceptanceEvidenceKind>();
  const hasBehavioralChange = options.taskChangedFiles.some((filePath) => !isNonBehavioralAsset(filePath));
  if (options.forceFull || options.downstreamAffected || hasBehavioralChange) {
    for (const criterion of task.acceptanceCriteria || []) {
      for (const kind of criterion.requiredEvidenceKinds || []) kinds.add(kind);
    }
  }
  if (options.forceFull) {
    for (const validation of task.validations || []) {
      kinds.add(validation.kind);
    }
    if (kinds.size === 0) {
      kinds.add("test");
      kinds.add("typecheck");
      kinds.add("lint");
      kinds.add("build");
    }
  }
  return filterByCapabilities(kinds, options.capabilities);
}

function collectPreservedEvidence(
  preservedTasks: ProjectTraceabilityTask[],
  rawTaskMap: Map<string, AgentTask>
): VerificationPreservedEvidence[] {
  const evidence: VerificationPreservedEvidence[] = [];
  for (const task of preservedTasks) {
    const raw = rawTaskMap.get(task.id);
    const validations = raw
      ? (raw.validations || []).filter((validation) => !validation.stale && validation.status === "passed")
      : task.validations.filter((validation) => validation.status === "passed");
    for (const validation of validations) {
      evidence.push({
        taskId: task.id,
        taskTitle: task.title,
        kind: validation.kind,
        command: validation.command,
        status: "passed"
      });
    }
  }
  return evidence;
}

/**
 * Computes which requirements, tasks, and validation checks are impacted by
 * changed workspace files, and which passing evidence from unaffected tasks
 * stays valid for incremental verification.
 */
export function analyzeVerificationImpact(input: {
  changedFiles: string[];
  traceability: ProjectTraceability;
  tasks?: AgentTask[];
  capabilities?: DeliveryCapability[];
}): VerificationImpactReport {
  const changedFiles = unique(input.changedFiles.map(normalizeChangedFilePath).filter(Boolean)).sort();
  const activeTasks = collectActiveTasks(input.traceability);
  const rawTaskMap = new Map((input.tasks || []).map((task) => [task.id, task]));
  const taskFilesById = new Map<string, Set<string>>();
  for (const task of activeTasks) {
    const raw = rawTaskMap.get(task.id);
    const mergedFiles = unique([
      ...task.files.map(normalizeChangedFilePath),
      ...(raw?.changes || []).map((change) => normalizeChangedFilePath(change.path))
    ]).filter(Boolean);
    taskFilesById.set(task.id, new Set(mergedFiles));
  }

  if (changedFiles.length === 0) {
    const preservedTaskIds = activeTasks.map((task) => task.id);
    const preservedEvidence = collectPreservedEvidence(activeTasks, rawTaskMap);
    const preservedRequirementIds = input.traceability.requirements
      .filter((req) => req.tasks.length > 0 && req.tasks.every((task) => !task.stale && task.status === "done"))
      .map((req) => req.id);
    return {
      version: 1,
      changedFiles: [],
      fullRevalidation: false,
      affectedRequirementIds: [],
      preservedRequirementIds,
      affectedTaskIds: [],
      preservedTaskIds,
      requiredChecks: [],
      reusedCheckKinds: unique(preservedEvidence.map((item) => item.kind)).sort(),
      preservedEvidence,
      reasons: ["未检测到文件变更，已有当前版本验证证据继续有效"]
    };
  }

  const reasons: string[] = [];
  let forceFull = false;

  if (activeTasks.length === 0) {
    forceFull = true;
    reasons.push("当前项目没有可映射的已实施任务，需要执行完整验收");
  }

  const directlyAffectedTaskIds = new Set<string>();
  for (const filePath of changedFiles) {
    if (isGlobalConfigFile(filePath)) {
      forceFull = true;
      reasons.push(`共享配置或依赖清单变化：${filePath}`);
      continue;
    }
    const owners = activeTasks.filter((task) => taskFilesById.get(task.id)?.has(filePath));
    if (owners.length === 0) {
      forceFull = true;
      reasons.push(`变化文件未映射到现有任务：${filePath}`);
      continue;
    }
    owners.forEach((task) => directlyAffectedTaskIds.add(task.id));
    reasons.push(`${owners.length > 1 ? "多任务共享" : "单任务"}文件变化：${filePath}`);
  }

  const affectedTaskIdsSet = new Set<string>(directlyAffectedTaskIds);
  if (forceFull) {
    activeTasks.forEach((task) => affectedTaskIdsSet.add(task.id));
  } else {
    let added = true;
    while (added) {
      added = false;
      for (const task of activeTasks) {
        if (affectedTaskIdsSet.has(task.id)) continue;
        const deps = rawTaskMap.get(task.id)?.dependsOnTaskIds || [];
        if (deps.some((depId) => affectedTaskIdsSet.has(depId))) {
          affectedTaskIdsSet.add(task.id);
          added = true;
          reasons.push(`下游依赖任务受影响：${task.title}`);
        }
      }
    }
  }

  const affectedTasks = activeTasks.filter((task) => affectedTaskIdsSet.has(task.id));
  const preservedTasks = activeTasks.filter((task) => !affectedTaskIdsSet.has(task.id));
  const affectedTaskIds = affectedTasks.map((task) => task.id);
  const preservedTaskIds = preservedTasks.map((task) => task.id);

  const affectedRequirementIds = input.traceability.requirements
    .filter((req) => req.tasks.some((task) => affectedTaskIdsSet.has(task.id)))
    .map((req) => req.id);
  const preservedRequirementIds = input.traceability.requirements
    .filter((req) =>
      req.tasks.length > 0 &&
      req.tasks.every((task) => !task.stale && !affectedTaskIdsSet.has(task.id) && task.status === "done")
    )
    .map((req) => req.id);

  const checkKinds = new Set<AcceptanceEvidenceKind>();
  for (const task of affectedTasks) {
    const ownedFiles = taskFilesById.get(task.id);
    const taskChangedFiles = changedFiles.filter((filePath) => ownedFiles?.has(filePath));
    for (const kind of collectTaskChecks(task, {
      forceFull,
      downstreamAffected: !directlyAffectedTaskIds.has(task.id),
      taskChangedFiles,
      capabilities: input.capabilities
    })) {
      checkKinds.add(kind);
    }
  }
  for (const filePath of changedFiles) {
    for (const kind of inferChecksForChangedPath(filePath, input.capabilities)) checkKinds.add(kind);
  }

  const preservedEvidence = collectPreservedEvidence(preservedTasks, rawTaskMap);
  const requiredChecks = filterByCapabilities(checkKinds, input.capabilities).sort();
  const reusedCheckKinds = unique(preservedEvidence.map((item) => item.kind)).sort();
  const fullRevalidation = forceFull || (activeTasks.length > 0 && preservedTasks.length === 0);

  return {
    version: 1,
    changedFiles,
    fullRevalidation,
    affectedRequirementIds,
    preservedRequirementIds,
    affectedTaskIds,
    preservedTaskIds,
    requiredChecks,
    reusedCheckKinds,
    preservedEvidence,
    reasons: unique(reasons)
  };
}
