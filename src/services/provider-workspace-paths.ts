import { existsSync, realpathSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type ProcessOutputStream } from './provider-process';

export function nowTime() { return new Date().toLocaleTimeString("zh-CN", { hour12: false }); }

export function safePath(workspace: string, candidate: string) {
  const root = resolve(workspace);
  const target = resolve(root, candidate || ".");
  return target === root || target.startsWith(`${root}/`) ? target : undefined;
}

/** Keep lexical and filesystem paths inside the real workspace, including
 * writes through symlinked parents and existing symlink files. */
export function safeWorkspacePath(workspace: string, candidate: string) {
  const lexical = safePath(workspace, candidate);
  if (!lexical) return undefined;
  let rootReal: string;
  try { rootReal = realpathSync(resolve(workspace)); } catch { return undefined; }
  let probe = lexical;
  while (!existsSync(probe)) {
    const parent = resolve(probe, "..");
    if (parent === probe) return undefined;
    probe = parent;
  }
  try {
    const probeReal = realpathSync(probe);
    if (probeReal !== rootReal && !probeReal.startsWith(`${rootReal}/`)) return undefined;
    if (existsSync(lexical)) {
      const targetReal = realpathSync(lexical);
      if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}/`)) return undefined;
    }
    return lexical;
  } catch { return undefined; }
}

export function listFiles(path: string): string[] {
  const output: string[] = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (["node_modules", ".git", ".specpilot", "dist"].includes(entry.name)) continue;
    // A directory entry can be a symlink even when its target is a directory;
    // never expose it as a traversable workspace path.
    if (entry.isSymbolicLink()) continue;
    const child = join(path, entry.name);
    output.push(relative(path, child));
    if (entry.isDirectory()) output.push(...listFiles(child).map((item) => join(entry.name, item)));
  }
  return output;
}

export function formatProcessLog(stream: ProcessOutputStream, line: string) {
  return `[${nowTime()}] ${stream === "stderr" ? "WARN" : "INFO"} ${line}`;
}

export function outputLines(stdout: string, stderr: string) {
  return `${stdout}\n${stderr}`.split("\n").filter(Boolean).slice(-60).map((line) => `[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}] INFO ${line}`);
}
