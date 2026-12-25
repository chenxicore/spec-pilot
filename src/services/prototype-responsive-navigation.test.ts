// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrototypeArtifact, PrototypeInteraction } from "../domain/project/types";
import { checkGeneratedPrototype } from "../server/prototypeGenerationCheck";
import { prototypeQualityIssues } from "./prototypeQuality";
import { readAndRepairPrototype } from "./prototypeWorkspaceIO";

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
function navigationFixture(menuId: string, mode: "complete" | "missing-first" | "missing-second" | "always-visible" = "complete") {
  const collapsible = mode !== "always-visible";
  const menu = { action: "click" as const, selector: `#${menuId}` };
  const first = { action: "click" as const, selector: '[data-page="alpha"]', expected: { selector: "#result", text: "Section Alpha" } };
  const last = { action: "click" as const, selector: '[data-page="beta"]' };
  const interactions: PrototypeInteraction[] = (["desktop", "mobile"] as const).map(viewport => ({
    id: `navigation-${viewport}`, label: `Switch sections ${viewport}`, description: "Visit two sections with visible navigation", viewports: [viewport],
    steps: viewport === "desktop" || !collapsible ? [first, last] : [
      ...(mode === "missing-first" ? [] : [menu]), first,
      ...(mode === "missing-second" ? [] : [menu]), last
    ], expected: { selector: "#result", text: "Section Beta" }
  }));
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>:root{--ink:#123}body{margin:0;color:var(--ink)}button,a{display:block;padding:12px}#${menuId}{display:none}@media(max-width:600px){main{padding:12px}#${menuId}{display:block}${collapsible ? 'nav{display:none}nav.open{display:block}' : ''}}</style></head><body><button id="${menuId}" aria-label="Open navigation">Menu</button><nav><a href="#alpha" data-page="alpha">Section Alpha</a><a href="#beta" data-page="beta">Section Beta</a></nav><main id="alpha"><h1>Section browser</h1><section id="beta">Section details</section><p id="result">Choose a section</p>${"<p>Use the navigation to inspect the current section and its details.</p>".repeat(60)}</main><script>const nav=document.querySelector('nav');document.getElementById('${menuId}').onclick=()=>nav.classList.toggle('open');document.querySelectorAll('[data-page]').forEach(link=>link.onclick=event=>{event.preventDefault();document.querySelector('#result').textContent=link.textContent;if(innerWidth<=600)nav.classList.remove('open')});</script></body></html>`;
  return { entryPath: "index.html", files: [{ path: "index.html", mimeType: "text/html", content: html }], interactions } satisfies Pick<PrototypeArtifact, "entryPath" | "files" | "interactions">;
}
function workspace(input: ReturnType<typeof navigationFixture>) {
  const path = mkdtempSync(join(tmpdir(), "specpilot-responsive-nav-")); directories.push(path); mkdirSync(join(path, "artifact"));
  writeFileSync(join(path, "artifact/index.html"), input.files[0].content);
  writeFileSync(join(path, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: input.entryPath, interactions: input.interactions }));
  return path;
}

