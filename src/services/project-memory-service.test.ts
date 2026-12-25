// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { shouldExtractProjectMemory, type MemoryChanges } from "../domain/project/project-memory";
import type { AgentTask, Project, ProjectRevision } from "../domain/project/types";
import { ProjectMemoryService } from "./project-memory-service";
import { freezeProjectDecisions, implementationDecisionContext, projectMemoryContext, recentWorkspaceContext } from "./project-memory-context";

const projectScope = { kind: "project" } as const;
const prototypeScope = { kind: "deliverable", id: "prototype" } as const;
const prototypeTarget = { deliverableId: "prototype" } as const;
function workspace(id: string) { return { id, materials: [] } as unknown as Project; }
function fixture(extract = vi.fn()) {
  const projects = [workspace("braid"), workspace("other")];
  const service = new ProjectMemoryService({ get: id => projects.find(item => item.id === id), persist: vi.fn(), isCurrent: () => true, extract });
  return { service, projects, extract };
}
const drain = (service: ProjectMemoryService) => vi.waitFor(() => expect(service.view("braid")?.pending).toBe(0));
const nav = (text = "一直保留顶部导航"): MemoryChanges => ({ operations: [{ op: "add", scope: prototypeScope, text, quote: text }] });

describe("project decisions", () => {
  it("keeps a choice across a fresh context, expires a one-turn request and isolates projects", async () => {
    const { service, projects, extract } = fixture();
    extract.mockResolvedValueOnce(nav()).mockResolvedValueOnce({ operations: [{ op: "noop" }] });
    projects[0].selectedStarter = { id: "A", label: "器材审批" };
    service.accept("braid", { id: "m1", text: "一直保留顶部导航。这次只做原型。" });
    await drain(service);
    service.accept("braid", { id: "m1", text: "一直保留顶部导航。这次只做原型。" });
    service.accept("braid", { id: "m2", text: "开始拆开发任务" });
    await drain(service);
    expect(extract).toHaveBeenCalledTimes(2);
    const context = projectMemoryContext(structuredClone(projects[0]), [], prototypeTarget);
    expect(context.resources.template?.id).toBe("A");
    expect(context.decisions.map(item => item.text)).toEqual(["一直保留顶部导航"]);
    expect(projectMemoryContext(projects[0]).decisions).toMatchObject([{ scope: prototypeScope, text: "一直保留顶部导航" }]);
    expect(projectMemoryContext(projects[1]).decisions).toEqual([]);
  });

  it("replaces by ID, retains evidence and detects drift in a frozen task", async () => {
    const { service, projects, extract } = fixture();
    extract.mockResolvedValueOnce(nav());
    service.accept("braid", { id: "m1", text: "一直保留顶部导航" });
    await drain(service);
    const old = service.view("braid")!.decisions[0];
    const task = { sourcePrototypeVersion: 1, decisionSnapshot: freezeProjectDecisions(projects[0], [{ deliverableId: "prototype", version: 1 }]) } as AgentTask;
    const next = "导航改成侧栏";
    extract.mockResolvedValueOnce({ operations: [{ op: "supersede", scope: prototypeScope, targetId: old.id, text: next, quote: next }] });
    service.accept("braid", { id: "m2", text: next });
    await drain(service);
    expect(projects[0].nativeWorkspaceThreadResetAt).toBeTruthy();
    expect(projectMemoryContext(projects[0], [], prototypeTarget).decisions[0]?.text).toBe(next);
    expect(service.view("braid")!.decisions[0]).toMatchObject({ status: "superseded", source: { id: "m1" } });
    expect(implementationDecisionContext(projects[0], task)).toMatchObject({ changed: true, removed: true, decisions: [] });
    service.remove("braid", old.id, "delete", 2);
    expect(implementationDecisionContext(projects[0], task).decisions).toEqual([]);
  });

  it("ignores foreign operations and unsupported quotes", async () => {
    const { service, extract } = fixture();
    extract.mockResolvedValue({ operations: [
      { op: "revoke", targetId: "foreign", quote: "取消这条要求" },
      { op: "add", scope: projectScope, text: "仅用英文", quote: "添加未确认的英文要求" }
    ] });
    service.accept("braid", { id: "m", text: "取消这条要求" });
    await drain(service);
    expect(service.view("braid")?.decisions).toEqual([]);
  });

  it("discards stale extraction after a UI revocation while processing queued inputs against fresh state", async () => {
    const { service, extract } = fixture();
    extract.mockResolvedValueOnce(nav());
    service.accept("braid", { id: "m1", text: "一直保留顶部导航" });
    await drain(service);
    const entry = service.view("braid")!.decisions[0];
    let release!: (changes: MemoryChanges) => void;
    extract.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    service.accept("braid", { id: "m2", text: "保留顶部导航和搜索" });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const newRule = "以后文档保持中文";
    extract.mockImplementationOnce(async project => {
      expect(project.memory.decisions[0].status).toBe("revoked");
      return { operations: [{ op: "add", scope: projectScope, text: newRule, quote: newRule }] };
    });
    service.accept("braid", { id: "m3", text: newRule });
    expect(() => service.remove("braid", entry.id, "revoke", 0)).toThrow("项目记忆已更新");
    service.remove("braid", entry.id, "revoke", 1);
    release(nav("保留顶部导航和搜索"));
    await drain(service);
    expect(service.view("braid")).toMatchObject({ version: 3, decisions: [{ status: "revoked" }, { status: "active", text: newRule }], failed: 1 });
  });

  it("recovers a durable inbox on process restart and skips rolled-back workspace evidence", async () => {
    const { service, projects, extract } = fixture();
    projects[0].memory = { version: 0, decisions: [], pending: [{ id: "pending", text: "一直保留顶部导航", attempts: 1 }] };
    extract.mockResolvedValueOnce(nav());
    service.resume(projects);
    await drain(service);
    const history = [{ workspaceTurn: { reverted: true, previews: [] } }, { createdAt: "yesterday", workspaceTurn: { previews: [{ path: "index.html", status: "failed" }], files: [{ path: "index.html" }] } }] as ProjectRevision[];
    expect(projectMemoryContext(projects[0], history, prototypeTarget)).toMatchObject({ workspace: { date: "yesterday", failedPreviews: ["index.html"] }, decisions: [{ text: "一直保留顶部导航" }] });
    expect(recentWorkspaceContext([{ workspaceTurn: {}, createdAt: "today" } as ProjectRevision])).toEqual([{ date: "today" }]);
  });

  it("narrows a decision to the requested page and version, then broadens it by stable ID", async () => {
    const { service, projects, extract } = fixture();
    const text = "保留顶部导航";
    const submit = (input: string, changes: MemoryChanges) => {
      extract.mockResolvedValueOnce(changes);
      service.accept("braid", { id: input, text: input });
      return drain(service);
    };
    await submit(text, { operations: [{ op: "add", scope: projectScope, text, quote: text }] });
    const versioned = { ...prototypeScope, version: 1, page: "首页" };
    const original = service.view("braid")!.decisions[0];
    const correction = "这条只对原型 v1 首页有效";
    await submit(correction, { operations: [{ op: "supersede", targetId: original.id, scope: versioned, text, quote: correction }] });
    const narrowed = service.view("braid")!.decisions[1];
    expect(service.view("braid")!.decisions[0]).toMatchObject({ status: "superseded", replacedBy: narrowed.id });
    expect(projectMemoryContext(projects[0]).decisions).toEqual([]);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, version: 1 }).decisions).toMatchObject([{ id: narrowed.id, scope: versioned }]);
    expect(projectMemoryContext(projects[0], [], prototypeTarget).decisions).toEqual([]);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, version: 1, page: "详情" }).decisions).toEqual([]);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, version: 2, page: "首页" }).decisions).toEqual([]);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, version: 1, page: "首页" }).decisions).toMatchObject([{ id: narrowed.id }]);
    const broaden = "改为整个项目都保留顶部导航";
    await submit(broaden, { operations: [{ op: "supersede", targetId: narrowed.id, scope: projectScope, text, quote: broaden }] });
    expect(projectMemoryContext(projects[0]).decisions).toMatchObject([{ text, scope: projectScope }]);
  });

  it("keeps unversioned page decisions in overview and whole-deliverable context with their scope intact", async () => {
    const { service, projects, extract } = fixture();
    const text = "首页保留顶部导航";
    const scope = { ...prototypeScope, page: "首页" };
    extract.mockResolvedValueOnce({ operations: [{ op: "add", scope, text, quote: text }] });
    service.accept("braid", { id: "home-page", text });
    await drain(service);
    const applicable = [{ scope, text }];
    expect(projectMemoryContext(projects[0]).decisions).toMatchObject(applicable);
    expect(projectMemoryContext(projects[0], [], prototypeTarget).decisions).toMatchObject(applicable);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, page: "首页" }).decisions).toMatchObject(applicable);
    expect(projectMemoryContext(projects[0], [], { ...prototypeTarget, page: "详情" }).decisions).toEqual([]);
    expect(projectMemoryContext(projects[0], [], { deliverableId: "prd" }).decisions).toEqual([]);
  });

  it("backs off before retrying and only dismisses failures the user has seen", async () => {
    const { service, projects, extract } = fixture();
    projects[0].memory = { pending: [], decisions: [], version: 0, failed: 1 };
    extract.mockRejectedValue(new Error("model temporarily down"));
    const start = Date.now();
    service.accept("braid", { id: "retry", text: "从今以后保留顶部导航" });
    await vi.waitFor(() => expect(projects[0].memory?.pending[0]?.retryAt).toBeGreaterThan(start + 1000));
    expect(extract).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(service.view("braid")?.failed).toBe(2), { timeout: 3000 });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(service.dismissFailures("braid", 1)).toMatchObject({ failed: 1, failureCursor: 2 });
    expect(service.dismissFailures("braid", 1)).toMatchObject({ failed: 1, failureCursor: 2 });
    expect(service.dismissFailures("braid", 2)).toMatchObject({ failed: 0, failureCursor: 2 });
  });

  it("honors a saved retry deadline and caps the processed ID window", async () => {
    const { service, projects, extract } = fixture();
    projects[0].memory = {
      version: 0,
      decisions: [],
      processed: Array.from({ length: 450 }, (_, i) => "older-" + i),
      pending: [{ id: "waiting", text: "继续保留这个决定", attempts: 1, retryAt: Date.now() + 180 }]
    };
    extract.mockResolvedValue({ operations: [] });
    service.resume(projects);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(extract).not.toHaveBeenCalled();
    await drain(service);
    expect(projects[0].memory.processed).toHaveLength(400);
    expect(projects[0].memory.processed?.at(-1)).toBe("waiting");
  });

  it("waits for preceding messages without waiting for the current extraction", async () => {
    const { service, extract } = fixture();
    let release!: (value: MemoryChanges) => void;
    extract.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    extract.mockImplementationOnce(() => new Promise(() => {}));
    service.accept("braid", { id: "previous", text: "一直保留顶部导航" });
    service.accept("braid", { id: "current", text: "继续改文档" });
    const wait = service.waitForEarlier("braid", "current");
    expect(wait).toBeInstanceOf(Promise);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release(nav());
    await wait;
    expect(service.view("braid")).toMatchObject({ pending: 1, version: 1 });
    expect(service.waitForEarlier("braid", "current")).toBeUndefined();
    const started = Date.now();
    await service.waitForEarlier("braid", "next");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1100);
    expect(Date.now() - started).toBeLessThan(1900);
  });
});

