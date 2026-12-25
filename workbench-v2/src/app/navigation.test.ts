import { describe, expect, it } from "vitest";
import { readRoute, routeHash } from "./navigation";

describe("navigation routes", () => {
  it("round trips project identity and artifact view", () => {
    const route = { page: "project", projectId: "project /中文", stage: "delivery", tab: "changes" } as const;
    expect(readRoute(routeHash(route))).toMatchObject(route);
  });

  it("ignores unknown pages and invalid view values", () => {
    expect(readRoute("#/unknown?stage=bad&tab=bad&section=bad")).toEqual({ page: "home", projectId: undefined, stage: undefined, tab: undefined, section: undefined });
  });

  it("records settings section without leaking project-only tabs", () => {
    expect(routeHash({ page: "settings", section: "skills-design", tab: "prototype", stage: "delivery" })).toBe("#/settings?section=skills-design");
  });

  it("round trips the execution tab, task, and file including reserved characters", () => {
    const route = {
      page: "agent", projectId: "project /中文",
      execution: { tab: "tasks", taskId: "task #1", filePath: "src/界面 + 资料?.tsx" }
    } as const;
    expect(readRoute(routeHash(route))).toMatchObject(route);
    expect(readRoute(routeHash(route)).tab).toBeUndefined();
  });

  it.each(["runtime", "files", "logs"])("retires %s bookmarks without losing the project or task", tab => {
    expect(routeHash(readRoute(`#/agent?project=p&tab=${tab}`))).toBe("#/agent?project=p&tab=overview");
    const migrated = readRoute(`#/agent?project=p&tab=${tab}&task=t&file=a.ts`);
    expect(migrated.execution?.tab).toBe("tasks");
    expect(routeHash(migrated)).toBe(`#/agent?project=p&tab=tasks&task=t${tab === "files" ? "&file=a.ts" : ""}`);
  });

  it("accepts legacy execution links and validates execution details within their route", () => {
    expect(readRoute("#/agent?project=p").execution).toBeUndefined();
    expect(readRoute("#/agent?project=p&tab=prototype&file=orphan.ts").execution).toBeUndefined();
    expect(readRoute("#/agent?project=p&tab=tasks&file=orphan.ts").execution).toEqual({ tab: "tasks", taskId: undefined, filePath: undefined });
    expect(readRoute("#/project?project=p&tab=files&task=task1").execution).toBeUndefined();
    expect(routeHash({ page: "agent", execution: { tab: "tasks", taskId: "1", filePath: "file" } })).toBe("#/agent");
  });
});
