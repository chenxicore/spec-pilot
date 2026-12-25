import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = packageJson.version;
const releaseDir = resolve(process.env.SPECPILOT_RELEASE_DIR || join(root, "release"));
const archiveName = `specpilot-v${version}-${process.platform}-${process.arch}.tar.gz`;
const archivePath = join(releaseDir, archiveName);
const archiveHashPath = `${archivePath}.sha256`;
const previousArchiveEnv = process.env.SPECPILOT_PREVIOUS_ARCHIVE?.trim()
  ? resolve(process.env.SPECPILOT_PREVIOUS_ARCHIVE.trim())
  : undefined;
const hasRealPreviousArchive = Boolean(previousArchiveEnv && existsSync(previousArchiveEnv));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Buffer(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Json(value) {
  return sha256Buffer(Buffer.from(JSON.stringify(value), "utf8"));
}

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

async function fetchUntilReady(url, timeoutMs = 20_000) {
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
    await new Promise((wait) => setTimeout(wait, 200));
  }
  throw lastError || new Error(`等待 ${url} 超时`);
}

function verifyExtractedManifest(appRoot) {
  const manifestPath = join(appRoot, "manifest.json");
  const manifestShaPath = join(appRoot, "manifest.sha256");
  assert(existsSync(manifestPath) && existsSync(manifestShaPath), "解包目录缺少 manifest.json 或 manifest.sha256");
  const expectedManifestHash = readFileSync(manifestShaPath, "utf8").trim().split(/\s+/)[0];
  assert(sha256(manifestPath) === expectedManifestHash, "manifest.sha256 校验失败");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const entry of manifest.files || []) {
    const target = join(appRoot, entry.path);
    assert(existsSync(target), `manifest 文件缺失：${entry.path}`);
    assert(sha256(target) === entry.sha256, `manifest 文件校验和不一致：${entry.path}`);
  }
  return manifest.files?.length || 0;
}

export function findUnpackedAppRoot(parentDir) {
  const isAppRoot = (dir) =>
    existsSync(join(dir, "package.json")) &&
    existsSync(join(dir, "install.sh")) &&
    existsSync(join(dir, "run.sh"));
  if (isAppRoot(parentDir)) return parentDir;
  const candidates = readdirSync(parentDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => join(parentDir, entry.name))
    .sort()
    .filter(isAppRoot);
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    return candidates.find((dir) => basename(dir).startsWith("specpilot")) || candidates[0];
  }
  throw new Error(`未在 ${parentDir} 中找到有效解包目录（缺少 package.json / install.sh / run.sh）`);
}

function projectBackupDigest(backup) {
  const materialRecords = [
    ...(backup.project?.materials || []).map((item) => ({ scope: "current", item })),
    ...Object.values(backup.materialHistory || {}).flat().map((item) => ({ scope: "history", item }))
  ];
  const binaryDigests = materialRecords
    .map(({ scope, item }) => {
      const file = item.storageKey ? backup.files?.[item.storageKey] : undefined;
      assert(file?.contentBase64, `备份缺少材料二进制内容：${item.name || item.id}`);
      const bytes = Buffer.from(file.contentBase64, "base64");
      return {
        scope,
        name: item.name || item.label || "",
        version: item.version || 1,
        bytes: bytes.length,
        sha256: sha256Buffer(bytes)
      };
    })
    .sort((a, b) => `${a.scope}:${a.version}:${a.name}`.localeCompare(`${b.scope}:${b.version}:${b.name}`));

  const normalizedDeliverables = [...(backup.deliverables || [])]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map(({ id, title, lines, version: delVersion, status }) => ({ id, title, lines, version: delVersion, status }));
  const normalizedHistory = Object.fromEntries(
    Object.entries(backup.deliverableHistory || {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, items]) => [id, items.map(({ id: itemId, title, lines, version: itemVer, status }) => ({ id: itemId, title, lines, version: itemVer, status }))])
  );
  const normalizedRevisions = [...(backup.revisions || [])]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map(({ id, request, affectedDeliverables }) => ({ id, request, affectedDeliverables }));

  return {
    projectName: backup.project?.name,
    projectType: backup.project?.type,
    deliverablesHash: sha256Json(normalizedDeliverables),
    deliverableHistoryHash: sha256Json(normalizedHistory),
    revisionsHash: sha256Json(normalizedRevisions),
    binaryDigests
  };
}

