import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, lstatSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { AgentRole, AppSettings, Project, SkillApplicability, WorkflowReference, WorkflowSkillReferenceFile, WorkflowSkillSnapshot, WorkflowStageId, WorkflowSkillSummary, WorkflowSkillDetail } from "../domain/project/types";
import { projectDeliveryProfile } from "../domain/project/delivery-profile";
import { installedSkillRoot, SECURE_CODING_SKILL_ID } from "./secure-coding-policy";

type WorkflowStageDefinition = { id: WorkflowStageId; role: AgentRole; skill: string };
type WorkflowDefinition = { id: string; version: number; name: string; description: string; stages: WorkflowStageDefinition[] };
type SkillDocument = { name: string; version: number; description: string; instructions: string; references: WorkflowSkillReferenceFile[] };
export type WorkflowStageContext = { workflow: WorkflowDefinition; stage: WorkflowStageDefinition; skill: SkillDocument; reference: WorkflowReference; snapshot: WorkflowSkillSnapshot };

const workflowRoot = resolve(process.env.SPECPILOT_WORKFLOW_DIR || "workflows");
const skillRoot = resolve(process.env.SPECPILOT_SKILL_DIR || "skills");
const userSkillRoot = resolve(process.env.SPECPILOT_USER_SKILL_DIR || join(process.env.SPECPILOT_DATA_DIR || ".specpilot", "skills"));
const stageSkillIds = new Set(["project-discovery", "implementation-planning", "interactive-prototype", "fullstack-implementation", "runtime-verification", "repair-loop", "project-handoff"]);

export type SkillSelectionContext = { stageId: WorkflowStageId; capabilities: string[]; projectKind?: string; text?: string };
export function projectSkillContext(project: Pick<Project, "analysis" | "summary" | "scope">, stageId: WorkflowStageId): SkillSelectionContext {
  return { stageId, capabilities: projectDeliveryProfile(project).capabilities, projectKind: project.analysis.projectKind, text: [project.summary, ...project.scope].join(" ") };
}

function skillApplicability(source: string): SkillApplicability | undefined {
  const metadata = parseFrontmatter(source);
  const list = (value?: string) => (value || "").replace(/^\[|\]$/g, "").split(",").map((item) => item.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const stages = list(metadata.stages).filter(isStageId);
  const capabilities = list(metadata.capabilities);
  if (!stages.length || stages.length !== list(metadata.stages).length || capabilities.some((item) => !["ui", "library", "http-api", "cli", "worker"].includes(item))) return undefined;
  return { stages, capabilities: list(metadata.capabilities).filter((value): value is SkillApplicability["capabilities"][number] => ["ui", "library", "http-api", "cli", "worker"].includes(value)), projectKinds: list(metadata.projectKinds), keywords: list(metadata.keywords) };
}

function skillIdValid(id: string) { return /^[a-z0-9][a-z0-9-]{0,63}$/i.test(id); }
function skillPath(root: string, id: string) { return resolve(root, id, "SKILL.md"); }
function skillSummary(root: string, id: string, source: "built-in" | "user"): WorkflowSkillSummary | undefined {
  const path = skillPath(root, id);
  if (!skillIdValid(id) || !isInside(root, path) || !existsSync(path)) return undefined;
  const document = readSkillHeader(root, id);
  return { id, name: document.name, description: document.description, version: document.version, source, editable: source === "user", kind: source === "built-in" && stageSkillIds.has(id) ? "stage" : "specialist", applicability: skillApplicability(document.instructions) };
}
function readSkillHeader(root: string, skillName: string) {
  const skillPathname = skillPath(root, skillName);
  if (!isInside(root, skillPathname) || !existsSync(skillPathname)) throw new Error(`找不到 Skill：${skillName}`);
  const source = readFileSync(skillPathname, "utf8");
  const frontmatter = parseFrontmatter(source);
  const version = Number(frontmatter.version || 1);
  return { name: frontmatter.name || skillName, version: Number.isInteger(version) && version > 0 ? version : 1, description: frontmatter.description || "", instructions: source };
}
function readSkillFromRoot(root: string, skillName: string): SkillDocument {
  const header = readSkillHeader(root, skillName);
  const referencesRoot = join(root, skillName, "references");
  return { ...header, references: existsSync(referencesRoot) ? collectFiles(referencesRoot).map((path) => ({ path: relative(referencesRoot, path), content: readFileSync(path, "utf8") })) : [] };
}

export function listWorkflowSkills(): WorkflowSkillSummary[] {
  const list = (root: string, source: "built-in" | "user") => existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== SECURE_CODING_SKILL_ID).map((entry) => skillSummary(root, entry.name, source)).filter((item): item is WorkflowSkillSummary => Boolean(item)) : [];
  const required = skillSummary(installedSkillRoot, SECURE_CODING_SKILL_ID, "built-in");
  return [...(required ? [{ ...required, requiredForCoding: true }] : []), ...list(skillRoot, "built-in"), ...list(userSkillRoot, "user")].sort((a, b) => a.name.localeCompare(b.name));
}

