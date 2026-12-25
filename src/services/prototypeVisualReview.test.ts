// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deliverable, Project, PrototypeVisualReview } from "../domain/project/types";
import { createServer } from "../server/index";
import { emptyState, StateStore } from "../server/stateStore";
import { ProjectService } from "./projectService";
import { ProviderRuntimeError } from "./providerRuntime";

const roots: string[] = [];
let server: Server | undefined;
afterEach(() => { server?.close(); vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function review(): PrototypeVisualReview {
  const check = { status: "passed" as const, evidence: ["current screenshot"], issues: [] };
  return { overall: "passed", checks: { hierarchy: check, productFit: check, completeness: check, responsive: check }, evidence: [], issues: [], recommendations: [], findings: [], checkedAt: "new-review", providerId: "embedded", providerName: "Test", screenshots: [
    { viewport: "desktop", width: 1440, height: 900, mimeType: "image/png", dataUrl: "data:image/png;base64,a" },
    { viewport: "mobile", width: 390, height: 844, mimeType: "image/png", dataUrl: "data:image/png;base64,b" }
  ] };
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "specpilot-review-only-")); roots.push(root);
  const store = new StateStore(join(root, "state.json"));
  const state = emptyState();
  const project: Project = { id: "fixture", name: "Fixture", type: "website", summary: "Portfolio", scope: ["home"], missing: [], materials: [], createdAt: "now", analysis: { projectKind: "website", projectType: "website", summary: "Portfolio", coreLoop: ["browse"], users: ["visitor"], scope: ["home"], missing: [], questions: [], confidence: 1, source: { providerId: "test", providerName: "Test", createdAt: "now" } } };
  const deliverable: Deliverable = { id: "prototype", title: "Portfolio", lines: [], version: 4, status: "review", prototypeValidation: { version: 4, passed: true, checkedAt: "now", results: [{ interactionId: "start", status: "passed", message: "tested" }] }, artifact: {
    kind: "html", contractVersion: 1, entryPath: "index.html", generatedAt: "now", files: [{ path: "index.html", mimeType: "text/html", content: "<h1>Portfolio</h1>" }], interactions: [{ id: "start", label: "Start", description: "Start", steps: [{ action: "click", selector: "#start" }], expected: { selector: "#result", text: "OK" } }], visualReviewPending: { requestedAt: "now", reason: "Awaiting review" }
  } };
  state.projects = [project]; state.deliverables.fixture = [deliverable]; store.write(state);
  return { store, service: new ProjectService(store), deliverable };
}

