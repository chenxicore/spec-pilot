import { chmodSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

export function taskContextDirectoryForLocation(runDirectory, location) {
  return location === "temp" ? join(tmpdir(), `specpilot-task-context-${basename(runDirectory)}`) : join(runDirectory, "task-context");
}

export function durableTaskContextLocation(runDirectory, workspace) {
  const path = relative(realpathSync(workspace), realpathSync(runDirectory));
  const inside = path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
  return inside ? "temp" : "run";
}

export function cleanupTaskContextDirectory(directory) {
  function unlock(path) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
    chmodSync(path, 0o700);
    for (const entry of readdirSync(path, { withFileTypes: true })) if (entry.isDirectory()) unlock(join(path, entry.name));
  }
  unlock(directory);
  rmSync(directory, { recursive: true, force: true });
}
