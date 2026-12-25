import type { AcceptanceEvidenceKind, AcceptanceEvidenceMatrixItem, AgentTask, AgentTaskAcceptanceEvidenceMatrixItem, TaskVerificationRequirement, ValidationResult } from "./types";
import type { DeliveryProfile } from "./delivery-profile";

export type AcceptanceCriterionCategory = "requirement" | "process";
export type { AcceptanceEvidenceKind, AcceptanceEvidenceMatrixItem } from "./types";

const acceptanceEvidenceKinds = new Set<AcceptanceEvidenceKind>(["test", "build", "lint", "typecheck", "page", "browser", "api", "database"]);

export function acceptanceCriterionId(index: number) {
  return `AC-${String(index + 1).padStart(2, "0")}`;
}

export function acceptanceCriterionFingerprint(label: string) {
  let hash = 0x811c9dc5;
  for (const character of label.trim().replace(/\s+/g, " ").toLowerCase()) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function acceptanceCriterionCategory(label: string): AcceptanceCriterionCategory {
  if (/^项目配置的.*(?:测试|构建|Lint|类型检查).*(?:命令)?通过$/i.test(label)) return "process";
  if (/所有文件变更完成逐文件审阅/.test(label)) return "process";
  if (/验证通过后自动纳入工作区并保留回滚检查点/.test(label)) return "process";
  return "requirement";
}

export function requiredValidationKinds(label: string): ValidationResult["kind"][] {
  if (acceptanceCriterionCategory(label) !== "process") return [];
  const kinds: ValidationResult["kind"][] = [];
  if (/测试|test/i.test(label)) kinds.push("test");
  if (/lint|代码检查|静态检查/i.test(label)) kinds.push("lint");
  if (/类型检查|typecheck|typescript/i.test(label)) kinds.push("typecheck");
  if (/构建|build/i.test(label)) kinds.push("build");
  return kinds;
}

export function requiredEvidenceKinds(label: string): AcceptanceEvidenceKind[] {
  if (acceptanceCriterionCategory(label) === "process") return requiredValidationKinds(label);
  const semanticLabel = acceptanceCriterionSemanticText(label);
  const kinds: AcceptanceEvidenceKind[] = ["test"];
  if (/页面|首页|入口|路由/i.test(semanticLabel)) kinds.push("page");
  if (/界面|交互|按钮|响应式|原型|视图|浏览器|前端|\bUI\b|Playwright|Cypress|Chromium|WebKit|Firefox/i.test(semanticLabel)) kinds.push("browser");
  if (/接口|API|请求|服务端|路由|登录|认证/i.test(semanticLabel)) kinds.push("api");
  if (/数据库|数据|迁移|持久化|存储|表结构/i.test(semanticLabel)) kinds.push("database");
  return [...new Set(kinds)];
}

export function buildAcceptanceEvidenceMatrix(criteria: string[]): AcceptanceEvidenceMatrixItem[] {
  return criteria.map((label) => ({ criterion: label, evidenceKinds: requiredEvidenceKinds(label) }));
}

/**
 * Convert the task-package `验证：...` segment into a small typed contract.
 *
 * Task lines are intentionally kept readable and editable, so the parser is
 * conservative: it never invents a command. It only classifies the evidence
 * already required by the criterion and marks the instruction missing when it
 * is absent or still a Provider placeholder.
 */
export function parseTaskVerificationRequirements(lines: string[], matrix?: AcceptanceEvidenceMatrixItem[], capabilities?: DeliveryProfile["capabilities"]): TaskVerificationRequirement[] {
  return lines.map((line, taskIndex) => {
    const verificationPart = line.split("｜").find((part) => part.trim().startsWith("验证："));
    const instruction = verificationPart?.replace(/^\s*验证：\s*/, "").trim() || "";
    const parsed = parseVerificationInstruction(instruction);
    const missing = !instruction || /待定位|待补充|待确认/i.test(instruction) || parsed.ambiguous;
    const matrixKinds = matrix?.find((item) => item.criterion.trim() === line.trim())?.evidenceKinds || requiredEvidenceKinds(line);
    const inferredKinds = inferVerificationEvidenceKinds(instruction);
    const command = missing ? undefined : parsed.commands.join(" && ") || undefined;
    const checks = missing ? undefined : parsed.checks;
    const evidenceKinds = [...new Set([...matrixKinds, ...inferredKinds])].filter((kind) => !capabilities
      || (kind !== "page" && kind !== "browser" || capabilities.includes("ui")) && (kind !== "api" || capabilities.includes("http-api")));
    return {
      taskIndex,
      instruction,
      ...(command ? { command } : {}),
      ...(checks?.length ? { checks } : {}),
      evidenceKinds,
      status: missing ? "missing" : "specified"
    };
  });
}

const verificationCommandStart = /^(?:pnpm|npm|yarn|bun|node|npx|python(?:3)?|pytest|cargo|go|make|gradle|mvn|dotnet|ruby|php|deno)\b/i;

/** Split only top-level instruction separators; quoted code and shell groups stay intact. */
export function parseVerificationInstruction(instruction: string) {
  const parts: string[] = [];
  let start = 0, depth = 0;
  let quote = "", alternative = false, disjunction = false;
  for (let index = 0; index < instruction.length; index++) {
    const char = instruction[index];
    if (char === "\\" && quote !== "'") { index++; continue; }
    if (quote) { if (char === quote) quote = ""; continue; }
    if (["'", '"', "`"].includes(char)) { quote = char; continue; }
    if (char === "(" || char === "{") { depth++; continue; }
    if (char === ")" || char === "}") { depth--; continue; }
    if (depth !== 0) continue;
    const rest = instruction.slice(index);
    const conjunction = /^(?:以及|并且|及|和|并|或)/.exec(rest)?.[0];
    const delimiter = /^(?:&&|\|\||[；;、，\n]|\r\n|,\s+)/.exec(rest)?.[0]
      || (conjunction && verificationCommandStart.test(rest.slice(conjunction.length).trimStart()) ? conjunction : undefined)
      || /^\s+(?:或|并)(?!且)\s*/.exec(rest)?.[0];
    if (!delimiter) continue;
    if (delimiter.includes("或") || delimiter === "||") alternative = true;
    if (delimiter === "||") disjunction = true;
    parts.push(instruction.slice(start, index).trim());
    index += delimiter.length - 1;
    start = index + 1;
  }
  parts.push(instruction.slice(start).trim());
  const commands = parts.filter((part) => verificationCommandStart.test(part));
  // Providers commonly write a natural-language prefix before a command
  // (for example "执行 node --test 与 node --check"). Keep that readable
  // form executable by extracting command clauses without treating arbitrary
  // prose as a shell command. Quoted arguments remain opaque to the scanner.
  for (const part of parts.filter((item) => !verificationCommandStart.test(item))) {
    commands.push(...extractEmbeddedVerificationCommands(part));
  }
  const ambiguous = Boolean(quote) || depth !== 0 || disjunction || alternative && commands.length > 1;
  return { commands: ambiguous ? [] : [...new Set(commands)], checks: parts.filter((part) => part && !verificationCommandStart.test(part) && extractEmbeddedVerificationCommands(part).length === 0), ambiguous };
}

function extractEmbeddedVerificationCommands(value: string) {
  const matches: string[] = [];
  const startPattern = /(?:^|\s)(?:pnpm|npm|yarn|bun|node|npx|python(?:3)?|pytest|cargo|go|make|gradle|mvn|dotnet|ruby|php|deno)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = startPattern.exec(value))) {
    const commandStart = match.index + (match[0].length - match[0].trimStart().length);
    let quote = "";
    let end = value.length;
    for (let index = commandStart; index < value.length; index++) {
      const char = value[index];
      if (char === "\\" && quote !== "'") { index++; continue; }
      if (quote) { if (char === quote) quote = ""; continue; }
      if (["'", '"', "`"].includes(char)) { quote = char; continue; }
      const rest = value.slice(index);
      if (/^(?:以及|并且|与|和|并)\s+/.test(rest) || /^[；;、，,\n]/.test(rest)) { end = index; break; }
    }
    const command = value.slice(commandStart, end).trim();
    if (command) matches.push(command);
    startPattern.lastIndex = Math.max(startPattern.lastIndex, end);
  }
  return matches;
}