describe("independent visual review", () => {
  it("updates evidence without regenerating files, version or interaction validation", async () => {
    const { service, deliverable, store } = fixture();
    const reviewer = vi.fn(async () => review());
    const updated = await service.reviewPrototypeVisuals("fixture", 4, reviewer);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(updated?.version).toBe(4);
    expect(updated?.artifact?.files).toEqual(deliverable.artifact!.files);
    expect(updated?.prototypeValidation).toEqual(deliverable.prototypeValidation);
    expect(updated?.artifact?.visualReviewPending).toBeUndefined();
    expect(updated?.artifact?.visualReview?.checkedAt).toBe("new-review");
    expect(store.read().prototypeRepairJobs.fixture[0]).toMatchObject({ kind: "visual-review", status: "completed", resultVersion: 4 });
  });

  it("keeps pending files on timeout and retries only review", async () => {
    const { service, deliverable } = fixture();
    await expect(service.reviewPrototypeVisuals("fixture", 4, async () => { throw new ProviderRuntimeError("AGENT_TIMEOUT", "timeout"); })).rejects.toMatchObject({ code: "AGENT_TIMEOUT" });
    expect(service.getDeliverables("fixture")![0]).toEqual(deliverable);
    expect(service.prototypeRepairJobs("fixture")[0]).toMatchObject({ status: "failed", error: { code: "AGENT_TIMEOUT" } });
    expect((await service.reviewPrototypeVisuals("fixture", 4, async () => review()))?.version).toBe(4);
  });

  it("rejects stale review input without calling the provider", async () => {
    const { service } = fixture(); const reviewer = vi.fn(async () => review());
    await expect(service.reviewPrototypeVisuals("fixture", 3, reviewer)).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_STALE" });
    expect(reviewer).not.toHaveBeenCalled();
    expect(service.prototypeRepairJobs("fixture")).toEqual([]);
  });

  it("does not attach a late review to changed content", async () => {
    const { service } = fixture();
    await expect(service.reviewPrototypeVisuals("fixture", 4, async () => {
      service.getDeliverables("fixture")![0].artifact!.files[0].content = "<h1>Changed</h1>";
      return review();
    })).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_STALE" });
    expect(service.getDeliverables("fixture")![0].artifact?.visualReview).toBeUndefined();
  });

  it("requires both viewports and stores genuine failed reviews without approving", async () => {
    const { service } = fixture();
    await expect(service.reviewPrototypeVisuals("fixture", 4, async () => ({ ...review(), screenshots: [] }))).rejects.toMatchObject({ code: "PROTOTYPE_SCREENSHOTS_REQUIRED" });
    const updated = await service.reviewPrototypeVisuals("fixture", 4, async () => ({ ...review(), overall: "failed" }));
    expect(updated?.status).toBe("review");
    expect(updated?.artifact?.visualReview?.overall).toBe("failed");
    expect(updated?.artifact?.visualReviewPending).toBeUndefined();
  });

  it("saves edited files as pending without laundering old evidence", async () => {
    const { service, deliverable } = fixture();
    const current = service.getDeliverables("fixture")![0];
    const previous = { ...review(), checkedAt: "old-review", findings: [{ id: "hero", severity: "medium" as const, category: "hierarchy" as const, issue: "contrast", evidence: "dim", recommendation: "increase contrast" }] };
    current.artifact!.visualReviewPending = undefined; current.artifact!.visualReview = previous;
    const updated = await service.repairPrototype("fixture", { version: 4, reviewCheckedAt: previous.checkedAt, findingIds: ["hero"] }, async () => ({ ...deliverable, artifact: { ...deliverable.artifact!, files: [{ ...deliverable.artifact!.files[0], content: "<h1>Edited</h1>" }], visualReview: undefined, visualReviewPending: { requestedAt: "now", reason: "pending" } } }));
    expect(updated?.version).toBe(5);
    expect(updated?.artifact?.visualReview).toBeUndefined();
    expect(updated?.artifact?.visualReviewPending).toBeDefined();
    expect(updated?.prototypeValidation).toBeUndefined();
  });

  it("returns 202 immediately and shares a lock with repair requests", async () => {
    const { service } = fixture();
    let finish!: (value: PrototypeVisualReview) => void;
    const pending = new Promise<PrototypeVisualReview>(resolve => { finish = resolve; });
    const run = service.reviewPrototypeVisuals.bind(service);
    vi.spyOn(service, "reviewPrototypeVisuals").mockImplementation((id, version) => run(id, version, () => pending));
    server = createServer(service).listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/fixture/prototype`;
    const submit = () => fetch(base + "/review/async", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 4 }) });
    expect((await submit()).status).toBe(202);
    expect((await submit()).status).toBe(409);
    await expect(service.repairPrototype("fixture", { version: 4, findingIds: ["x"], reviewCheckedAt: "now" })).rejects.toMatchObject({ code: "PROTOTYPE_REPAIR_RUNNING" });
    finish(review());
    await vi.waitFor(async () => {
      const body = await (await fetch(base + "/repair/jobs")).json();
      expect(body.jobs[0]).toMatchObject({ kind: "visual-review", status: "completed", resultVersion: 4 });
    });
  });

  it("cancels an in-flight visual review before deleting its project", async () => {
    const { service, store } = fixture();
    let receivedSignal: AbortSignal | undefined;
    let rejectReview!: (reason: unknown) => void;
    const reviewStarted = new Promise<void>(resolve => {
      const reviewer = async (_project: Project, _settings: unknown, _artifact: unknown, _progress: unknown, signal?: AbortSignal) => {
        receivedSignal = signal;
        resolve();
        await new Promise<never>((_resolve, reject) => {
          rejectReview = reject;
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        throw new Error("review should have been cancelled");
      };
      void service.reviewPrototypeVisuals("fixture", 4, reviewer as never).catch(() => undefined);
    });
    await reviewStarted;
    expect(receivedSignal?.aborted).toBe(false);
    expect(service.removeProject("fixture")).toEqual({ projectId: "fixture" });
    await vi.waitFor(() => expect(receivedSignal?.aborted).toBe(true));
    rejectReview(new Error("cleanup"));
    await vi.waitFor(() => expect(store.read().projects).toEqual([]));
    expect(store.read().prototypeRepairJobs).not.toHaveProperty("fixture");
  });
});
