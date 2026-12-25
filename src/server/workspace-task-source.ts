import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { AgentTask, Project, ProjectRevision, PrototypeArtifact } from "../domain/project/types";
import { ConversationRunStore } from "./conversation-run-store";
import { frozenWorkspaceFiles } from "./workspace-turn-files";
import { ProjectServiceError } from "../services/projectServiceHelpers";


export const workspaceSourceDigest = (files: PrototypeArtifact["files"]) => createHash("sha256").update(JSON.stringify(files)).digest("hex");

export function readWorkspaceTaskSource(project: Project, task: AgentTask, processRoot: string, secrets: readonly string[], checkDisk = false) {
  const source = task.workspaceSource;
  if (!source || !/^[a-f0-9-]{36}$/i.test(source.runId)) throw new ProjectServiceError("WORKSPACE_SOURCE_INVALID", "工作区交接来源缺失");
  const store = new ConversationRunStore(join(processRoot, "conversations"));
  const run = store.get(source.runId);
  const root = realpathSync(project.runtimeConfig?.workspacePath || project.workspacePath || "");
  if (run?.projectId !== project.id || run.status !== "completed" || run.native?.root !== source.root || root !== source.root) {
    throw new ProjectServiceError("WORKSPACE_SOURCE_STALE", "任务的项目或工作区来源已变化，请重新交接");
  }
  const files = frozenWorkspaceFiles(store.directory(source.runId), secrets, source.paths);
  if (workspaceSourceDigest(files) !== source.digest) throw new ProjectServiceError("WORKSPACE_SOURCE_STALE", "冻结成果内容已变化，请重新交接");
  if (checkDisk) for (const file of files) {
    const target = join(root, file.path);
    try {
      if (realpathSync(target) !== target || !lstatSync(target).isFile() || !readFileSync(target).equals(Buffer.from(file.content, file.encoding))) throw new Error();
    } catch { throw new ProjectServiceError("WORKSPACE_SOURCE_STALE", "所选成果与当前工作区不同，请核对后从当前版本交接"); }
  }
  return files;
}
export function assertWorkspaceSourceRevision(task: AgentTask, revisions: ProjectRevision[]) {
  if (!task.workspaceSource) return;
  const revision = revisions.find(r => r.id === "conversation_" + task.workspaceSource!.runId);
  if (!revision?.workspaceTurn || revision.workspaceTurn.reverted || revision.workspaceTurn.incomplete || revision.workspaceTurn.security !== "passed") {
    throw new ProjectServiceError("WORKSPACE_SOURCE_STALE", "任务来源已撤回、未完成或检查未通过，请重新交接");
  }
}
