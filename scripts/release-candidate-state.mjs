import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

/**
 * Build a read/write isolated StateStore snapshot for release-candidate
 * verification.  The production state is never modified: the base manifest
 * supplies globals and the project order, while one independently verified
 * candidate project replaces the matching project/collection references.
 * Content-addressed objects are copied into the bridge sidecar so the result
 * can be loaded by the normal StateStore without a special report override.
 */
const baseStatePath = resolve(process.env.SPECPILOT_BASE_STATE || ".specpilot/state/app-state.json");
const candidateStatePath = resolve(process.env.SPECPILOT_CANDIDATE_STATE || ".specpilot/evidence/release-candidate-20261110/saas-rc-state.json");
const baseObjectsPath = resolve(process.env.SPECPILOT_BASE_OBJECTS || `${baseStatePath}.objects`);
const candidateObjectsPath = resolve(process.env.SPECPILOT_CANDIDATE_OBJECTS || ".specpilot/evidence/saas-handoff-20261103/app-state.json.objects");
const outputDirectory = resolve(process.env.SPECPILOT_RELEASE_BRIDGE_DIR || ".specpilot/evidence/release-candidate-20261110/state-bridge");
const outputStatePath = resolve(process.env.SPECPILOT_RELEASE_BRIDGE_STATE || `${outputDirectory}/app-state.json`);

function readJson(path) {
  if (!existsSync(path)) throw new Error(`缺少状态文件：${path}`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function assertManifest(value, label) {
  if (!value || value.storageFormat !== "scoped-records-v1" || value.schemaVersion !== 3 || !value.projects || !value.collections || !Array.isArray(value.projectOrder)) {
    throw new Error(`${label}不是受支持的 scoped-records-v1 状态清单`);
  }
}

function copyObjects(source, destination) {
  if (!existsSync(source)) throw new Error(`缺少状态对象目录：${source}`);
  mkdirSync(destination, { recursive: true });
  cpSync(source, destination, { recursive: true, force: true, errorOnExist: false });
}

const base = readJson(baseStatePath);
const candidate = readJson(candidateStatePath);
assertManifest(base, "主状态");
assertManifest(candidate, "候选状态");
const candidateIds = Object.keys(candidate.projects);
if (candidateIds.length !== 1) throw new Error(`候选状态必须只包含一个项目，实际为 ${candidateIds.length} 个`);
const projectId = candidateIds[0];
if (!base.projects[projectId]) throw new Error(`主状态没有候选项目：${projectId}`);
if (candidate.projectOrder[0] !== projectId) throw new Error("候选项目索引与项目引用不一致");

const bridge = structuredClone(base);
bridge.projects[projectId] = candidate.projects[projectId];
for (const [collection, refs] of Object.entries(bridge.collections)) {
  if (Object.hasOwn(candidate.collections, collection)) {
    const candidateRef = candidate.collections[collection][projectId];
    if (candidateRef) refs[projectId] = candidateRef;
    else delete refs[projectId];
  }
}
for (const [jobId, job] of Object.entries(bridge.generationJobs)) if (job.projectId === projectId) delete bridge.generationJobs[jobId];
for (const [jobId, job] of Object.entries(candidate.generationJobs || {})) bridge.generationJobs[jobId] = job;
bridge.projectEpochs[projectId] = candidate.projectEpochs[projectId];
if (!bridge.projectEpochs[projectId]) throw new Error("候选项目缺少运行 epoch");
const sourceDigest = createHash("sha256").update(readFileSync(baseStatePath)).update(readFileSync(candidateStatePath)).digest("hex");
bridge.commitId = `release-candidate-bridge-${sourceDigest.slice(0, 24)}`;
bridge.bridge = { kind: "release-candidate", projectId, baseStatePath, candidateStatePath, candidateObjectsPath, sourceDigest };

mkdirSync(outputDirectory, { recursive: true });
copyObjects(baseObjectsPath, `${outputStatePath}.objects`);
copyObjects(candidateObjectsPath, `${outputStatePath}.objects`);
writeFileSync(outputStatePath, `${JSON.stringify(bridge, null, 2)}\n`, "utf8");
console.log(JSON.stringify({ outputStatePath, objectsPath: `${outputStatePath}.objects`, projectId, sourceDigest, projectOrder: bridge.projectOrder.length }));
