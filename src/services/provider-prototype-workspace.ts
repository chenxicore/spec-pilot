import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

export function finalizePrototypeWorkspace(workspace: string, targetedRepair: boolean, completed: boolean) {
  if (!targetedRepair && completed && !existsSync(join(workspace, ".failed-visual-repair"))) rmSync(workspace, { recursive: true, force: true });
}
