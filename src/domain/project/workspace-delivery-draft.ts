import { z } from "zod";
import { workspaceAcceptanceScenarios } from "./workspace-acceptance";

export const workspaceTaskDraft = z.object({
  title: z.string().trim().min(1).max(300),
  criteria: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  allowedPaths: z.array(z.string().trim().min(1).max(300).refine(path => !/[\\:\x00-\x1f]/.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== ".."))).min(1).max(30)
}).strict();
export const workspaceDeliveryDraft = z.discriminatedUnion("kind", [
  workspaceTaskDraft.extend({ kind: z.literal("task") }).strict(),
  z.object({ kind: z.literal("acceptance"), scenarios: workspaceAcceptanceScenarios.refine(items => items.length > 0) }).strict()
]);
export type WorkspaceDeliveryDraft = z.infer<typeof workspaceDeliveryDraft>;