export function getWorkflowSkill(id: string): WorkflowSkillDetail | undefined {
  if (!skillIdValid(id)) return undefined;
  const requiredForCoding = id === SECURE_CODING_SKILL_ID;
  const source: "built-in" | "user" = !requiredForCoding && existsSync(skillPath(userSkillRoot, id)) ? "user" : "built-in";
  const root = requiredForCoding ? installedSkillRoot : source === "user" ? userSkillRoot : skillRoot;
  const document = skillSummary(root, id, source);
  if (!document) return undefined;
  const detail = readSkillFromRoot(root, id);
  return { ...document, ...(requiredForCoding ? { requiredForCoding: true } : {}), body: detail.instructions, references: detail.references.map((file) => file.path) };
}

export function saveWorkflowSkill(input: { id?: string; name: string; description?: string; body: string; source?: "built-in" | "user"; applicability?: SkillApplicability }): WorkflowSkillDetail {
  const id = (input.id || input.name).trim().toLowerCase().replace(/\s+/g, "-");
  if (id === SECURE_CODING_SKILL_ID) throw new Error("平台安全编码规则为只读");
  if (!skillIdValid(id)) throw new Error("Skill ID 只能包含字母、数字和短横线");
  if (!input.body.trim()) throw new Error("Skill 内容不能为空");
  const source = input.source === "built-in" && existsSync(skillPath(skillRoot, id)) ? "built-in" : "user";
  const root = source === "built-in" ? skillRoot : userSkillRoot;
  if (source === "user" && existsSync(skillPath(skillRoot, id))) throw new Error("请为自定义技能使用独立 ID，保留官方技能的来源");
  const existing = source === "built-in" ? readSkillFromRoot(root, id) : (existsSync(skillPath(root, id)) ? readSkillFromRoot(root, id) : undefined);
  const version = (existing?.version || 0) + 1;
  const applicability = input.applicability || skillApplicability(input.body) || (existing && skillApplicability(existing.instructions));
  const scope = applicability ? `stages: ${applicability.stages.join(",")}\ncapabilities: ${applicability.capabilities.join(",")}\nprojectKinds: ${(applicability.projectKinds || []).join(",")}\nkeywords: ${(applicability.keywords || []).join(",")}\n` : "";
  const body = `---\nname: ${id}\nversion: ${version}\ndescription: ${(input.description?.trim() || "用户自定义 Skill").replace(/[\r\n]/g, " ")}\n${scope}---\n\n${input.body.replace(/^---[\s\S]*?---\s*/, "").trim()}\n`;
  const directory = resolve(root, id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "SKILL.md"), body, "utf8");
  return getWorkflowSkill(id)!;
}

