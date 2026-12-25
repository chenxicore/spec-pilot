import { describe, expect, it } from "vitest";
import { classifyDeliveryBaseline, classifyPrototypeBaseline, summarizeBaseline } from "./prototype-baseline-status.mjs";

const prototype = (visualReview = { overall: "passed", findings: [] }) => ({
  artifact: {
    entryPath: "index.html",
    files: [{ path: "index.html" }],
    interactions: [{ id: "submit" }],
    visualReview
  }
});
const contract = { failures: [], layout: [{ overflow: false, brokenImages: 0 }] };

describe("prototype baseline status", () => {
  it("keeps a passing prototype separate from downstream delivery gaps", () => {
    const prototypeStatus = classifyPrototypeBaseline(prototype(), contract, undefined, { passed: true });
    expect(prototypeStatus).toBe("passed");
    expect(classifyDeliveryBaseline(prototypeStatus, { status: "gap" })).toBe("failed");
  });

  it("marks runtime, static quality, and layout failures as prototype failures", () => {
    expect(classifyPrototypeBaseline(prototype(), { ...contract, failures: [{ message: "missing control" }] }, undefined, { passed: true })).toBe("failed");
    expect(classifyPrototypeBaseline(prototype(), contract, undefined, { passed: false })).toBe("failed");
    expect(classifyPrototypeBaseline(prototype(), { ...contract, layout: [{ overflow: true, brokenImages: 0 }] }, undefined, { passed: true })).toBe("failed");
  });

  it("keeps visual or asset gaps at prototype attention", () => {
    const review = { overall: "attention", findings: [{ severity: "high", resolution: "asset" }] };
    expect(classifyPrototypeBaseline(prototype(review), contract, undefined, { passed: true })).toBe("attention");
    expect(classifyDeliveryBaseline("attention", { status: "passed" })).toBe("attention");
  });

  it("summarizes prototype and delivery axes independently", () => {
    const items = [
      { prototypeStatus: "passed", deliveryStatus: "failed" },
      { prototypeStatus: "attention", deliveryStatus: "failed" },
      { prototypeStatus: "failed", deliveryStatus: "failed" }
    ];
    expect(summarizeBaseline(items, "prototypeStatus")).toEqual({ total: 3, passed: 1, attention: 1, failed: 1 });
    expect(summarizeBaseline(items, "deliveryStatus")).toEqual({ total: 3, passed: 0, attention: 0, failed: 3 });
  });
});