export const BROWSER_EVIDENCE_PATTERN = /浏览器|playwright|cypress|\bbrowser\b|chromium|webkit|firefox/i;

export function validationCommandEvidenceKinds(
  kind: ValidationResult["kind"],
  command: string,
  output: string[] = []
): AcceptanceEvidenceKind[] {
  const kinds = new Set<AcceptanceEvidenceKind>([kind]);
  if (kind === "test") {
    const combined = `${command}\n${output.join("\n")}`;
    if (BROWSER_EVIDENCE_PATTERN.test(combined)) kinds.add("browser");
    if (/(?:页面|入口|路由|\b(?:page|pages|route|routes|router|e2e)\b)/i.test(command)) kinds.add("page");
    if (/(?:接口|服务端|\b(?:api|http|rest)\b)/i.test(command)) kinds.add("api");
    if (/(?:数据库|\b(?:database|db|sqlite|sql|prisma|drizzle|postgres|mysql)\b)/i.test(command)) kinds.add("database");
  }
  return [...kinds];
}

function inferVerificationEvidenceKinds(value: string): AcceptanceEvidenceKind[] {
  // Exclusions are not executable verification requirements. Context/title/
  // rollback text is deliberately excluded by the caller.
  value = value.replace(/(?:无需|不需要|不做|无|省略|跳过)(?:编译|构建|build)|(?:编译|构建|build)(?:均)?不适用/gi, "");
  const kinds: AcceptanceEvidenceKind[] = [];
  if (/测试|test|spec|pytest|vitest|jest|cargo\s+test|go\s+test/i.test(value)) kinds.push("test");
  if (/构建|build|编译/i.test(value)) kinds.push("build");
  if (/lint|代码检查|静态检查/i.test(value)) kinds.push("lint");
  if (/类型检查|typecheck|tsc|typescript|node\s+(?:--check|-c)\b/i.test(value)) kinds.push("typecheck");
  if (/页面|入口|路由/i.test(value)) kinds.push("page");
  if (BROWSER_EVIDENCE_PATTERN.test(value)) kinds.push("browser");
  if (/接口|api|http|rest|请求|服务端/i.test(value)) kinds.push("api");
  if (/数据库|database|持久化|sqlite|sql|迁移|存储/i.test(value)) kinds.push("database");
  return kinds;
}