describe("responsive navigation uses executable evidence", () => {
  it.each(["mobileMenu", "navigationSwitch", "control842"])("accepts a complete path with arbitrary menu ID %s", async menuId => {
    const input = navigationFixture(menuId);
    expect(prototypeQualityIssues(input)).toEqual([]);
    const result = await checkGeneratedPrototype(input);
    expect(result.issues).toEqual([]);
    expect(result.suites.flatMap(item => item.suite.results).filter(item => item.status === "passed")).toHaveLength(2);
  }, 20_000);
  it("accepts mobile navigation that stays visible without a menu prerequisite", async () => {
    const input = navigationFixture("anything", "always-visible");
    expect(prototypeQualityIssues(input)).toEqual([]);
    expect((await checkGeneratedPrototype(input)).passed).toBe(true);
  }, 20_000);
  it.each(["missing-first", "missing-second"] as const)("rejects %s from real mobile visibility while desktop still works", async mode => {
    const input = navigationFixture("mobileMenu", mode);
    const result = await checkGeneratedPrototype(input);
    expect(result.passed).toBe(false);
    expect(result.suites[0].suite.results.find(item => item.interactionId === "navigation-desktop")?.status).toBe("passed");
    const failure = result.suites[1].suite.results.find(item => item.interactionId === "navigation-mobile");
    expect(failure).toMatchObject({ status: "failed", phase: "action", diagnostic: { step: mode === "missing-first" ? 1 : 3 } });
    expect(failure?.message).toContain("不可见");
    expect(failure?.diagnostic?.selector).toBe(mode === "missing-first" ? '[data-page="alpha"]' : '[data-page="beta"]');
  }, 20_000);
  it("feeds mixed static and mobile failures into one repair, then independently replays the complete candidate", async () => {
    const input = navigationFixture("mobileMenu", "missing-second");
    input.files[0].content = input.files[0].content.replace(":root{--ink:#123}", "");
    const root = workspace(input);
    const browser = vi.fn(async (artifact, options?: { diagnostic: boolean }) => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000, diagnostic: options?.diagnostic, evidenceDirectory: join(root, "runtime-check") })).issues);
    const repair = vi.fn(async (prompt: string) => {
      const report = readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8");
      expect(report).toContain("没有集中定义可复用的视觉设计变量");
      expect(report).toContain("navigation-mobile");
      const before = JSON.parse(readFileSync(join(root, "runtime-check-before-repair/results.json"), "utf8"));
      expect(before.passed).toBe(false);
      expect(report).toContain("第 3 步");
      expect(report).toContain('[data-page=\\"beta\\"]');
      expect(prompt).toContain("导航会自动收起菜单时，每次再次点击菜单内入口前都要重新打开");
      const corrected = navigationFixture("mobileMenu");
      writeFileSync(join(root, "artifact/index.html"), corrected.files[0].content);
      writeFileSync(join(root, "artifact/specpilot-interactions.json"), JSON.stringify({ contractVersion: 1, entryPath: corrected.entryPath, interactions: corrected.interactions }));
    });
    const result = await readAndRepairPrototype(root, repair, { checkRuntime: browser });
    expect(result.interactions).toHaveLength(2); expect(repair).toHaveBeenCalledTimes(1); expect(browser).toHaveBeenCalledTimes(2);
    expect(browser).toHaveBeenNthCalledWith(1, expect.anything(), { diagnostic: true });
    expect(JSON.parse(readFileSync(join(root, "runtime-check/results.json"), "utf8")).passed).toBe(true);
  }, 30_000);
  it("preserves static failures when the diagnostic browser passes", async () => {
    const input = navigationFixture("otherToggle");
    input.files[0].content = input.files[0].content.replace(":root{--ink:#123}", "");
    const root = workspace(input); const browser = vi.fn(async () => []); const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED", message: expect.stringContaining("视觉设计变量") });
    expect(browser).toHaveBeenCalledTimes(1); expect(repair).toHaveBeenCalledTimes(1);
  });
  it("preserves the complete static report when diagnostic infrastructure fails", async () => {
    const input = navigationFixture("otherToggle");
    input.files[0].content = input.files[0].content.replace(":root{--ink:#123}", "");
    const root = workspace(input);
    const browser = vi.fn(async () => { throw new Error("diagnostic budget exhausted"); });
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser })).rejects.toMatchObject({ code: "PROTOTYPE_QUALITY_FAILED" });
    const report = readFileSync(join(root, "QUALITY-FAILURES.md"), "utf8");
    expect(report).toContain("视觉设计变量"); expect(report).toContain("diagnostic budget exhausted");
    expect(browser).toHaveBeenCalledTimes(1); expect(repair).toHaveBeenCalledTimes(1);
  });
  it("stops cancellation during diagnostics before invoking a repair", async () => {
    const input = navigationFixture("otherToggle");
    input.files[0].content = input.files[0].content.replace(":root{--ink:#123}", "");
    const root = workspace(input); const controller = new AbortController(); const stopped = new Error("cancelled diagnostic");
    const browser = vi.fn(async () => { controller.abort(stopped); throw stopped; });
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: browser, signal: controller.signal })).rejects.toBe(stopped);
    expect(repair).not.toHaveBeenCalled(); expect(browser).toHaveBeenCalledTimes(1);
  });
  it("keeps a persistently broken mobile path blocking after the sole repair", async () => {
    const root = workspace(navigationFixture("mobileMenu", "missing-second"));
    const repair = vi.fn(async () => {});
    await expect(readAndRepairPrototype(root, repair, { checkRuntime: async artifact => (await checkGeneratedPrototype(artifact, { timeoutMs: 20_000 })).issues })).rejects.toMatchObject({ code: "PROTOTYPE_RUNTIME_FAILED", message: expect.stringContaining("navigation-mobile") });
    expect(repair).toHaveBeenCalledTimes(1);
  }, 30_000);
});
