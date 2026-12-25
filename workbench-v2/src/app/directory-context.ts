import { fileToText } from "./materialHelpers";

export type DirectoryContextSnapshot = { name: string; content: string; paths: string[]; skipped: number; truncated: string[] };
const EXCLUDED = /^(?:node_modules|vendor|\.git|\.data|\.specpilot|\.venv|venv|dist|build|target|coverage|\.next|\.ssh|\.aws|\.config|\.cache|\.codex|\.claude|\.gemini|\.antigravity)$/i;
const TEXT_FILE = /(?:\.(?:md|txt|json|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|sql|html|css|vue|svelte)|(?:^|\/)Dockerfile)$/i;
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|(?:credentials|auth|tokens?|secrets?)(?:\..*)?|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|uv\.lock|poetry\.lock)$/i;
const SECRET_CONTENT = /-----BEGIN (?:[A-Z ]*PRIVATE KEY)|\b(?:sk-[a-zA-Z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b|(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[=:]\s*["'](?!YOUR_|EXAMPLE|\$|<)[a-zA-Z0-9_+/=-]{16,}["']/i;

/** A user-selected, bounded text snapshot; no server-side path traversal or directory execution. */
export async function prepareDirectoryContext(files: File[]): Promise<DirectoryContextSnapshot> {
  const pathOf = (file: File) => (file.webkitRelativePath || file.name).replaceAll("\\", "/");
  const candidates = files.filter(file => {
    const path = pathOf(file);
    return path.length <= 300 && !path.startsWith("/") && !/[\x00-\x1f]/u.test(path) && !path.split("/").some(part => part === ".." || EXCLUDED.test(part)) && !SECRET_FILE.test(path) && TEXT_FILE.test(path) && file.size <= 128 * 1024;
  }).sort((a, b) => {
    const rank = (file: File) => /(?:^|\/)(?:README|AGENTS)\.md$/i.test(pathOf(file)) ? 0 : /(?:package\.json|pyproject\.toml|Cargo\.toml)$/i.test(pathOf(file)) ? 1 : 2;
    return rank(a) - rank(b) || pathOf(a).split("/").length - pathOf(b).split("/").length || pathOf(a).localeCompare(pathOf(b));
  });
  const paths: string[] = [], truncated: string[] = [], entries: string[] = [];
  let remaining = 40_000;
  for (const file of candidates) {
    if (paths.length >= 24 || remaining < 512) break;
    const text = await fileToText(file);
    if (!text.trim() || text.includes("\0") || SECRET_CONTENT.test(text)) continue;
    const content = text.slice(0, Math.min(10_000, remaining));
    const path = pathOf(file);
    if (content.length < text.length) truncated.push(path);
    paths.push(path); remaining -= content.length;
    entries.push(`\n--- FILE ${JSON.stringify(path)}${content.length < text.length ? " (节选)" : ""} ---\n${content}\n--- END FILE ---`);
  }
  const skipped = files.length - paths.length;
  const directory = pathOf(files[0] || new File([], "directory")).split("/")[0].slice(0, 80);
  return { name: `${directory}-context.txt`, paths, skipped, truncated, content: `目录资料快照（不是实时目录挂载）\n已读取 ${paths.length} 个文件；跳过 ${skipped} 个文件（依赖、构建、敏感/二进制或容量限制）。\n节选：${truncated.join("、") || "无"}。未列出的文件未读取。\n来源：\n${paths.join("\n")}\n${entries.join("\n")}` };
}
