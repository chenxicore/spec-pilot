// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planningMasterPlanSchema } from "./provider-protocol";
import type { Project } from "../domain/project/types";
import { normalizePlanningGaps, preparePlanningContext, planningScopeIssues, planningDiscoveryInstruction, type PlanningDiscovery } from "./provider-planning-discovery";

const roots: string[] = [];
const masterPlan = {
  recommendation: "以转换函数提供核心能力", rationale: ["避免额外服务"], scope: { included: ["转换"], excluded: [] },
  decisions: [{ area: "架构", choice: "纯函数", reason: "易测试", alternatives: ["HTTP服务"] }],
  modules: [{ name: "转换器", responsibility: "转换输入", inputs: ["文本"], outputs: ["结果"], boundary: "不持久化" }],
  contracts: [{ name: "转换", input: "文本", output: "结果", errors: ["空输入"] }],
  flow: [{ step: 1, actor: "调用方", action: "提交", result: "输入", failure: "保留" }, { step: 2, actor: "转换器", action: "转换", result: "输出", failure: "报错" }],
  failureRecovery: ["保留输入"], milestone: { goal: "连续转换两个输入", proof: "测试", checks: ["输出正确"] }, facts: ["需要转换"], assumptions: []
};
const plan = (evidenceIds: string[] = []) => ({ action: "plan", reason: "资料已足够", basis: "new", masterPlan, evidenceIds, gaps: [] });
function fixture(withFiles = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planning-decision-"))); roots.push(root);
  if (withFiles) { writeFileSync(join(root, "README.md"), "source-specific workflow"); writeFileSync(join(root, "details.md"), "contract details"); }
  const project = { id: "fixture", name: "转换器", sourceIdea: withFiles ? `参考 \`${root}\` 先出方案` : "规划转换器", summary: "转换", scope: ["转换"], missing: [], materials: [], analysis: { coreLoop: ["转换"] } } as unknown as Project;
  const controller = new AbortController(); const records: PlanningDiscovery[] = []; const prompts: string[] = [];
  const run = (outputs: unknown[], afterRequest?: (index: number) => void) => preparePlanningContext({ project, signal: controller.signal }, {
    request: async prompt => { prompts.push(prompt); afterRequest?.(prompts.length - 1); return outputs[prompts.length - 1]; },
    sanitize: text => text.replaceAll("secret-marker", "[REDACTED]"), record: state => records.push(structuredClone(state))
  });
  return { root, project, run, controller, records, prompts };
}
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe("bounded next-action planning", () => {
  it("groups known file gaps by their original reference without losing explanations", async () => {
    const f = fixture();
    const gaps = Array.from({ length: 7 }, (_, i) => ({ referenceId: i % 2 ? "file-1" : "reference-1", reason: `detail-${i}` }));
    const result = await f.run([{ action: "read", reason: "读取证据", fileIds: ["file-1"] }, { ...plan(["file-1"]), gaps }]);
    expect(result.gaps).toHaveLength(1); expect(result.gaps![0].referenceId).toBe("reference-1");
    for (const gap of gaps) expect(result.gaps![0].reason).toContain(gap.reason);
    expect(result.gaps![0].reason).toContain("[file-1]");
    expect(result.attempts?.[1].response).toMatchObject({ gaps });
    expect(result.masterPlan).toEqual(masterPlan); expect(f.prompts).toHaveLength(2);
    expect(normalizePlanningGaps({ ...plan(["file-1"]), gaps: result.gaps }, result.inventory)).toEqual({ ...plan(["file-1"]), gaps: result.gaps });
  });
  it("keeps unknown gap IDs and oversized grouped details blocking", async () => {
    const f = fixture();
    await expect(f.run([{ action: "read", reason: "读取证据", fileIds: ["file-1"] }, { ...plan(["file-1"]), gaps: [{ referenceId: "file-invented", reason: "unknown" }] }])).rejects.toMatchObject({ code: "PLANNING_EVIDENCE_INVALID" });
    const g = fixture(false); g.project.sourceIdea = `参考 ${g.root}/missing.md 给出方案`;
    const bad = { ...plan(), gaps: Array.from({ length: 2 }, () => ({ referenceId: "reference-1", reason: "a".repeat(700) })) };
    await expect(g.run([bad, bad])).rejects.toMatchObject({ code: "PLANNING_DECISION_INVALID" });
    expect(g.records.at(-1)?.attempts?.[0].response).toEqual(bad);
  });

  it("normalizes only canonical flow numbers without another model call", async () => {
    const f = fixture(false);
    const candidate = { ...plan(), masterPlan: { ...masterPlan, flow: masterPlan.flow.map(step => ({ ...step, step: String(step.step) })) } };
    const result = await f.run([candidate]);
    expect(result.masterPlan).toEqual(masterPlan); expect(f.prompts).toHaveLength(1);
    expect(planningMasterPlanSchema.parse(result.masterPlan)).toEqual(result.masterPlan);
    for (const step of ["0", "33", "01", "1.0", " 1", "+1", "first", null]) {
      expect(planningMasterPlanSchema.safeParse({ ...masterPlan, flow: [{ ...masterPlan.flow[0], step }] }).success).toBe(false);
    }
  });
  it("selects newly linked source content on the second read before designing", async () => {
    const f = fixture();
    const target = join(f.root, "a/b/c/d/e/contract.md"); mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, "Real contract: writes are split across two resources");
    writeFileSync(join(f.root, "README.md"), "[contract](a/b/c/d/e/contract.md)");
    let call = 0;
    const result = await preparePlanningContext({ project: f.project, signal: f.controller.signal }, {
      sanitize: text => text, record: state => f.records.push(structuredClone(state)),
      request: async prompt => {
        f.prompts.push(prompt); const state = f.records.at(-1)!;
        if (++call === 1) return { action: "read", reason: "读入口", fileIds: [state.inventory.files.find(file => file.path.endsWith("README.md"))!.id] };
        if (call === 2) {
          expect(prompt).not.toContain("Real contract:");
          const linked = state.inventory.files.find(file => file.path === target)!;
          expect(linked.discoveredFrom).toBeDefined();
          return { action: "read", reason: "核对事务边界", fileIds: [linked.id] };
        }
        expect(prompt).toContain("Real contract: writes are split across two resources");
        return plan(state.reads.map(read => read.id));
      }
    });
    expect(result.status).toBe("planned"); expect(result.steps.map(step => step.action)).toEqual(["read", "read", "plan"]);
    expect(result.reads).toHaveLength(2); expect(call).toBe(3);
  });

  it("preserves structured choices and attributed facts without truncating them", () => {
    const choice = { runtime: { protocol: "example", timeout: 120000 }, rules: Array.from({ length: 20 }, (_, i) => `rule-${i}`) };
    const result = planningMasterPlanSchema.parse({ ...masterPlan, decisions: [{ ...masterPlan.decisions[0], choice }], facts: [{ source: "README.md", statement: "confirmed input" }] });
    expect(JSON.parse(result.decisions[0].choice)).toEqual(choice);
    expect(result.facts).toEqual(["confirmed input（来源：README.md）"]);
    expect(planningMasterPlanSchema.parse(result)).toEqual(result);
    for (const invalid of [{}, { data: "x".repeat(8001) }, ["not a config"]]) expect(planningMasterPlanSchema.safeParse({ ...masterPlan, decisions: [{ ...masterPlan.decisions[0], choice: invalid }] }).success).toBe(false);
    expect(planningMasterPlanSchema.safeParse({ ...masterPlan, facts: [{ source: "README.md", statement: "fact", extra: true }] }).success).toBe(false);
  });
  it("repairs phase scope leakage once within the existing decision budget", async () => {
    const f = fixture(false); f.project.analysis.deliveryProfile = { capabilities: ["library"], outcome: "plan", outOfScope: [] };
    const bad = { ...plan(), masterPlan: { ...masterPlan, scope: { ...masterPlan.scope, excluded: ["本轮不生成PRD、技术文档、实施计划或代码"] }, facts: ["本轮仅形成核心方案"] } };
    const result = await f.run([bad, plan()]);
    expect(f.prompts).toHaveLength(2); expect(f.prompts[1]).toContain("masterPlan.scope.excluded.0");
    expect(result.attempts?.[0].response).toEqual(bad); expect(result.attempts?.[0].issues).toHaveLength(2);
    expect(planningDiscoveryInstruction(result)).not.toContain("本轮不生成PRD");
    expect(f.prompts[0]).toContain("目标交付物prd、technical、plan");
  });
  it("keeps user product exclusions and plan-only implementation boundaries", () => {
    const f = fixture(false); f.project.analysis.deliveryProfile = { capabilities: ["library"], outcome: "plan", outOfScope: [] };
    expect(planningScopeIssues({ ...masterPlan, scope: { ...masterPlan.scope, excluded: ["本轮不生成原型或代码", "不开发需求文档编辑器", "多租户"] } }, f.project)).toEqual([]);
  });
  it("stores redacted raw candidates and field diagnostics and stops after one correction", async () => {
    const f = fixture(false); const bad = { ...plan(), masterPlan: { ...masterPlan, facts: [{ wrong: "secret-marker" }] } };
    await expect(f.run([bad, bad])).rejects.toMatchObject({ code: "PLANNING_DECISION_INVALID", message: expect.stringContaining("masterPlan.facts.0") });
    const saved = f.records.at(-1)!;
    expect(saved.attempts).toHaveLength(2); expect(JSON.stringify(saved)).not.toContain("secret-marker");
    expect(saved.status).toBe("failed"); expect(f.prompts).toHaveLength(2);
  });
  it("does not accept a correction after cancellation", async () => {
    const f = fixture(false);
    await expect(f.run([{ invalid: true }, plan()], index => { if (index === 1) f.controller.abort(); })).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(f.records.at(-1)?.masterPlan).toBeUndefined(); expect(f.prompts).toHaveLength(2);
  });
  it("reads requested files before producing a core plan and records the source", async () => {
    const f = fixture();
    const result = await f.run([{ action: "read", reason: "确认现有流程", fileIds: ["file-1"] }, plan(["file-1"])]);
    expect(result.status).toBe("planned"); expect(result.reads[0].status).toBe("read"); expect(f.prompts[1]).toContain(result.reads[0].content!);
    expect(f.prompts[0]).not.toContain("source-specific workflow"); expect(result.steps.map(s => s.action)).toEqual(["read", "plan"]);
  });
  it("can plan immediately when no investigation is needed", async () => {
    const f = fixture(false); const result = await f.run([plan()]); expect(f.prompts).toHaveLength(1); expect(result.masterPlan).toEqual(masterPlan);
  });
  it("stops with concrete questions rather than generating documents", async () => {
    const f = fixture(false); await expect(f.run([{ action: "ask", reason: "目标冲突", questions: ["需要兼容哪个输入协议？"] }])).rejects.toMatchObject({ code: "PLANNING_INPUT_REQUIRED" });
    expect(f.records.at(-1)?.status).toBe("needs-input"); expect(f.prompts).toHaveLength(1);
  });
  it("rejects skipping available user references", async () => {
    const f = fixture(); await expect(f.run([plan()])).rejects.toMatchObject({ code: "PLANNING_REFERENCE_UNREAD" }); expect(f.records.at(-1)?.status).toBe("failed");
  });
  it("rejects invented evidence and model-selected external paths", async () => {
    const a = fixture(false); await expect(a.run([plan(["invented"])] )).rejects.toMatchObject({ code: "PLANNING_EVIDENCE_INVALID" });
    const b = fixture(); await expect(b.run([{ action: "read", reason: "read external", fileIds: ["/tmp/private.md"] }])).rejects.toMatchObject({ code: "PLANNING_FILE_SELECTION_INVALID" });
  });
  it("stops duplicate reads and a third read round", async () => {
    const a = fixture(); const read = { action: "read", reason: "确认契约", fileIds: ["file-1"] };
    await expect(a.run([read, read])).rejects.toMatchObject({ code: "PLANNING_FILE_SELECTION_INVALID" });
    const b = fixture(); await expect(b.run([read, { ...read, fileIds: ["file-2"] }, read])).rejects.toMatchObject({ code: "PLANNING_DISCOVERY_LIMIT" }); expect(b.prompts).toHaveLength(3);
  });
  it("does not accept a plan returned after cancellation", async () => {
    const f = fixture(false); await expect(f.run([plan()], () => f.controller.abort())).rejects.toMatchObject({ code: "AGENT_CANCELLED" }); expect(f.records.at(-1)?.masterPlan).toBeUndefined();
  });
  it("records unavailable references as gaps before allowing a provisional plan", async () => {
    const f = fixture(false); f.project.sourceIdea = `参考 ${f.root}/missing.md 给出建议`;
    const result = await f.run([{ ...plan(), gaps: [{ referenceId: "reference-1", reason: "文件不存在，接口采用候选设计并待核实" }] }]);
    expect(result.inventory.references[0].status).toBe("unavailable"); expect(result.gaps).toHaveLength(1);
  });
});
