import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CodeSecurityReview } from "../domain/project/types";
import { isWorkspacePathAllowed } from "../services/provider-agent-state";
import { reviewWorkspaceSecurity } from "./code-security-review";

/** One local edit for an explicitly plain-text display. All other decisions
 * go back to the task owner with the original finding. */
export function tryRepairSecurityCandidate(
  projectId: string, checkpointId: string, workspace: string, review: CodeSecurityReview,
  allowedPaths?: string[], signal?: AbortSignal, plainTextEvidence: readonly string[] = []
): boolean {
  const intent = plainTextEvidence.join("\n");
  if (signal?.aborted || review.status !== "failed" || review.findings.length !== 1 ||
      !/(?:纯文本|plain[- ]text)/i.test(intent) ||
      /(?:富文本|rich[- ]text|markdown|保留标签|render html|(?:不要|禁止|避免|不应|不得|无需|不用)[^。；\n]{0,24}纯文本|(?:not|avoid|never)\b[^.\n]{0,32}plain[- ]text)/i.test(intent)) return false;
  const finding = review.findings[0];
  if (finding.rule !== "dom-html-input" || !finding.line || !/\.[cm]?[jt]sx?$/i.test(finding.path) ||
      !isWorkspacePathAllowed(workspace, finding.path, allowedPaths)) return false;

  let stagedFile: string | undefined;
  let fd: number | undefined;
  try {
    const root = realpathSync(workspace);
    const target = resolve(root, finding.path);
    if (!target.startsWith(root + "/") || realpathSync(target) !== target) return false;
    fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const original = fstatSync(fd);
    if (!original.isFile() || original.nlink !== 1 || original.size > 1024 * 1024) return false;
    const text = readFileSync(fd, "utf8");
    const lines = text.split("\n");
    const index = finding.line - 1;
    if (!/^\s*[\w$]+\.innerHTML\s*=\s*(?:input\.value|(?:event|e)\.target\.value)\s*;?\s*$/.test(lines[index] ?? "")) return false;
    const current = reviewWorkspaceSecurity(projectId, checkpointId, workspace);
    if (current.status !== "failed" || current.fingerprint !== review.fingerprint ||
        current.findings.length !== 1 || current.findings[0].path !== finding.path ||
        current.findings[0].line !== finding.line || current.findings[0].rule !== finding.rule) return false;
    lines[index] = lines[index].replace(".innerHTML", ".textContent");
    const temp = join(dirname(target), ".specpilot-edit-" + randomUUID());
    const stagingFd = openSync(temp, "wx", 0o600);
    stagedFile = temp;
    try { writeFileSync(stagingFd, lines.join("\n"), "utf8"); }
    finally { closeSync(stagingFd); }
    chmodSync(temp, original.mode & 0o777);
    const final = lstatSync(target);
    if (signal?.aborted || realpathSync(target) !== target || !final.isFile() ||
        final.dev !== original.dev || final.ino !== original.ino || final.ctimeMs !== original.ctimeMs) return false;
    renameSync(temp, target);
    stagedFile = undefined;
    return true;
  } catch {
    // A concurrently changed or unreadable candidate remains blocked by the review.
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (stagedFile) { try { unlinkSync(stagedFile); } catch { /* already removed */ } }
  }
}
