import { describe, expect, it } from "vitest";
import type { Project, ProjectRevision } from "../domain/project/types";
import { applyMemoryChanges, type ProjectMemory } from "../domain/project/project-memory";
import { decisionBoundaries, historyTextFilter, replyAppliesToContext, workspaceContextHandoff } from "./workspace-context-handoff";

const revision = (id: string, props: Partial<ProjectRevision> = {}): ProjectRevision => ({
  id, projectId: "p", request: id, createdAt: "2026-12-01", affectedDeliverables: [], ...props
});
describe("workspace context handoff", () => {
  it("counts omitted eligible turns and skips incomplete or rolled-back records", () => {
    const history = Array.from({ length: 30 }, (_, i) => revision(String(i), { reply: "a".repeat(1600) }));
    const evidence = { security: "passed" as const, previews: [], files: [], documents: [] };
    const result = workspaceContextHandoff([revision("undone", { workspaceTurn: { ...evidence, reverted: true } }),
      revision("partial", { workspaceTurn: { ...evidence, incomplete: true } }), ...history], undefined, s => s);
    expect(result.turns.length + result.omitted).toBe(30);
    expect(result.omitted).toBeGreaterThan(0);
    expect(result.turns.at(-1)?.request).toBe("0");
  });
  it("keeps current scope, strips obsolete quotes before clipping and respects the deletion boundary", () => {
    const project = { memory: { decisions: [{ id: "d", status: "superseded", source: { quote: "旧决定" }, text: "决定A" },
      { id: "p", status: "active", source: { quote: "旧版限定" }, text: "旧版限定" }] } } as Project;
    const filter = historyTextFilter(project, [], []);
    const history = [revision("later", { createdAt: "2026-12-02", request: "继续查事务，旧决定", reply: "决定A，旧版限定" }), revision("deleted")];
    const result = workspaceContextHandoff(history, undefined, filter, "2026-12-01");
    expect(result.turns).toHaveLength(1);
    expect(JSON.stringify(result)).toContain("继续查事务");
    expect(JSON.stringify(result)).not.toMatch(/旧决定|决定A|旧版限定|deleted/);
  });
});

it("keeps both ends of escaped evidence even when a single serialized turn exceeds budget", () => {
  const text = "起点" + "\u0001".repeat(12000) + "下一步查事务";
  const result = workspaceContextHandoff([revision("large", { request: text, reply: text })], undefined, s => s);
  expect(result.turns).toHaveLength(1);
  expect(result.turns[0].reply).toMatch(/^起点.*〔中段已截断〕.*下一步查事务$/s);
  expect(JSON.stringify(result.turns).length).toBeLessThanOrEqual(10000);
});

it("filters configured secrets before clipping without replacing a path or part of a newer decision", () => {
  const project = { memory: { decisions: [{ id: "old", status: "superseded", text: "启用A", source: { quote: "启用A" } },
    { id: "new", status: "active", text: "启用AB", source: { quote: "启用AB" } }] } } as Project;
  const filter = historyTextFilter(project, ["new"], [], ["custom-credential-sentinel"]);
  expect(filter("启用A，启用AB，docs/启用A.md")).toBe("〔以当前项目决定为准〕，启用AB，docs/启用A.md");
  expect(filter("开头" + "x".repeat(12000) + "custom-credential-sentinel")).toBe("〔已隐藏含凭据的历史内容〕");
});

it("links superseded decisions to their originating turns without replaying their wording or inventing legacy timestamps", () => {
  const scope = { kind: "project" } as const;
  const memory: ProjectMemory = { version: 1, pending: [], decisions: [
    { id: "old", scope, text: "旧规则", source: { id: "run-1", quote: "旧规则" }, status: "active", createdAt: "2026-11-01" },
    { id: "legacy", scope, text: "历史规则", source: { id: "seed", quote: "历史规则" }, status: "revoked", createdAt: "2026-10-01" }
  ] };
  const { decisions } = applyMemoryChanges(memory, { id: "run-2", text: "使用新规则" }, { operations: [
    { op: "supersede", targetId: "old", scope, text: "新规则", quote: "使用新规则" }
  ] }, () => "new");
  const boundaries = decisionBoundaries({ memory: { ...memory, decisions } } as Project, []);
  expect(boundaries).toEqual([
    { id: "old", scope, sourceId: "run-1", status: "superseded", invalidatedAt: expect.stringMatching(/^\d{4}-/), replacedBy: "new" },
    { id: "legacy", scope, sourceId: "seed", status: "revoked", invalidatedAt: null }
  ]);
  const turn = revision("rev-1", { conversationRun: { id: "run-1", startedAt: 1, tools: [] } });
  expect(workspaceContextHandoff([turn], undefined, s => s).turns[0].sourceId).toBe(boundaries[0].sourceId);
});

it("drops an assistant paraphrase when its recorded decision is no longer in scope", () => {
  const turn = revision("r", { request: "看下进度", reply: "账户入口还是放左边", conversationRun: {
    id: "r", startedAt: 1, tools: [], memory: { version: 1, decisions: [{ id: "D1", sourceId: "message" }] }
  } });
  const handoff = (ids: string[]) => workspaceContextHandoff([turn], undefined, s => s, undefined, replyAppliesToContext({} as Project, new Set(ids))).turns[0];
  expect(handoff([]).reply).not.toContain("入口");
  expect(handoff([]).request).toBe("看下进度");
  expect(handoff(["D1"]).reply).toBe(turn.reply);
});

it("omits legacy paraphrases during the invalidated decision period, preserving later investigation", () => {
  const project = { memory: { decisions: [{ id: "D1", source: { id: "origin" },
    createdAt: "2026-10-03", invalidatedAt: "2026-10-10", status: "revoked" }] } } as Project;
  const allow = replyAppliesToContext(project, new Set());
  expect(allow(revision("before", { createdAt: "2026-10-01" }))).toBe(true);
  expect(allow(revision("origin", { createdAt: "2026-10-02" }))).toBe(false);
  expect(allow(revision("during", { createdAt: "2026-10-05" }))).toBe(false);
  expect(allow(revision("later", { createdAt: "2026-11-01" }))).toBe(true);
});
