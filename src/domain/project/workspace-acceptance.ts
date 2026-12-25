import { z } from "zod";

const selector = z.string().trim().min(1).max(300);
const value = z.string().max(1000);
const label = z.string().trim().min(1).max(120).optional();
export const workspaceAcceptanceStep = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click"), selector, label }).strict(),
  z.object({ action: z.literal("fill"), selector, value, label }).strict(),
  z.object({ action: z.literal("select"), selector, value, label }).strict(),
  z.object({ action: z.literal("reload") }).strict(),
  z.object({ action: z.literal("text"), selector, value: value.min(1), label }).strict(),
  z.object({ action: z.literal("value"), selector, value, label }).strict(),
  z.object({ action: z.literal("visible"), selector, label }).strict(),
]);
export const workspaceAcceptanceScenarios = z.array(z.object({
  name: z.string().trim().min(1).max(120),
  path: z.string().min(1).max(300).refine(path => !/[\\:%?#\x00-\x1f]/.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..") && /\.html?$/i.test(path)),
  steps: z.array(workspaceAcceptanceStep).min(1).max(24).refine(steps =>
    ["text", "value", "visible"].includes(steps.at(-1)!.action), "最后一步需要结果断言")
}).strict()).max(8);
export type WorkspaceAcceptanceScenario = z.infer<typeof workspaceAcceptanceScenarios>[number];
export type WorkspaceAcceptancePlan = { version: number; scenarios: WorkspaceAcceptanceScenario[] };
export type WorkspaceAcceptanceResult = {
  version: number;
  checkedAt: string;
  status: "passed" | "failed" | "unverified";
  results: Array<{ name: string; path: string; viewport: "desktop" | "mobile"; status: "passed" | "failed"; detail: string }>;
};
