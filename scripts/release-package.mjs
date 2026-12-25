import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = packageJson.version;
const outputDirectory = resolve(process.env.SPECPILOT_RELEASE_DIR || join(root, "release"));
const archiveName = `specpilot-v${version}-${process.platform}-${process.arch}.tar.gz`;
const stagingParent = mkdtempSync(join(tmpdir(), "specpilot-release-package-"));
const staging = join(stagingParent, `specpilot-v${version}`);
const runtimeFiles = ["dist", "public", "src", "skills", "workflows", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "README.md"];
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const writeExecutable = (path, content) => writeFileSync(path, content, { mode: 0o755 });
function collectFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => { const path = join(directory, entry.name); const relative = prefix ? `${prefix}/${entry.name}` : entry.name; return entry.isDirectory() ? collectFiles(path, relative) : [relative]; }).sort();
}

try {
  if (!existsSync(join(root, "dist", "index.html"))) throw new Error("缺少 dist/index.html，请先执行 pnpm run build");
  for (const file of runtimeFiles) if (!existsSync(join(root, file))) throw new Error(`发布包缺少运行文件：${file}`);
  mkdirSync(staging, { recursive: true });
  for (const file of runtimeFiles) cpSync(join(root, file), join(staging, file), { recursive: true });
  writeExecutable(join(staging, "run.sh"), ["#!/bin/sh", "set -eu", "APP_ROOT=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)", "DATA_ROOT=\"${SPECPILOT_DATA_DIR:-$HOME/.local/share/specpilot/data}\"", "mkdir -p \"$DATA_ROOT/state\" \"$DATA_ROOT/materials\" \"$DATA_ROOT/workspaces\" \"$DATA_ROOT/checkpoints\" \"$DATA_ROOT/skills\" \"$DATA_ROOT/evolution\"", "cd \"$APP_ROOT\"", "SPECPILOT_DATA_DIR=\"$DATA_ROOT\" SPECPILOT_STATE_FILE=\"$DATA_ROOT/state/app-state.json\" SPECPILOT_MATERIAL_DIR=\"$DATA_ROOT/materials\" SPECPILOT_PROJECT_WORKSPACE_DIR=\"$DATA_ROOT/workspaces\" SPECPILOT_CHECKPOINT_DIR=\"$DATA_ROOT/checkpoints\" SPECPILOT_USER_SKILL_DIR=\"$DATA_ROOT/skills\" NODE_ENV=production exec pnpm exec tsx \"$APP_ROOT/src/server/index.ts\" \"$@\"", ""].join("\n"));
  writeExecutable(join(staging, "install.sh"), ["#!/bin/sh", "set -eu", "APP_ROOT=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)", "DATA_ROOT=\"${SPECPILOT_DATA_DIR:-$HOME/.local/share/specpilot/data}\"", "mkdir -p \"$DATA_ROOT\"", "command -v node >/dev/null 2>&1 || { echo \"需要 Node.js 20 或更高版本\" >&2; exit 1; }", "node -e 'const major=Number(process.versions.node.split(\".\")[0]); if (major < 20) process.exit(1)' || { echo \"需要 Node.js 20 或更高版本\" >&2; exit 1; }", "command -v pnpm >/dev/null 2>&1 || { echo \"需要 pnpm\" >&2; exit 1; }", "pnpm install --prod --frozen-lockfile --ignore-scripts --dir \"$APP_ROOT\"", "printf '%s\n' \"安装完成。数据目录：$DATA_ROOT\"", "printf '%s\n' \"启动命令：$APP_ROOT/run.sh\"", ""].join("\n"));
  writeExecutable(join(staging, "upgrade.sh"), ["#!/bin/sh", "set -eu", "NEW_ROOT=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)", "DATA_ROOT=\"${SPECPILOT_DATA_DIR:-$HOME/.local/share/specpilot/data}\"", "mkdir -p \"$DATA_ROOT\"", "pnpm install --prod --frozen-lockfile --ignore-scripts --dir \"$NEW_ROOT\"", "if [ -f \"$DATA_ROOT/state/app-state.json\" ]; then echo \"保留现有状态，启动时将执行版本迁移检查。\"; else echo \"未发现旧状态，首次启动会初始化。\"; fi", "printf '%s\n' \"升级包已就绪：$NEW_ROOT/run.sh\"", ""].join("\n"));
  const files = collectFiles(staging);
  const manifest = { format: "specpilot-release", version, createdAt: new Date().toISOString(), node: packageJson.engines?.node || ">=20", entrypoint: "run.sh", dataDirectory: "$HOME/.local/share/specpilot/data", files: files.map((path) => ({ path, sha256: sha256(join(staging, path)), bytes: statSync(join(staging, path)).size })) };
  writeFileSync(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const manifestHash = sha256(join(staging, "manifest.json"));
  writeFileSync(join(staging, "manifest.sha256"), `${manifestHash}  manifest.json\n`, "utf8");
  execFileSync("mkdir", ["-p", outputDirectory]);
  const archivePath = join(outputDirectory, archiveName);
  execFileSync("tar", ["-czf", archivePath, "-C", stagingParent, basename(staging)]);
  const archiveHash = sha256(archivePath);
  writeFileSync(`${archivePath}.sha256`, `${archiveHash}  ${basename(archivePath)}\n`, "utf8");
  console.log(JSON.stringify({ ok: true, version, archive: archivePath, bytes: statSync(archivePath).size, files: manifest.files.length, manifestSha256: manifestHash, archiveSha256: archiveHash }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  rmSync(stagingParent, { recursive: true, force: true });
}