export function freezeAcceptanceEvidenceMatrix(criteria: string[], provided?: AcceptanceEvidenceMatrixItem[]) {
  return criteria.map((label) => {
    const explicit = provided?.find((item) => item.criterion.trim() === label.trim());
    const evidenceKinds = Array.isArray(explicit?.evidenceKinds)
      ? [...new Set(explicit.evidenceKinds.filter((kind): kind is AcceptanceEvidenceKind => acceptanceEvidenceKinds.has(kind)))]
      : [];
    return { criterion: label, evidenceKinds: effectiveEvidenceKinds(label, evidenceKinds) };
  });
}

export function freezeTaskAcceptanceEvidenceMatrix(criteria: string[], provided?: AcceptanceEvidenceMatrixItem[]): AgentTaskAcceptanceEvidenceMatrixItem[] {
  return freezeAcceptanceEvidenceMatrix(criteria, provided).map((item, index) => ({
    criterionId: acceptanceCriterionId(index),
    requiredEvidenceKinds: item.evidenceKinds
  }));
}

export function requiredTaskEvidenceKinds(label: string, criterionId: string, matrix?: AgentTaskAcceptanceEvidenceMatrixItem[]): AcceptanceEvidenceKind[] {
  const explicit = matrix?.find((item) => item.criterionId === criterionId);
  const evidenceKinds = Array.isArray(explicit?.requiredEvidenceKinds)
    ? [...new Set(explicit.requiredEvidenceKinds.filter((kind): kind is AcceptanceEvidenceKind => acceptanceEvidenceKinds.has(kind)))]
    : [];
  return effectiveEvidenceKinds(label, evidenceKinds);
}