export function deleteWorkflowSkill(id: string) {
  if (id === SECURE_CODING_SKILL_ID || !skillIdValid(id) || !existsSync(skillPath(userSkillRoot, id))) return false;
  rmSync(resolve(userSkillRoot, id), { recursive: true, force: true });
  return true;
}

export function cloneWorkflowSkill(id: string, requestedName?: string) {
  const source = getWorkflowSkill(id);
  if (!source) throw new Error("指定 Skill 不存在");
  const name = (requestedName || `${source.id}-custom`).trim().toLowerCase().replace(/\s+/g, "-");
  const stage = readWorkflow().stages.find((item) => item.skill === id)?.id;
  return saveWorkflowSkill({ id: name, name, description: source.description, body: source.body.replace(/^---[\s\S]*?---\s*/, ""), applicability: source.applicability || (stage ? { stages: [stage], capabilities: stage === "prototype" ? ["ui"] : [] } : undefined) });
}

export function selectSpecialistSkills(settings: Pick<AppSettings, "disabledSkillIds">, context: SkillSelectionContext, maxItems = 3) {
  const disabled = new Set(settings.disabledSkillIds || []);
  return listWorkflowSkills().filter((skill) => {
    const scope = skill.applicability;
    return skill.kind === "specialist" && !skill.requiredForCoding && (skill.source === "built-in" || !disabled.has(skill.id)) && scope?.stages.includes(context.stageId)
      && (!scope.capabilities.length || scope.capabilities.some((item) => context.capabilities.includes(item)))
      && (!scope.projectKinds?.length || scope.projectKinds.includes(context.projectKind || ""))
      && (!scope.keywords?.length || scope.keywords.some((keyword) => context.text?.toLowerCase().includes(keyword.toLowerCase())));
  }).sort((a, b) => Number(b.source === "user") - Number(a.source === "user") || a.id.localeCompare(b.id)).slice(0, Math.max(0, Math.min(3, maxItems))).map((skill) => {
    const root = skill.source === "user" ? userSkillRoot : skillRoot;
    const document = readSkillFromRoot(root, skill.id);
    return { id: skill.id, version: skill.version, checksum: createHash("sha256").update(JSON.stringify(document)).digest("hex"), reason: `${context.stageId} · ${skill.applicability!.capabilities.join(" / ") || "通用能力"}`, instructions: document.instructions, references: document.references };
  });
}

/** Enabled specialist and user skills exposed as on-demand references in native workspace turns. */
export function listNativeWorkspaceSkills(settings: Pick<AppSettings, "disabledSkillIds">) {
  const disabled = new Set(settings.disabledSkillIds || []);
  return listWorkflowSkills()
    .filter((skill) => skill.kind === "specialist" && !skill.requiredForCoding && (skill.source === "built-in" || !disabled.has(skill.id)))
    .sort((a, b) => Number(b.source === "user") - Number(a.source === "user") || a.id.localeCompare(b.id))
    .map((skill) => {
      const root = skill.source === "user" ? userSkillRoot : skillRoot;
      const header = readSkillHeader(root, skill.id);
      const referencesRoot = join(root, skill.id, "references");
      const references = existsSync(referencesRoot)
        ? collectFiles(referencesRoot).map((path) => {
          const stat = statSync(path);
          return { path: relative(referencesRoot, path), size: stat.size, mtimeMs: stat.mtimeMs };
        })
        : [];
      const checksum = createHash("sha256").update(JSON.stringify({ id: skill.id, version: header.version, instructions: header.instructions, references })).digest("hex");
      return {
        id: skill.id, name: header.name, description: header.description, version: header.version, source: skill.source,
        instructions: header.instructions, checksum,
        referencesDirectory: references.length ? referencesRoot : undefined,
        referencePaths: references.map((item) => item.path)
      };
    });
}