function workspaceBackupDigest(backup) {
  const records = [
    ...(backup.workspaceMaterials || []).map((item) => ({ scope: "current", item })),
    ...Object.values(backup.workspaceMaterialHistory || {}).flat().map((item) => ({ scope: "history", item }))
  ];
  return records
    .map(({ scope, item }) => {
      const file = item.storageKey ? backup.files?.[item.storageKey] : undefined;
      assert(file?.contentBase64, `工作区备份缺少二进制内容：${item.name || item.id}`);
      const bytes = Buffer.from(file.contentBase64, "base64");
      return {
        scope,
        name: item.name || item.label || "",
        version: item.version || 1,
        bytes: bytes.length,
        sha256: sha256Buffer(bytes)
      };
    })
    .sort((a, b) => `${a.scope}:${a.version}:${a.name}`.localeCompare(`${b.scope}:${b.version}:${b.name}`));
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    new Promise((resolveWait) => setTimeout(resolveWait, 3_000))
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

function startRunScript(appRoot, dataDir, port, buildTag) {
  const logs = [];
  const env = {
    ...process.env,
    PORT: String(port),
    SPECPILOT_DATA_DIR: dataDir,
    SPECPILOT_BUILD_ID: `drill-${buildTag}`
  };
  delete env.npm_package_version;
  const child = spawn("sh", [join(appRoot, "run.sh")], {
    cwd: appRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  return { child, logs };
}

export async function runReleaseInstallDrill() {
  const drillRoot = mkdtempSync(join(tmpdir(), "specpilot-release-drill-"));
  const dataDir = join(drillRoot, "data");
  const recoveryDataDir = join(drillRoot, "recovery-data");
  const v1Parent = join(drillRoot, "install-v1");
  const v2Parent = join(drillRoot, "upgrade-v2");
  let activeChild;

  try {
  assert(existsSync(archivePath) && existsSync(archiveHashPath), `缺少发布包，请先执行 pnpm run release:package：${archivePath}`);
  const expectedArchiveHash = readFileSync(archiveHashPath, "utf8").trim().split(/\s+/)[0];
  assert(sha256(archivePath) === expectedArchiveHash, "发布包 .tar.gz SHA-256 校验失败");

  mkdirSync(v1Parent, { recursive: true });
  mkdirSync(v2Parent, { recursive: true });

  // Phase 1: Install older version (explicit SPECPILOT_PREVIOUS_ARCHIVE or simulated 0.0.9 staging)
  const sourcePrevArchive = hasRealPreviousArchive ? previousArchiveEnv : archivePath;
  execFileSync("tar", ["-xzf", sourcePrevArchive, "-C", v1Parent], { stdio: "pipe" });
  const v1Root = findUnpackedAppRoot(v1Parent);
  if (sourcePrevArchive === archivePath) verifyExtractedManifest(v1Root);

  execFileSync("sh", [join(v1Root, "install.sh")], {
    cwd: v1Root,
    env: { ...process.env, SPECPILOT_DATA_DIR: dataDir },
    stdio: "pipe"
  });
  let expectedOldVersion = JSON.parse(readFileSync(join(v1Root, "package.json"), "utf8")).version;
  if (!hasRealPreviousArchive) {
    const v1Pkg = JSON.parse(readFileSync(join(v1Root, "package.json"), "utf8"));
    v1Pkg.version = "0.0.9";
    writeFileSync(join(v1Root, "package.json"), `${JSON.stringify(v1Pkg, null, 2)}\n`, "utf8");
    expectedOldVersion = "0.0.9";
  }

  const port1 = await reservePort();
  const run1 = startRunScript(v1Root, dataDir, port1, expectedOldVersion);
  activeChild = run1.child;
  const base1 = `http://127.0.0.1:${port1}`;
  await fetchUntilReady(`${base1}/api/health`);

  const startup1 = await (await fetch(`${base1}/api/startup-check`)).json();
  assert(startup1.status === "ready", `旧版安装启动检查未通过：${JSON.stringify(startup1)}`);
  const v1VersionInfo = await (await fetch(`${base1}/api/version`)).json();
  assert(v1VersionInfo.version === expectedOldVersion, `旧版版本号不匹配：${JSON.stringify(v1VersionInfo)}`);

  // Seed workspace binary material + history
  const wsV1Binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 10, 20, 30, 40]);
  const wsV2Binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 99, 88, 77, 66, 55]);
  const workspaceSeed = {
    format: "specpilot-workspace-resources",
    version: 1,
    exportedAt: "2026-11-12T00:00:00.000Z",
    workspaceMaterials: [{
      id: "ws_mat_1",
      type: "constraint",
      purpose: "constraint",
      sourceKind: "reference",
      label: "brand-guide.png",
      name: "brand-guide.png",
      mimeType: "image/png",
      storageKey: "_workspace/brand-guide-v2.png",
      version: 2,
      size: wsV2Binary.length,
      createdAt: "2026-11-12T00:00:00.000Z"
    }],
    workspaceMaterialHistory: {
      ws_mat_1: [{
        id: "ws_mat_1",
        type: "constraint",
        purpose: "constraint",
        sourceKind: "reference",
        label: "brand-guide.png",
        name: "brand-guide.png",
        mimeType: "image/png",
        storageKey: "_workspace/brand-guide-v1.png",
        version: 1,
        size: wsV1Binary.length,
        createdAt: "2026-11-11T00:00:00.000Z"
      }]
    },
    designSystems: [],
    projectTemplates: [],
    prototypeStarters: [],
    companyTemplates: [],
    files: {
      "_workspace/brand-guide-v1.png": { name: "brand-guide.png", mimeType: "image/png", contentBase64: wsV1Binary.toString("base64") },
      "_workspace/brand-guide-v2.png": { name: "brand-guide.png", mimeType: "image/png", contentBase64: wsV2Binary.toString("base64") }
    }
  };
  const wsForm = new FormData();
  wsForm.append("backup", new Blob([JSON.stringify(workspaceSeed)], { type: "application/json" }), "ws.specpilot-workspace.json");
  const wsImportRes = await fetch(`${base1}/api/workspace/import`, { method: "POST", body: wsForm });
  assert(wsImportRes.status === 201, `工作区资源导入失败：HTTP ${wsImportRes.status}`);

  // Seed rich project with binary history, deliverables, deliverableHistory, and revisions
  const seedV1Binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4, 5, 6]);
  const seedV2Binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const seedBackupPayload = {
    format: "specpilot-project-backup",
    version: 1,
    project: {
      id: "drill_seed_project",
      name: "跨版本升级与恢复演练项目",
      type: "tool-app",
      summary: "验证跨版本升级、状态迁移及附件/历史字节级恢复",
      scope: ["核心处理命令", "错误提示"],
      missing: [],
      materials: [{
        id: "drill_mat_1",
        type: "asset",
        purpose: "asset",
        sourceKind: "asset",
        label: "seed.bin",
        name: "seed.bin",
        mimeType: "application/octet-stream",
        storageKey: "drill_seed_project/seed-v2.bin",
        version: 2,
        size: seedV2Binary.length,
        createdAt: "2026-11-12T00:00:00.000Z"
      }],
      analysis: {
        projectKind: "cli",
        projectType: "CLI Tool",
        summary: "验证跨版本升级、状态迁移及附件/历史字节级恢复",
        coreLoop: ["解析参数", "输出结果"],
        users: ["开发者"],
        scope: ["核心处理命令", "错误提示"],
        missing: [],
        questions: [],
        confidence: 1,
        source: { providerId: "embedded", providerName: "SpecPilot", createdAt: "2026-11-12T00:00:00.000Z" }
      },
      createdAt: "2026-11-12T00:00:00.000Z"
    },
    deliverables: [
      { id: "prd", title: "产品需求文档", lines: ["【目标与边界】演练需求 v2"], version: 2, status: "approved" },
      { id: "technical", title: "技术方案", lines: ["【架构与边界】演练架构 v1"], version: 1, status: "draft" }
    ],
    agentCheckpoints: [],
    revisions: [
      { id: "rev_1", projectId: "drill_seed_project", request: "补充边界约束", affectedDeliverables: ["prd"], createdAt: "2026-11-12T00:00:00.000Z" }
    ],
    deliverableHistory: {
      prd: [{ id: "prd", title: "产品需求文档", lines: ["【目标与边界】演练需求 v1"], version: 1, status: "draft" }]
    },
    deliverableComments: {},
    materialHistory: {
      drill_mat_1: [{
        id: "drill_mat_1",
        type: "asset",
        purpose: "asset",
        sourceKind: "asset",
        label: "seed.bin",
        name: "seed.bin",
        mimeType: "application/octet-stream",
        storageKey: "drill_seed_project/seed-v1.bin",
        version: 1,
        size: seedV1Binary.length,
        createdAt: "2026-11-11T00:00:00.000Z"
      }]
    },
    files: {
      "drill_seed_project/seed-v1.bin": {
        name: "seed.bin",
        mimeType: "application/octet-stream",
        contentBase64: seedV1Binary.toString("base64")
      },
      "drill_seed_project/seed-v2.bin": {
        name: "seed.bin",
        mimeType: "application/octet-stream",
        contentBase64: seedV2Binary.toString("base64")
      }
    }
  };
  const seedForm = new FormData();
  seedForm.append("backup", new Blob([JSON.stringify(seedBackupPayload)], { type: "application/json" }), "seed.specpilot-project.json");
  const createRes = await fetch(`${base1}/api/projects/import`, { method: "POST", body: seedForm });
  assert(createRes.status === 201, `旧版导入项目失败：HTTP ${createRes.status}`);
  const createdProject = await createRes.json();
  assert(createdProject.id, "导入项目缺少 ID");

  const backupBeforeRes = await fetch(`${base1}/api/projects/${createdProject.id}/backup`);
  assert(backupBeforeRes.ok, "升级前项目备份导出失败");
  const backupBeforeText = await backupBeforeRes.text();
  const backupBefore = JSON.parse(backupBeforeText);
  const projectDigestBefore = projectBackupDigest(backupBefore);

  const wsBackupBeforeRes = await fetch(`${base1}/api/workspace/backup`);
  assert(wsBackupBeforeRes.ok, "升级前工作区备份导出失败");
  const wsBackupBeforeText = await wsBackupBeforeRes.text();
  const wsBackupBefore = JSON.parse(wsBackupBeforeText);
  const wsDigestBefore = workspaceBackupDigest(wsBackupBefore);

  await stopChild(run1.child);
  activeChild = undefined;

  if (!hasRealPreviousArchive) {
    // When no real historical tarball is provided, rewrite schemaVersion=1 on the simulated
    // baseline state to exercise the schema migration code path during upgrade.
    const statePath = join(dataDir, "state", "app-state.json");
    const rawState = JSON.parse(readFileSync(statePath, "utf8"));
    rawState.schemaVersion = 1;
    writeFileSync(statePath, `${JSON.stringify(rawState, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    if (existsSync(`${statePath}.bak`)) {
      writeFileSync(`${statePath}.bak`, `${JSON.stringify(rawState, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }

  // Phase 2: Cross-version upgrade to current release tarball
  execFileSync("tar", ["-xzf", archivePath, "-C", v2Parent], { stdio: "pipe" });
  const v2Root = findUnpackedAppRoot(v2Parent);
  const verifiedFileCount = verifyExtractedManifest(v2Root);
  const upgradeStdout = execFileSync("sh", [join(v2Root, "upgrade.sh")], {
    cwd: v2Root,
    env: { ...process.env, SPECPILOT_DATA_DIR: dataDir },
    encoding: "utf8",
    stdio: "pipe"
  });
  assert(upgradeStdout.includes("保留现有状态"), `升级脚本未识别已有状态：${upgradeStdout}`);

  const port2 = await reservePort();
  const run2 = startRunScript(v2Root, dataDir, port2, version);
  activeChild = run2.child;
  const base2 = `http://127.0.0.1:${port2}`;
  await fetchUntilReady(`${base2}/api/health`);

  const v2VersionInfo = await (await fetch(`${base2}/api/version`)).json();
  assert(v2VersionInfo.version === version, `升级后版本异常：${JSON.stringify(v2VersionInfo)}`);

  const storageAfter = await (await fetch(`${base2}/api/storage/health`)).json();
  assert(
    storageAfter.schemaVersion === 3 && (hasRealPreviousArchive || storageAfter.migratedFromVersion === 1),
    `升级后状态迁移异常：${JSON.stringify(storageAfter)}`
  );

  // Check new release endpoints strictly AFTER upgrading so real historical packages don't 404 pre-upgrade.
  const impactRes = await fetch(`${base2}/api/projects/${createdProject.id}/verification-impact`);
  assert(impactRes.ok, `升级后增量验收影响接口失败：HTTP ${impactRes.status}`);

  const backupAfterRes = await fetch(`${base2}/api/projects/${createdProject.id}/backup`);
  const backupAfterText = await backupAfterRes.text();
  assert(backupAfterRes.ok, `升级后导出项目备份失败：HTTP ${backupAfterRes.status} ${backupAfterText}`);
  const backupAfterUpgrade = JSON.parse(backupAfterText);
  const projectDigestAfterUpgrade = projectBackupDigest(backupAfterUpgrade);
  assert(
    JSON.stringify(projectDigestAfterUpgrade) === JSON.stringify(projectDigestBefore),
    `升级前后项目内容摘要不一致：\nbefore=${JSON.stringify(projectDigestBefore)}\nafter=${JSON.stringify(projectDigestAfterUpgrade)}`
  );

  const wsBackupAfterUpgrade = await (await fetch(`${base2}/api/workspace/backup`)).json();
  const wsDigestAfterUpgrade = workspaceBackupDigest(wsBackupAfterUpgrade);
  assert(
    JSON.stringify(wsDigestAfterUpgrade) === JSON.stringify(wsDigestBefore),
    `升级前后工作区附件摘要不一致：\nbefore=${JSON.stringify(wsDigestBefore)}\nafter=${JSON.stringify(wsDigestAfterUpgrade)}`
  );

  await stopChild(run2.child);
  activeChild = undefined;

  // Phase 3: Clean-state disaster recovery into a brand-new empty dataDir + corrupt backup rejection
  const port3 = await reservePort();
  const run3 = startRunScript(v2Root, recoveryDataDir, port3, `${version}-recovery`);
  activeChild = run3.child;
  const base3 = `http://127.0.0.1:${port3}`;
  await fetchUntilReady(`${base3}/api/health`);

  const emptyProjects = await (await fetch(`${base3}/api/projects`)).json();
  assert(emptyProjects.projects.length === 0, "恢复目标数据目录初始应为空");

  const wsRestoreForm = new FormData();
  wsRestoreForm.append("backup", new Blob([wsBackupBeforeText], { type: "application/json" }), "ws-restore.specpilot-workspace.json");
  const wsRestoreRes = await fetch(`${base3}/api/workspace/import`, { method: "POST", body: wsRestoreForm });
  assert(wsRestoreRes.status === 201, `干净目录恢复工作区资源失败：HTTP ${wsRestoreRes.status}`);

  const restoreForm = new FormData();
  restoreForm.append("backup", new Blob([backupBeforeText], { type: "application/json" }), "restore.specpilot-project.json");
  const restoreRes = await fetch(`${base3}/api/projects/import`, { method: "POST", body: restoreForm });
  assert(restoreRes.status === 201, `干净目录恢复项目失败：HTTP ${restoreRes.status}`);
  const restored = await restoreRes.json();

  const corruptForm = new FormData();
  corruptForm.append("backup", new Blob(["{invalid-json"], { type: "application/json" }), "corrupt.specpilot-project.json");
  const corruptRes = await fetch(`${base3}/api/projects/import`, { method: "POST", body: corruptForm });
  assert(corruptRes.status === 400, `损坏备份未按预期拒绝：HTTP ${corruptRes.status}`);

  const recoveredProjects = await (await fetch(`${base3}/api/projects`)).json();
  assert(recoveredProjects.projects.length === 1 && recoveredProjects.projects[0].id === restored.id, "干净恢复后项目数量不匹配");

  const recoveredProjectBackup = await (await fetch(`${base3}/api/projects/${restored.id}/backup`)).json();
  const recoveredProjectDigest = projectBackupDigest(recoveredProjectBackup);
  assert(
    JSON.stringify(recoveredProjectDigest) === JSON.stringify(projectDigestBefore),
    `干净恢复后项目内容/附件历史摘要不一致：\nbefore=${JSON.stringify(projectDigestBefore)}\nrecovered=${JSON.stringify(recoveredProjectDigest)}`
  );

  const recoveredWsBackup = await (await fetch(`${base3}/api/workspace/backup`)).json();
  const recoveredWsDigest = workspaceBackupDigest(recoveredWsBackup);
  assert(
    JSON.stringify(recoveredWsDigest) === JSON.stringify(wsDigestBefore),
    `干净恢复后工作区附件摘要不一致：\nbefore=${JSON.stringify(wsDigestBefore)}\nrecovered=${JSON.stringify(recoveredWsDigest)}`
  );

  await stopChild(run3.child);
  activeChild = undefined;

  console.log(JSON.stringify({
    ok: true,
    platform: process.platform,
    arch: process.arch,
    upgradedFromVersion: expectedOldVersion,
    version,
    previousVersionSource: hasRealPreviousArchive ? "real-archive" : "simulated-version-and-schema-1",
    schemaMigrationMode: hasRealPreviousArchive ? "real-legacy-storage" : "simulated-schema-version-1",
    archive: archivePath,
    verifiedFiles: verifiedFileCount,
    migratedFromSchemaVersion: storageAfter.migratedFromVersion,
    migratedToSchemaVersion: storageAfter.schemaVersion,
    projectContentDigestMatch: true,
    projectAttachmentVersionsVerified: recoveredProjectDigest.binaryDigests.length,
    workspaceAttachmentVersionsVerified: recoveredWsDigest.length,
    cleanInstall: true,
    upgradePreservedState: true,
    cleanDisasterRecoveryPassed: true,
    corruptBackupRejected: true
  }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  } finally {
    await stopChild(activeChild);
    rmSync(drillRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await runReleaseInstallDrill();
}