function effectiveEvidenceKinds(label: string, explicit: AcceptanceEvidenceKind[]) {
  // A file inventory proves artifact presence, not the runtime semantics implied by
  // names such as api.test.js or e2e.spec.js. Behavioral text alongside the paths
  // still keeps its explicit page/browser/API/database requirements.
  if (isArtifactInventoryCriterion(label)) return requiredEvidenceKinds(label);
  return explicit.length ? explicit : requiredEvidenceKinds(label);
}

function acceptanceCriterionSemanticText(label: string) {
  // Reading an existing UI/API contract or retaining it for rollback is not a
  // promise to implement that behavior in this task. Keep the headline and
  // actual acceptance/verification clauses; frozen explicit matrices still win.
  label = label.split("｜").filter((part) => !/^\s*(?:上下文|回滚)\s*[：:]/.test(part)).join("｜");
  return label
    .replace(/(?:\.?\.?\/)?(?:[a-z0-9_.-]+\/)+[a-z0-9_.-]+/gi, " ")
    .replace(/\b[a-z0-9_.-]+\.(?:[cm]?[jt]sx?|html?|css|scss|json|md|sql|ya?ml|toml|gitkeep)\b/gi, " ");
}

function isArtifactInventoryCriterion(label: string) {
  const paths = label.match(/(?:\.?\.?\/)?(?:[a-z0-9_.-]+\/)+[a-z0-9_.-]+/gi) || [];
  if (paths.length < 2 || !/^\s*(?:创建|新增|添加|补充)/.test(label)) return false;
  const semantic = acceptanceCriterionSemanticText(label).replace(/[\s、，,；;。和及与]+/g, "");
  return /^(?:创建|新增|添加|补充)(?:文件|目录|清单)?$/.test(semantic);
}

export function acceptanceCriterionRef(taskId: string, criterionId: string) {
  return `${taskId}:${criterionId}`;
}

export function acceptanceCriterionRefs(value: string) {
  return [...new Set([...value.matchAll(/\b(task_[a-z0-9_-]+):(AC-\d{2})\b/gi)].map((match) => `${match[1]}:${match[2].toUpperCase()}`))];
}

export function validationEvidenceKinds(validation: ValidationResult, criterionId: string): AcceptanceEvidenceKind[] {
  if (validation.evidenceScope === "prototype" || validation.stale || validation.status !== "passed" || !validation.acceptanceCriterionIds?.includes(criterionId)) return [];
  const kinds: AcceptanceEvidenceKind[] = [validation.kind];
  if (validation.kind === "test" && BROWSER_EVIDENCE_PATTERN.test(`${validation.command}\n${validation.output.join("\n")}`)) kinds.push("browser");
  kinds.push(...(validation.acceptanceEvidence?.find((item) => item.criterionId === criterionId)?.evidenceKinds || []));
  return [...new Set(kinds)];
}

export function criterionValidationKinds(task: Pick<AgentTask, "validations">, criterionId: string) {
  return [...new Set((task.validations || [])
    .filter((validation) => !validation.stale && validation.status === "passed" && validation.acceptanceCriterionIds?.includes(criterionId))
    .map((validation) => validation.kind))].sort() as ValidationResult["kind"][];
}

export function processCriterionPassed(task: Pick<AgentTask, "status" | "changes" | "validations">, label: string, validationKinds: ValidationResult["kind"][]) {
  const requiredKinds = requiredValidationKinds(label);
  if (requiredKinds.length > 0) return requiredKinds.every((kind) => validationKinds.includes(kind));
  if (/逐文件审阅|自动纳入工作区/.test(label)) {
    return task.status === "done" && (task.changes || []).every((change) => change.review === "accepted");
  }
  return false;
}
