import { changeControl, controlValue } from "../test/controls";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Deliverable, PrototypeVisualReview } from "../../../src/domain/project/types";
import { PrototypeRepairPanel } from "./PrototypeRepairPanel";
import { getDeliverableVersions, getImprovementRuns, getProjectDeliverables, getPrototypeRepairJobs, startPrototypeRepair, startPrototypeVisualReview } from "./api";

vi.mock("./api", () => ({ getDeliverableVersions: vi.fn(), getImprovementRuns: vi.fn(), getProjectDeliverables: vi.fn(), getPrototypeRepairJobs: vi.fn(), startPrototypeRepair: vi.fn(), startPrototypeVisualReview: vi.fn() }));
const check = { status: "passed" as const, evidence: [], issues: [] };
const review: PrototypeVisualReview = {
  overall: "passed", checks: { hierarchy: check, productFit: check, completeness: check, responsive: check },
  evidence: [], issues: [], recommendations: [], findings: [], checkedAt: "2026-09-08T00:00:00Z", providerId: "embedded", providerName: "Test",
  screenshots: [{ viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,desktop" }, { viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,mobile" }]
};
function artifact(version = 2): Deliverable {
  return { id: "prototype", title: "Test", lines: [], version, artifact: { kind: "html", entryPath: "index.html", files: [], generatedAt: "now", visualReview: structuredClone(review), ...(version > 1 ? { repair: { baseVersion: version - 1, reviewCheckedAt: review.checkedAt, findings: [], changedFiles: ["styles.css"] } } : {}) } };
}
function functionalArtifact(version = 2): Deliverable {
  const source = artifact(version);
  source.artifact!.repair = undefined;
  source.artifact!.files = [
    { path: "index.html", mimeType: "text/html", content: "<button id='submit'>Submit</button>" },
    { path: "app.js", mimeType: "application/javascript", content: "document.querySelector('#submit')" },
    { path: "styles.css", mimeType: "text/css", content: "button{display:block}" }
  ];
  source.artifact!.interactions = [{ id: "submit", label: "Submit", description: "Submit form", steps: [{ action: "click", selector: "#submit" }], expected: { selector: "#submit" } }];
  return source;
}
beforeEach(() => { vi.resetAllMocks(); vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [] }); vi.mocked(getImprovementRuns).mockResolvedValue({ runs: [] }); });
describe("prototype repair comparison", () => {
  it("shows actual execution activity without presenting it as successful acceptance", async () => {
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{ id: "active", projectId: "test", baseVersion: 1, status: "running", phase: "editing", findingIds: [], startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), activity: { summary: "文件修改 · 已完成 · artifact/app.js", at: new Date().toISOString() } }] });
    render(<PrototypeRepairPanel projectId="test" artifact={artifact(1)} onUpdated={vi.fn()} />);
    expect(await screen.findByLabelText("最近执行活动")).toHaveTextContent("文件修改 · 已完成 · artifact/app.js");
    expect(screen.getByRole("button", { name: "复评当前版本" })).toBeDisabled();
    expect(screen.queryByText(/已保存 v/)).not.toBeInTheDocument();
  });

  it("shows unspecified attention as manual review rather than a code repair", async () => {
    const source = artifact(1);
    const current = source.artifact!.visualReview!;
    current.overall = "attention";
    current.checks.responsive = { status: "attention", evidence: ["手机截图已检查"], issues: [] };
    current.manualConfirmation = { checkIds: ["responsive"], reason: "评审未提供具体问题" };
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "复评当前版本" })).toBeEnabled());
    expect(screen.getByText("视觉评审：待人工核对")).toBeInTheDocument();
    expect(screen.getByText(/评审未提供具体问题.*当前无可执行的代码修复项/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "修复当前问题" })).not.toBeInTheDocument();
  });

  it("explains why a text-only review has no automatic repair target", async () => {
    const source = artifact(1);
    const current = source.artifact!.visualReview!;
    current.overall = "attention";
    current.issues = ["移动端订单关键字段不可见"];
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "复评当前版本" })).toBeEnabled());
    expect(screen.getByText(/评审有文字问题，但未给出可定位的代码问题/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "修复当前问题" })).not.toBeInTheDocument();
  });

  it.each(["attention", "failed", "asset-only", "pending", "passed"])("distinguishes completed jobs from current visual quality: %s", async (scenario) => {
    const source = artifact(1);
    const current = source.artifact!.visualReview!;
    if (scenario !== "passed" && scenario !== "pending") {
      current.overall = scenario === "failed" ? "failed" : "attention";
      current.findings = [{ id: "asset", severity: "high", category: "productFit", resolution: "asset", issue: "Missing input", evidence: "Placeholder", recommendation: "Supply input" }];
      if (scenario !== "asset-only") current.findings.push({ id: "layout", severity: "medium", category: "hierarchy", resolution: "code", issue: "Heading wraps", evidence: "Lone line", recommendation: "Fix wrapping" });
    }
    if (scenario === "pending") source.artifact!.visualReviewPending = { requestedAt: "now", reason: "待独立复评" };
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{ id: "completed", projectId: "test", baseVersion: 1, resultVersion: 1, status: "completed", phase: "saving", findingIds: [], startedAt: "now", updatedAt: "now" }] });
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    await screen.findByText(/已保存 v1/);
    if (scenario === "pending") {
      expect(screen.queryByText(/^视觉评审：/)).not.toBeInTheDocument();
      expect(screen.getByText("当前版本待视觉复评")).toBeInTheDocument();
    } else {
      const result = screen.getByText(/^视觉评审：/);
      expect(result).toHaveTextContent(scenario === "failed" ? "未通过" : scenario === "passed" ? "通过" : "需关注");
      if (scenario !== "passed") expect(result).toHaveTextContent("1 项素材缺口");
      if (["attention", "failed"].includes(scenario)) expect(result).toHaveTextContent("1 项代码问题");
      if (scenario === "asset-only") expect(result).not.toHaveTextContent("代码问题");
    }
  });

  it("offers review-only for a pending version without showing previous screenshots", async () => {
    const pending = artifact(1);
    pending.artifact!.visualReview = undefined;
    pending.artifact!.visualReviewPending = { requestedAt: "now", reason: "待独立复评" };
    vi.mocked(startPrototypeVisualReview).mockResolvedValue({ job: { id: "review", kind: "visual-review", projectId: "test", baseVersion: 1, findingIds: [], status: "running", phase: "reviewing", startedAt: "now", updatedAt: "now" } });
    render(<PrototypeRepairPanel projectId="test" artifact={pending} onUpdated={vi.fn()} />);
    const button = screen.getByRole("button", { name: "复评当前版本" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(startPrototypeVisualReview).toHaveBeenCalledWith("test", 1));
    expect(startPrototypeRepair).not.toHaveBeenCalled();
    expect(screen.queryByAltText("修改后桌面截图")).not.toBeInTheDocument();
  });

  it("refreshes a completed review of the same file version", async () => {
    const onUpdated = vi.fn();
    const source = artifact(1);
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{ id: "review", kind: "visual-review", projectId: "test", baseVersion: 1, findingIds: [], status: "completed", phase: "saving", resultVersion: 1, startedAt: "now", updatedAt: "now" }] });
    vi.mocked(getProjectDeliverables).mockResolvedValue({ deliverables: [source] });
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={onUpdated} />);
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(source));
  });
  it("shows a repair with no remaining findings and switches both screenshot viewports", async () => {
    vi.mocked(getDeliverableVersions).mockResolvedValue({ versions: [artifact(1)] });
    render(<PrototypeRepairPanel projectId="test" artifact={artifact()} onUpdated={vi.fn()} />);
    expect(await screen.findByAltText("修改前桌面截图")).toBeInTheDocument();
    expect(screen.getByText("styles.css")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "手机" }));
    expect(screen.getByAltText("修改前手机截图")).toHaveAttribute("height", "844");
    expect(screen.getByAltText("修改后手机截图")).toBeInTheDocument();
    expect(screen.queryByAltText("修改后桌面截图")).not.toBeInTheDocument();
  });
  it("distinguishes a history error from a missing version and supports retry", async () => {
    vi.mocked(getDeliverableVersions).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ versions: [] });
    render(<PrototypeRepairPanel projectId="test" artifact={artifact()} onUpdated={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("历史版本读取失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("原始版本已不在历史记录中")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("ignores late history responses after switching projects", async () => {
    let resolveOld!: (value: { versions: Deliverable[] }) => void;
    vi.mocked(getDeliverableVersions).mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValueOnce({ versions: [] });
    const { rerender } = render(<PrototypeRepairPanel projectId="old" artifact={artifact()} onUpdated={vi.fn()} />);
    rerender(<PrototypeRepairPanel projectId="new" artifact={artifact()} onUpdated={vi.fn()} />);
    await screen.findByText("原始版本已不在历史记录中");
    await act(async () => { resolveOld({ versions: [artifact(1)] }); });
    expect(screen.queryByAltText("修改前桌面截图")).not.toBeInTheDocument();
  });
  it("restores a running task on mount and disables duplicate submission", async () => {
    const source = artifact(1);
    source.artifact!.visualReview!.findings = [{ id: "hero", severity: "high", category: "hierarchy", issue: "首屏层级", evidence: "入口不突出", recommendation: "提高对比" }];
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{
      id: "job-1", projectId: "test", baseVersion: 1, findingIds: ["hero"], status: "running", phase: "reviewing", startedAt: new Date().toISOString(), updatedAt: "now"
    }] });
    const { unmount } = render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/截图与视觉评审/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeDisabled();
    unmount();
  });

  it("shows persisted interruption details after refresh", async () => {
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{
      id: "job-1", projectId: "test", baseVersion: 1, findingIds: ["hero"], status: "interrupted", phase: "reviewing", startedAt: "now", updatedAt: "now",
      error: { code: "PROTOTYPE_REPAIR_INTERRUPTED", message: "服务重启，原版本已保留" }
    }] });
    render(<PrototypeRepairPanel projectId="test" artifact={artifact(1)} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/PROTOTYPE_REPAIR_INTERRUPTED/)).toHaveTextContent("服务重启");
  });

  it("retains failed selections but clears them on a new review", async () => {
    const source = artifact(1);
    source.artifact!.visualReview!.findings = [{ id: "hero", severity: "high", category: "hierarchy", issue: "首屏层级", evidence: "入口不突出", recommendation: "提高对比" }];
    vi.mocked(startPrototypeRepair).mockRejectedValue(new Error("修复失败"));
    const { rerender } = render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled());
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "修复当前问题" }));
    await screen.findByText("修复失败");
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(startPrototypeRepair).toHaveBeenCalledWith("test", { version: 1, reviewCheckedAt: review.checkedAt, findingIds: ["hero"] });
    const next = structuredClone(source); next.artifact!.visualReview!.checkedAt = "next";
    rerender(<PrototypeRepairPanel projectId="test" artifact={next} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("checkbox")).not.toBeChecked());
  });

  it("separates code repairs from asset and preference findings", async () => {
    const source = artifact(1);
    source.artifact!.visualReview!.findings = [
      { id: "layout", severity: "high", category: "responsive", resolution: "code", issue: "手机端溢出", evidence: "宽度超出", recommendation: "约束宽度" },
      { id: "photo", severity: "medium", category: "completeness", resolution: "asset", issue: "缺少产品照片", evidence: "当前为占位图", recommendation: "上传真实照片" },
      { id: "tone", severity: "low", category: "hierarchy", resolution: "preference", issue: "视觉调性待确认", evidence: "存在两种方向", recommendation: "由用户选择" }
    ];
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled());
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByText(/缺少产品照片/)).toBeInTheDocument();
    expect(screen.getByText(/视觉调性待确认/)).toBeInTheDocument();
    expect(screen.getByText("素材")).toBeInTheDocument();
    expect(screen.getByText("取舍")).toBeInTheDocument();
  });

  it("shows the frozen Brief requirements and modules affected by a finding", async () => {
    const source = artifact(1);
    source.artifact!.brief = {
      version: 2, snapshotId: "brief-test", createdAt: "now", productType: "SaaS", audience: ["运营"], goal: "处理订单",
      pageMap: [{ id: "orders", title: "订单页", purpose: "处理订单", route: "/orders" }], states: [],
      visualDirection: { principles: [], palette: [], typography: [], layout: [], components: [] }, acceptanceCriteria: [], facts: [], assumptions: [],
      modules: [{ id: "module-orders", pageId: "orders", title: "订单列表", purpose: "处理订单" }],
      designSystem: { source: "project-derived", label: "项目生成", tokenFiles: [] }, assetBindings: [],
      interactionRequirements: [{ id: "requirement-filter", label: "筛选待处理订单" }],
      viewports: [{ id: "desktop", width: 1440, height: 900, acceptanceCriteria: [] }, { id: "mobile", width: 390, height: 844, acceptanceCriteria: [] }]
    };
    source.artifact!.visualReview!.findings = [{ id: "filter", severity: "high", category: "hierarchy", resolution: "code", requirementIds: ["requirement-filter"], moduleIds: ["module-orders"], issue: "筛选入口不突出", evidence: "入口与次要操作同级", recommendation: "提高层级" }];
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/要求：筛选待处理订单/)).toHaveTextContent("模块：订单列表");
  });

  it("starts a current-version functional repair with existing and new acceptance scenario IDs", async () => {
    const source = functionalArtifact(4);
    vi.mocked(startPrototypeRepair).mockResolvedValue({ job: { id: "functional", projectId: "test", baseVersion: 4, findingIds: [], functionalRepair: { request: "补齐采购入库并验证库存持久化。", filePaths: ["index.html", "app.js"], interactionIds: ["submit", "purchase-receive-mobile"] }, status: "running", phase: "editing", startedAt: "now", updatedAt: "now" } });
    render(<PrototypeRepairPanel projectId="test" artifact={source} onUpdated={vi.fn()} />);
    fireEvent.click(screen.getByText("高级修复：限定代码文件与验收场景"));
    await waitFor(() => expect(screen.getByRole("button", { name: "启动功能验收修复" })).toBeEnabled());
    changeControl(screen.getByLabelText("功能与验收目标"), { target: { value: "补齐采购入库并验证库存持久化。" } });
    changeControl(screen.getByLabelText("验收场景 ID"), { target: { value: "submit, purchase-receive-mobile" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "styles.css" }));
    fireEvent.click(screen.getByRole("button", { name: "启动功能验收修复" }));
    await waitFor(() => expect(startPrototypeRepair).toHaveBeenCalledWith("test", {
      version: 4,
      request: "补齐采购入库并验证库存持久化。",
      filePaths: ["index.html", "app.js"],
      interactionIds: ["submit", "purchase-receive-mobile"]
    }));
    expect(controlValue(screen.getByLabelText("功能与验收目标"))).toBe("");
    expect(controlValue(screen.getByLabelText("验收场景 ID"))).toBe("");
  });

  it("blocks duplicate and overlong functional scenario IDs", async () => {
    render(<PrototypeRepairPanel projectId="test" artifact={functionalArtifact()} onUpdated={vi.fn()} />);
    fireEvent.click(screen.getByText("高级修复：限定代码文件与验收场景"));
    await waitFor(() => expect(screen.getByRole("button", { name: "启动功能验收修复" })).toBeEnabled());
    changeControl(screen.getByLabelText("功能与验收目标"), { target: { value: "补齐采购入库并验证库存持久化。" } });
    changeControl(screen.getByLabelText("验收场景 ID"), { target: { value: "purchase-flow, purchase-flow" } });
    fireEvent.click(screen.getByRole("button", { name: "启动功能验收修复" }));
    expect(await screen.findByText("验收场景 ID 不能重复")).toBeInTheDocument();
    expect(startPrototypeRepair).not.toHaveBeenCalled();
    changeControl(screen.getByLabelText("验收场景 ID"), { target: { value: "x".repeat(81) } });
    fireEvent.click(screen.getByRole("button", { name: "启动功能验收修复" }));
    expect(await screen.findByText("每个验收场景 ID 最多 80 个字符")).toBeInTheDocument();
    expect(startPrototypeRepair).not.toHaveBeenCalled();
  });

  it("clears stale functional repair input when the prototype version changes", async () => {
    const { rerender } = render(<PrototypeRepairPanel projectId="test" artifact={functionalArtifact(2)} onUpdated={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText("功能与验收目标")).toBeEnabled());
    changeControl(screen.getByLabelText("功能与验收目标"), { target: { value: "这是旧版本的验收目标描述。" } });
    changeControl(screen.getByLabelText("验收场景 ID"), { target: { value: "old-flow" } });
    await act(async () => { rerender(<PrototypeRepairPanel projectId="test" artifact={functionalArtifact(3)} onUpdated={vi.fn()} />); });
    expect(controlValue(screen.getByLabelText("功能与验收目标"))).toBe("");
    expect(controlValue(screen.getByLabelText("验收场景 ID"))).toBe("");
    expect(screen.getByText("在当前 v3 上定向修复")).toBeInTheDocument();
  });

  it("disables the functional repair form while another prototype job is running", async () => {
    vi.mocked(getPrototypeRepairJobs).mockResolvedValue({ jobs: [{ id: "running", projectId: "test", baseVersion: 2, findingIds: [], status: "running", phase: "validating", startedAt: new Date().toISOString(), updatedAt: "now" }] });
    render(<PrototypeRepairPanel projectId="test" artifact={functionalArtifact()} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/校验交互契约/)).toBeInTheDocument();
    expect(screen.getByLabelText("功能与验收目标")).toBeDisabled();
    expect(screen.getByLabelText("验收场景 ID")).toBeDisabled();
    fireEvent.click(screen.getByText("高级修复：限定代码文件与验收场景"));
    expect(await screen.findByRole("button", { name: "任务进行中…" })).toBeDisabled();
  });

  it("immediately refreshes ImprovementRun status when browser validation or approval updates on the same version", async () => {
    const candidate = functionalArtifact(2);
    candidate.status = "review";
    const baseRun = {
      id: "run_v2",
      projectId: "test",
      baseVersion: 1,
      candidateVersion: 2,
      trigger: "visual" as const,
      findingIds: ["hero-contrast"],
      allowedFiles: ["styles.css"],
      acceptanceChecks: ["browser-interactions"],
      maxAttempts: 1 as const,
      status: "awaiting-validation" as const,
      timeoutMs: 900_000,
      evidence: { before: ["prototype:v1"], after: ["prototype:v2"] },
      startedAt: "2026-10-28T00:00:00Z",
      updatedAt: "2026-10-28T00:00:00Z"
    };
    vi.mocked(getImprovementRuns)
      .mockResolvedValueOnce({ runs: [baseRun] })
      .mockResolvedValueOnce({ runs: [{ ...baseRun, status: "validated" }] })
      .mockResolvedValueOnce({ runs: [{ ...baseRun, status: "promoted", finishedAt: "2026-10-28T00:02:00Z" }] });

    const { rerender } = render(<PrototypeRepairPanel projectId="test" artifact={candidate} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/候选已保存，待验证/)).toBeInTheDocument();

    const validatedArtifact = structuredClone(candidate);
    validatedArtifact.prototypeValidation = {
      version: 2,
      passed: true,
      checkedAt: "2026-10-28T00:01:00Z",
      results: [{ interactionId: "submit", status: "passed", message: "ok" }]
    };
    rerender(<PrototypeRepairPanel projectId="test" artifact={validatedArtifact} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/验证通过，待批准/)).toBeInTheDocument();

    const promotedArtifact = structuredClone(validatedArtifact);
    promotedArtifact.status = "approved";
    rerender(<PrototypeRepairPanel projectId="test" artifact={promotedArtifact} onUpdated={vi.fn()} />);
    expect(await screen.findByText(/已晋升/)).toBeInTheDocument();
  });
});