it.each([
  ["继续", false], ["把按钮改蓝一点", false], ["这个项目怎么规划？", false],
  ["以后把按钮颜色统一成蓝色", true], ["这次出原型。以后文档统一用中文。", true],
  ["第二条只对首页有效", true], ["可以，就按这个来", true]
])("uses the conservative local memory prefilter for %s", (message, expected) => {
  expect(shouldExtractProjectMemory(message)).toBe(expected);
});

it("requires user-authored decision text and keeps this-turn requests out of durable memory", async () => {
  const { service, extract } = fixture();
  const text = "改成蓝色";
  extract.mockResolvedValueOnce({ operations: [{ op: "add", scope: projectScope, text, quote: text }] });
  service.accept("braid", { id: "this-turn", text: "这次先改成蓝色。以后保留导航。" });
  await drain(service);
  extract.mockResolvedValueOnce({ operations: [{ op: "add", scope: projectScope, text: "永远改为英文", quote: "同意" }] });
  service.accept("braid", { id: "assent", text: "同意" });
  await drain(service);
  expect(service.view("braid")?.decisions).toEqual([]);
});

it("omits a user-revoked decision from a previously frozen implementation task", async () => {
  const { service, projects, extract } = fixture();
  extract.mockResolvedValueOnce(nav());
  service.accept("braid", { id: "original", text: "一直保留顶部导航" });
  await drain(service);
  const task = { sourcePrototypeVersion: 1, decisionSnapshot: freezeProjectDecisions(projects[0], [{ deliverableId: "prototype", version: 1 }]) } as AgentTask;
  const id = service.view("braid")!.decisions[0].id;
  service.remove("braid", id, "revoke", 1);
  expect(implementationDecisionContext(projects[0], task)).toEqual({ changed: true, removed: true, decisions: [] });
});
