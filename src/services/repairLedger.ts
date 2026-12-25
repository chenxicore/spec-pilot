import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export type RepairLedgerStage =
  | "prototype-quality"
  | "prototype-visual"
  | "task-validation"
  | "task-review";

export interface RepairLedgerEntry {
  attempt: number;
  stage: RepairLedgerStage;
  taskId?: string;
  timestamp: string;
  code: string;
  summary: string;
  modifiedFiles: string[];
}

export interface RepairLedger {
  version: 1;
  updatedAt: string;
  entries: RepairLedgerEntry[];
}

export function prototypeRepairLedgerPath(workspace: string) {
  return join(workspace, "repair-ledger.json");
}

export function taskRepairLedgerPath(workspace: string) {
  return join(workspace, ".specpilot", "repair-ledger.json");
}

function writeLedgerAtomically(ledgerPath: string, ledger: RepairLedger) {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const temporaryPath = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, ledgerPath);
}

export function readRepairLedger(ledgerPath: string): RepairLedger {
  try {
    if (!existsSync(ledgerPath)) {
      return { version: 1, updatedAt: new Date(0).toISOString(), entries: [] };
    }
    const parsed = JSON.parse(readFileSync(ledgerPath, "utf8")) as Partial<RepairLedger>;
    if (parsed && Array.isArray(parsed.entries)) {
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        entries: parsed.entries.filter(
          (item): item is RepairLedgerEntry =>
            Boolean(item && typeof item.stage === "string" && typeof item.summary === "string")
        )
      };
    }
  } catch {
    // Corrupted or unreadable ledger resets cleanly without blocking execution.
  }
  return { version: 1, updatedAt: new Date(0).toISOString(), entries: [] };
}

export function appendRepairLedgerEntry(
  ledgerPath: string,
  entry: Omit<RepairLedgerEntry, "attempt" | "timestamp"> & { timestamp?: string },
  maxEntries = 8
): RepairLedger {
  const current = readRepairLedger(ledgerPath);
  const matchingCount = current.entries.filter(
    (item) => item.stage === entry.stage && (entry.taskId ? item.taskId === entry.taskId : true)
  ).length;
  const now = entry.timestamp || new Date().toISOString();
  const nextEntry: RepairLedgerEntry = {
    attempt: matchingCount + 1,
    stage: entry.stage,
    ...(entry.taskId ? { taskId: entry.taskId } : {}),
    timestamp: now,
    code: entry.code.trim().slice(0, 80) || "REPAIR_FAILED",
    summary: entry.summary.trim().slice(0, 1200),
    modifiedFiles: [...new Set(entry.modifiedFiles.map((file) => file.trim()).filter(Boolean))].slice(0, 24)
  };
  const nextLedger: RepairLedger = {
    version: 1,
    updatedAt: now,
    entries: [...current.entries, nextEntry].slice(-Math.max(1, maxEntries))
  };
  writeLedgerAtomically(ledgerPath, nextLedger);
  return nextLedger;
}

function listDirectoryFilesRecursive(root: string, dir = root, output: string[] = []): string[] {
  if (!existsSync(dir)) return output;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      listDirectoryFilesRecursive(root, fullPath, output);
    } else if (entry.isFile()) {
      output.push(relative(root, fullPath).replace(/\\/g, "/"));
    }
  }
  return output.sort();
}

export function diffPrototypeCandidateFiles(workspace: string, baselineDirName = "current-artifact"): string[] {
  const artifactRoot = join(workspace, "artifact");
  const baselineRoot = join(workspace, baselineDirName);
  const artifactFiles = listDirectoryFilesRecursive(artifactRoot);
  if (!existsSync(baselineRoot)) return artifactFiles.slice(0, 24);
  const baselineFiles = listDirectoryFilesRecursive(baselineRoot);
  const allPaths = [...new Set([...artifactFiles, ...baselineFiles])].sort();
  const changed: string[] = [];
  for (const relPath of allPaths) {
    const aPath = join(artifactRoot, relPath);
    const bPath = join(baselineRoot, relPath);
    if (!existsSync(aPath) || !existsSync(bPath)) {
      changed.push(relPath);
      continue;
    }
    try {
      if (!readFileSync(aPath).equals(readFileSync(bPath))) {
        changed.push(relPath);
      }
    } catch {
      changed.push(relPath);
    }
  }
  return changed.slice(0, 24);
}

export function formatRepairLedgerForPrompt(
  ledger: RepairLedger,
  filter?: { stage?: RepairLedgerStage | RepairLedgerStage[]; taskId?: string; maxItems?: number }
): string {
  const stageSet = filter?.stage
    ? new Set(Array.isArray(filter.stage) ? filter.stage : [filter.stage])
    : undefined;
  const filtered = ledger.entries
    .filter((item) => {
      if (stageSet && !stageSet.has(item.stage)) return false;
      if (filter?.taskId && item.taskId !== filter.taskId) return false;
      return true;
    })
    .slice(-(filter?.maxItems || 4));
  if (filtered.length === 0) return "";
  const lines = filtered.map((item) => {
    const filesText = item.modifiedFiles.length > 0 ? item.modifiedFiles.join("、") : "未记录文件变更";
    const compactSummary = item.summary.replace(/\s+/g, " ").slice(0, 360);
    return `- 第 ${item.attempt} 次 (${item.stage} / ${item.code})｜涉及文件：${filesText}｜失败原因：${compactSummary}`;
  });
  return `\n\n历史失败记忆（repair-ledger.json，以下修改路径或方案已被确定性检查证伪，请避免重复相同的无效改法）：\n${lines.join("\n")}`;
}