/** Compatibility entry point. An absent context deliberately injects nothing. */
export function composeEnabledUserSkillInstructions(settings: Pick<AppSettings, "disabledSkillIds">, context?: SkillSelectionContext) {
  return context ? composeSpecialistInstructions(selectSpecialistSkills(settings, context)) : "";
}

function composeSpecialistInstructions(skills: NonNullable<WorkflowSkillSnapshot["specialistSkills"]>) {
  return skills.map((skill) => `\n\n## Specialist skill: ${skill.id} v${skill.version}\nSelection: ${skill.reason}\nChecksum: ${skill.checksum}\n${skill.instructions}${skill.references.map((file) => `\n### ${file.path}\n${file.content}`).join("")}`).join("");
}

export function getWorkflowStageContext(stageId: WorkflowStageId, context?: SkillSelectionContext, settings: Pick<AppSettings, "disabledSkillIds"> = {}): WorkflowStageContext {
  const workflow = readWorkflow();
  const stage = workflow.stages.find((item) => item.id === stageId);
  if (!stage) throw new Error(`工作流缺少阶段：${stageId}`);
  const skill = readSkill(stage.skill);
  const specialistSkills = context ? selectSpecialistSkills(settings, { ...context, stageId }) : [];
  const checksum = createHash("sha256").update(JSON.stringify({ workflow, stage, skill, specialistSkills })).digest("hex");
  const reference: WorkflowReference = { workflowId: workflow.id, workflowVersion: workflow.version, stageId, skillName: skill.name, skillVersion: skill.version, checksum, ...(specialistSkills.length ? { selectedSkills: specialistSkills.map(({ id, version, checksum, reason }) => ({ id, version, checksum, reason })) } : {}) };
  const snapshot: WorkflowSkillSnapshot = { ...reference, instructions: skill.instructions, references: skill.references.map((file) => ({ ...file })), capturedAt: new Date().toISOString(), ...(context ? { specialistSkills } : {}) };
  return { workflow, stage, skill, reference, snapshot };
}

export function composeWorkflowInstructions(context: WorkflowSkillSnapshot, referenceDelivery: "inline" | "workspace" = "inline") {
  const onDisk = referenceDelivery === "workspace" && context.skillName === "interactive-prototype";
  if (onDisk) {
    const root = `.specpilot/skills/${context.skillName}`;
    const files = ["SKILL.md", ...context.references.map(file => file.path), ...(context.specialistSkills?.length ? ["specialists.md"] : [])];
    return `\n\nWorkflow: ${context.workflowId} v${context.workflowVersion} · ${context.stageId} · ${context.checksum}\n工作区已固定本次 Skill。先读 SKILL.md，交互清单格式见 prototype-output-contract.md，其余按需读取：\n${files.map(file => root + "/" + file).join("\n")}`;
  }
  const references = context.references.length
    ? `\n\n## Skill references\n${context.references.map(file => `### ${file.path}\n${file.content}`).join("\n\n")}`
    : "";
  return `\n\n## SpecPilot workflow\nWorkflow: ${context.workflowId} v${context.workflowVersion}\nStage: ${context.stageId}\nSkill: ${context.skillName} v${context.skillVersion}\nChecksum: ${context.checksum}\n\n${context.instructions}${references}${composeSpecialistInstructions(context.specialistSkills || [])}`;
}

export function materializeWorkflowSkill(snapshot: WorkflowSkillSnapshot | undefined, workspace: string) {
  if (!snapshot) return [];
  const root = resolve(workspace, ".specpilot", "skills", snapshot.skillName);
  const written = [join(root, "SKILL.md")];
  mkdirSync(root, { recursive: true });
  writeFileSync(written[0], snapshot.instructions, "utf8");
  if (snapshot.specialistSkills?.length) {
    const target = join(root, "specialists.md");
    writeFileSync(target, composeSpecialistInstructions(snapshot.specialistSkills), "utf8");
    written.push(target);
  }
  for (const reference of snapshot.references) {
    const target = safeChildPath(root, reference.path);
    if (!target) throw new Error(`工作流 Skill 参考文件路径不正确：${reference.path}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, reference.content, "utf8");
    written.push(target);
  }
  return written;
}

export function validateWorkflowDefinition(input: unknown): WorkflowDefinition {
  if (!input || typeof input !== "object") throw new Error("工作流定义必须是对象");
  const value = input as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id.trim()) throw new Error("工作流缺少 id");
  if (typeof value.version !== "number" || !Number.isInteger(value.version) || value.version < 1) throw new Error("工作流版本不正确");
  if (typeof value.name !== "string" || !value.name.trim()) throw new Error("工作流缺少名称");
  if (typeof value.description !== "string") throw new Error("工作流缺少描述");
  if (!Array.isArray(value.stages) || value.stages.length === 0) throw new Error("工作流缺少 stages");
  const stages = value.stages.map((item) => {
    if (!item || typeof item !== "object") throw new Error("工作流阶段格式不正确");
    const stage = item as Record<string, unknown>;
    if (!isStageId(stage.id) || !isRole(stage.role) || typeof stage.skill !== "string" || !stage.skill.trim()) throw new Error("工作流阶段字段不完整");
    return { id: stage.id, role: stage.role, skill: stage.skill };
  });
  if (new Set(stages.map((stage) => stage.id)).size !== stages.length) throw new Error("工作流阶段 id 重复");
  return { id: value.id, version: value.version, name: value.name, description: value.description, stages };
}

function readWorkflow() {
  const path = join(workflowRoot, "full-project", "WORKFLOW.yaml");
  if (!existsSync(path)) throw new Error(`找不到完整项目工作流：${path}`);
  return validateWorkflowDefinition(JSON.parse(readFileSync(path, "utf8")));
}

function readSkill(skillName: string): SkillDocument {
  const skillPath = join(skillRoot, skillName, "SKILL.md");
  if (!isInside(skillRoot, skillPath) || !existsSync(skillPath)) throw new Error(`找不到工作流 Skill：${skillName}`);
  const source = readFileSync(skillPath, "utf8");
  const frontmatter = parseFrontmatter(source);
  if (frontmatter.name !== skillName) throw new Error(`Skill 名称与目录不一致：${skillName}`);
  const version = Number(frontmatter.version);
  if (!Number.isInteger(version) || version < 1) throw new Error(`Skill 版本不正确：${skillName}`);
  const referencesRoot = join(skillRoot, skillName, "references");
  const references = existsSync(referencesRoot) ? collectFiles(referencesRoot).map((path) => ({ path: relative(referencesRoot, path), content: readFileSync(path, "utf8") })) : [];
  return { name: skillName, version, description: frontmatter.description || "", instructions: source, references };
}

export function parseFrontmatter(source: string) {
  const match = source.match(/^---\n([\s\S]*?)\n---\n?/);
  const values: Record<string, string> = {};
  for (const line of match?.[1]?.split("\n") || []) {
    const separator = line.indexOf(":");
    if (separator > 0) values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

function collectFiles(root: string): string[] {
  if (lstatSync(root).isSymbolicLink()) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? collectFiles(path) : entry.isFile() ? [path] : [];
  }).sort();
}

function safeChildPath(root: string, candidate: string) {
  const path = resolve(root, candidate);
  return isInside(root, path) ? path : undefined;
}

function isInside(root: string, candidate: string) {
  const prefix = `${resolve(root)}${resolve(root).endsWith("/") ? "" : "/"}`;
  return candidate === resolve(root) || candidate.startsWith(prefix);
}

function isStageId(value: unknown): value is WorkflowStageId {
  return ["discovery", "planning", "prototype", "implementation", "verification", "repair", "handoff"].includes(value as WorkflowStageId);
}

function isRole(value: unknown): value is AgentRole { return ["thinking", "execution", "review"].includes(value as AgentRole); }
