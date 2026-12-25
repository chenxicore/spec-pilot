import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { proposalMarkdown } from "../domain/project/proposal-markdown";
import type { AgentTask } from "../domain/project/types";
import { ProviderRuntimeError } from "./provider-runtime-error";
import type { ModelTool } from "./provider-model-client";

type TaskContextFile = { content: () => string; encoding?: "base64" };
const MAX_READ_CHARS = 12_000;

function validArtifactPath(path: string) {
  return !/[\\:\x00-\x1f\x7f]/u.test(path) && path.split("/").every(part => part !== "." && part !== ".." && part.length > 0);
}

/** Only frozen task values, never current project deliverables or live source files. */
export function implementationTaskContext(task: AgentTask, workspaceFiles: import("../domain/project/types").PrototypeArtifact["files"] = []) {
  const files = new Map<string, TaskContextFile>();
  const documents = (task.implementationContext ?? []).map(({ id, title, lines, version }) => {
    const path = `documents/${id}-v${version ?? 1}.${id === "task" ? "txt" : "md"}`;
    files.set(path, { content: () => proposalMarkdown(lines) });
    return { id, title, version: version ?? 1, path };
  });
  const workspace = task.workspaceSource ? { runId: task.workspaceSource.runId, entry: task.workspaceSource.entry,
    files: workspaceFiles.map(file => {
      if (!validArtifactPath(file.path)) throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结成果包含无效路径");
      const path = "workspace/" + file.path;
      const text = /^(text\/)|javascript/.test(file.mimeType);
      files.set(path, text ? { content: () => Buffer.from(file.content, file.encoding || "utf8").toString("utf8") }
        : { encoding: file.encoding, content: () => file.content });
      return { path, binary: !text && file.encoding === "base64" };
    }) } : undefined;
  const artifact = task.prototypeArtifact;
  const acceptanceMappings = task.prototypeAcceptanceMappings ?? [];
  const prototype = artifact ? {
    version: task.sourcePrototypeVersion, entryPath: artifact.entryPath, contractVersion: artifact.contractVersion,
    interactions: (artifact.interactions ?? []).filter(interaction => acceptanceMappings.some(mapping => mapping.interactionId === interaction.id)),
    acceptanceMappings,
    contractPath: "prototype/contract.json",
    files: artifact.files.map(file => {
      if (!validArtifactPath(file.path)) throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结原型包含无效的相对文件路径");
      const path = `prototype/files/${file.path}`;
      if (files.has(path)) throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结原型包含重复的文件路径");
      files.set(path, { encoding: file.encoding, content: () => file.content });
      return { path, ...(file.encoding ? { binary: true } : {}) };
    })
  } : undefined;
  if (artifact) files.set("prototype/contract.json", { content: () => JSON.stringify({
    version: task.sourcePrototypeVersion, entryPath: artifact.entryPath, contractVersion: artifact.contractVersion,
    brief: artifact.brief, interactions: artifact.interactions, acceptanceMappings
  }, null, 2) });
  const acceptancePlan = task.acceptancePlan;
  if (acceptancePlan) files.set("acceptance-plan.json", { content: () => JSON.stringify(acceptancePlan, null, 2) });
  return { files, index: { documents, prototype, ...(workspace ? { workspace } : {}), ...(acceptancePlan ? { acceptancePlanPath: "acceptance-plan.json" } : {}) } };
}

export type ImplementationTaskContext = ReturnType<typeof implementationTaskContext>;

/** This tool has no workspace path or project/task selector; it closes over one owned snapshot. */
export function readTaskContextTool(files: ImplementationTaskContext["files"]): ModelTool {
  return {
    definition: { type: "function", function: {
      name: "read_task_context", description: "只读当前任务冻结资料；使用提示词索引中的相对路径。内容较长时使用返回的 nextOffset 继续读取，二进制文件返回分块的 base64。",
      parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "integer", minimum: 0 } }, required: ["path"], additionalProperties: false }
    } },
    execute: async ({ path, offset = 0 }) => {
      const file = typeof path === "string" ? files.get(path) : undefined;
      if (!file) throw new Error("当前任务的冻结资料索引中没有这个文件");
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new Error("offset 必须是非负整数");
      const content = file.content();
      let end = Math.min(offset + MAX_READ_CHARS, content.length);
      if (end < content.length && /[\uDC00-\uDFFF]/u.test(content[end])) end--;
      return JSON.stringify({ path, offset, ...(file.encoding ? { encoding: file.encoding } : {}), content: content.slice(offset, end), nextOffset: end < content.length ? end : null });
    }
  };
}

export function writeCliTaskContext(directory: string, workspace: string, files: ImplementationTaskContext["files"]) {
  const relativeToWorkspace = relative(realpathSync(workspace), join(realpathSync(dirname(directory)), basename(directory)));
  if (!relativeToWorkspace || (!isAbsolute(relativeToWorkspace) && relativeToWorkspace !== ".." && !relativeToWorkspace.startsWith(`..${sep}`))) {
    throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结资料目录须独立于项目工作区");
  }
  mkdirSync(directory, { mode: 0o700 });
  const directories = new Set([directory]);
  for (const [path, file] of files) {
    if (!validArtifactPath(path)) throw new ProviderRuntimeError("TASK_CONTEXT_INVALID", "冻结资料包含无效的相对文件路径");
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    for (let parent = dirname(target); parent !== directory; parent = dirname(parent)) directories.add(parent);
    writeFileSync(target, file.content(), { encoding: file.encoding ?? "utf8", flag: "wx", mode: 0o400 });
  }
  for (const path of directories) chmodSync(path, 0o500);
}
