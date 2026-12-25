import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const distEntry = join(root, "dist", "index.html");
const temporaryDirectory = mkdtempSync(join(tmpdir(), "specpilot-release-smoke-"));
const stateFile = join(temporaryDirectory, "app-state.json");
let child;

function reservePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("临时端口分配失败"));
      server.close((error) => error ? reject(error) : resolvePort(address.port));
    });
  });
}

async function fetchUntilReady(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      lastError = new Error(`${url} returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw lastError || new Error(`等待 ${url} 超时`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertMaterialBytes(backup, material, history, expected) {
  assert(material && material.version === 2 && history.length === 1 && history[0].version === 1, "素材当前版本或历史版本丢失");
  for (const record of [material, ...history]) {
    const bytes = Buffer.from(backup.files[record.storageKey]?.contentBase64 ?? "", "base64");
    assert(bytes.equals(expected[record.version]), `素材 v${record.version} 字节在迁移后发生变化`);
  }
}

try {
  assert(existsSync(distEntry), "缺少 dist/index.html，请先执行 pnpm run build");
  const materialBytes = { 1: Buffer.from([0, 255, 128, 13, 10]), 2: Buffer.from([255, 0, 128, 10, 13, 1]) };
  function seedMaterial(owner, version) {
    const storageKey = `${owner}/data-v${version}.bin`;
    const path = join(temporaryDirectory, "materials", storageKey);
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, materialBytes[version]);
    return { id: `${owner}_material`, type: "asset", purpose: "asset", sourceKind: "asset", label: "data.bin", name: "data.bin", mimeType: "application/octet-stream", storageKey, version, size: materialBytes[version].length, createdAt: new Date().toISOString() };
  }
  const projectMaterial = seedMaterial("release_smoke_project", 2);
  const projectHistory = seedMaterial("release_smoke_project", 1);
  const workspaceMaterial = seedMaterial("_workspace", 2);
  const workspaceHistory = seedMaterial("_workspace", 1);
  const smokeProject = {
    id: "release_smoke_project",
    name: "发布烟测项目",
    type: "website",
    summary: "隔离发布烟测",
    scope: ["首页"],
    missing: [],
    materials: [projectMaterial],
    analysis: {
      projectKind: "website",
      projectType: "官网",
      summary: "隔离发布烟测",
      coreLoop: ["打开首页"],
      users: ["访客"],
      scope: ["首页"],
      missing: [],
      questions: [],
      confidence: 1,
      source: { providerId: "release-smoke", providerName: "发布烟测", createdAt: new Date().toISOString() }
    },
    createdAt: new Date().toISOString()
  };
  writeFileSync(stateFile, `${JSON.stringify({ schemaVersion: 1, projects: [smokeProject], workspaceMaterials: [workspaceMaterial], workspaceMaterialHistory: { [workspaceMaterial.id]: [workspaceHistory] }, materialHistory: { [smokeProject.id]: { [projectMaterial.id]: [projectHistory] } } }, null, 2)}\n`, "utf8");
  const port = await reservePort();
  const logs = [];
  child = spawn("pnpm", ["exec", "tsx", "src/server/index.ts"], {
    cwd: root,
    env: { ...process.env, NODE_ENV: "production", PORT: String(port), SPECPILOT_DATA_DIR: temporaryDirectory, SPECPILOT_STATE_FILE: stateFile, SPECPILOT_MATERIAL_DIR: join(temporaryDirectory, "materials"), SPECPILOT_PROJECT_WORKSPACE_DIR: join(temporaryDirectory, "workspaces"), SPECPILOT_CHECKPOINT_DIR: join(temporaryDirectory, "checkpoints"), SPECPILOT_USER_SKILL_DIR: join(temporaryDirectory, "skills"), SPECPILOT_BUILD_ID: "release-smoke" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  await fetchUntilReady(`${baseUrl}/api/health`);

  const pageResponse = await fetch(`${baseUrl}/`);
  const page = await pageResponse.text();
  const versionResponse = await fetch(`${baseUrl}/api/version`);
  const version = await versionResponse.json();
  const startupResponse = await fetch(`${baseUrl}/api/startup-check`);
  const startup = await startupResponse.json();
  const storageResponse = await fetch(`${baseUrl}/api/storage/health`);
  const storage = await storageResponse.json();

  assert(pageResponse.ok && page.includes('id="root"'), "生产首页未返回可挂载的应用 HTML");
  for (const path of ["/workbench-v2", "/workbench-v2/", "/workbench-v2/index.html", "/index", "/index.html", "/unknown-page"]) {
    const response = await fetch(baseUrl + path, { redirect: "manual", headers: { Accept: "text/html" } });
    assert(response.status === 404, `非工作台入口 ${path} 应返回 404，实际返回 ${response.status}`);
  }
  assert(versionResponse.ok && version.environment === "production" && version.build === "release-smoke", "版本接口未报告本次生产构建");
  assert(startupResponse.ok && startup.status === "ready", `启动检查未通过：${JSON.stringify(startup)}`);
  assert(startup.checks.some((check) => check.id === "state-schema" && check.status === "passed"), "启动检查缺少状态格式结果");
  assert(storageResponse.ok && storage.schemaVersion === 3, "隔离状态文件未按当前格式加载");
  assert(readFileSync(stateFile, "utf8").includes('"schemaVersion": 3'), "临时状态文件未迁移到当前格式");

  const workspaceBackupResponse = await fetch(`${baseUrl}/api/workspace/backup`);
  const workspaceBackup = await workspaceBackupResponse.text();
  const workspaceImportForm = new FormData();
  workspaceImportForm.append("backup", new Blob([workspaceBackup], { type: "application/json" }), "workspace.specpilot-workspace.json");
  const workspaceImportResponse = await fetch(`${baseUrl}/api/workspace/import`, { method: "POST", body: workspaceImportForm });
  const workspaceImport = await workspaceImportResponse.json();
  assert(workspaceBackupResponse.ok && workspaceBackup.includes('"format": "specpilot-workspace-resources"'), "资源包导出未返回有效格式");
  assert(workspaceImportResponse.status === 201 && workspaceImport.materials === 1 && workspaceImport.materialVersions === 1, "资源包导入回放未完成");
  const workspaceReexport = await (await fetch(`${baseUrl}/api/workspace/backup`)).json();
  const importedMaterial = workspaceReexport.workspaceMaterials.find((material) => material.id !== workspaceMaterial.id);
  assertMaterialBytes(workspaceReexport, importedMaterial, workspaceReexport.workspaceMaterialHistory[importedMaterial?.id] || [], materialBytes);

  const projectBackupResponse = await fetch(`${baseUrl}/api/projects/release_smoke_project/backup`);
  const projectBackup = await projectBackupResponse.text();
  const projectImportForm = new FormData();
  projectImportForm.append("backup", new Blob([projectBackup], { type: "application/json" }), "project.specpilot-project.json");
  const projectImportResponse = await fetch(`${baseUrl}/api/projects/import`, { method: "POST", body: projectImportForm });
  const importedProject = await projectImportResponse.json();
  assert(projectBackupResponse.ok && projectBackup.includes('"format": "specpilot-project-backup"'), "项目备份导出未返回有效格式");
  assert(projectImportResponse.status === 201 && importedProject.id && importedProject.id !== "release_smoke_project", "项目备份导入回放未完成");
  const projectReexport = await (await fetch(`${baseUrl}/api/projects/${importedProject.id}/backup`)).json();
  const importedProjectMaterial = projectReexport.project.materials[0];
  assertMaterialBytes(projectReexport, importedProjectMaterial, projectReexport.materialHistory[importedProjectMaterial?.id] || [], materialBytes);
  // Rejected bytes must not create a second project or mutate shared resources.
  const corruptBackup = JSON.parse(projectBackup);
  corruptBackup.files[Object.keys(corruptBackup.files)[0]].contentBase64 = "YQ==broken";
  const corruptForm = new FormData();
  corruptForm.append("backup", new Blob([JSON.stringify(corruptBackup)], { type: "application/json" }), "corrupt.specpilot-project.json");
  const rejected = await fetch(`${baseUrl}/api/projects/import`, { method: "POST", body: corruptForm });
  assert(rejected.status === 400, "损坏素材编码未在 HTTP 导入时被拦截");
  const projectsAfter = await (await fetch(`${baseUrl}/api/projects`)).json();
  assert(projectsAfter.projects.length === 2, "失败导入改变了项目数量");
  assert(existsSync(join(temporaryDirectory, "imports")), "导入临时目录未隔离到外部数据目录");

  console.log(JSON.stringify({ ok: true, port, build: version.build, startup: startup.status, checks: startup.checks.length, isolatedState: true, workspaceRoundTrip: true, projectRoundTrip: true, binaryHistoryRoundTrip: true, corruptImportRejected: true }));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolveExit) => child.once("exit", resolveExit)),
      new Promise((resolveWait) => setTimeout(resolveWait, 2_000))
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
