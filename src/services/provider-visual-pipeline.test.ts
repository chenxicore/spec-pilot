// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, PrototypeArtifact } from "../domain/project/types";
import { emptyState } from "../server/stateStore";
import { withPrototypeBrowser } from "../server/prototype-browser-session";
import { capturePrototypeVisuals } from "../server/prototype-visual-capture";
import type { RoutedAgentProfile } from "./provider-config";
import { runPrototypeStudio } from "./provider-cli";
import { secureCodingInstructions } from "./secure-coding-policy";
import { recoverPrototypeEditTimeout } from "./provider-prototype-generation";
import { reviewGeneratedPrototypeVisuals, runCliVisualReview } from "./provider-visual-review";

const roots: string[] = [];
const root = () => { const path = mkdtempSync(join(tmpdir(), "specpilot-pipeline-")); roots.push(path); return path; };
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })); });
function artifact(): Pick<PrototypeArtifact, "entryPath" | "files" | "interactions" | "brief"> {
  return { entryPath: "index.html", files: [
    { path: "index.html", mimeType: "text/html", content: '<!doctype html><link rel="stylesheet" href="/surface.css"><main><button id="save">Save</button><p id="status">Ready</p></main><script type="module" src="/main.js"></script>' },
    { path: "surface.css", mimeType: "text/css", content: 'body{background:rgb(240, 241, 242)}main{background:rgb(250, 251, 252)}' },
    { path: "main.js", mimeType: "application/javascript", content: 'import { label } from "/label.js"; if(localStorage.used) throw new Error("contaminated context"); document.querySelector("#status").textContent=label; document.querySelector("#save").onclick=()=>{localStorage.used="yes";document.querySelector("#status").textContent="Saved"}' },
    { path: "label.js", mimeType: "application/javascript", content: 'export const label="Module loaded";' }
  ], interactions: [{ id: "save", stateId: "success", label: "Save", description: "Save", steps: [{ action: "assert", selector: "#status", expected: { selector: "#status", text: "Module loaded" } }, { action: "click", selector: "#save" }], expected: { selector: "#status", text: "Saved" } }], brief: { states: [{ id: "success", label: "Saved", description: "Saved", required: true }] } as PrototypeArtifact["brief"] };
}
function cli(workspace: string, id: "codex" | "grok", body: string): RoutedAgentProfile {
  const path = join(workspace, `fixture-${id}`);
  writeFileSync(path, `#!${process.execPath}\n${body}`); chmodSync(path, 0o700);
  return { id, name: "Local fixture", enabled: true, kind: "cli", command: path, capabilities: [], routeRole: "review", routeReason: "fixture" };
}

describe("HTTP visual capture and native image delivery", () => {
  it("captures both viewports, isolated required states and surface colors with one Chromium launch", async () => {
    const launch = vi.spyOn(chromium, "launch");
    const captured = await capturePrototypeVisuals(artifact(), root());
    expect(launch).toHaveBeenCalledOnce();
    expect(captured.screenshots).toHaveLength(2); expect(captured.stateScreenshots).toHaveLength(2);
    expect(captured.stateEvidence).toEqual({ expectedCount: 2, capturedCount: 2, missing: [] });
    expect(captured.colors).toEqual({ body: "rgb(240, 241, 242)", main: "rgb(250, 251, 252)", viewport: "desktop" });
    for (const shot of captured.screenshots) expect(readFileSync(shot.path).subarray(1, 4).toString()).toBe("PNG");
  }, 30_000);
  it("forwards initial and post-action screenshots as real Codex --image arguments", async () => {
    const workspace = root(); const check = { status: "passed", evidence: ["current images"], issues: [] };
    const response = { overall: "passed", checks: { hierarchy: check, productFit: check, completeness: check, responsive: check }, evidence: ["current images"], issues: [], recommendations: [], findings: [], findingAssessments: [], requirementAssessments: [] };
    const profile = cli(workspace, "codex", `const fs=require('node:fs');fs.writeFileSync('argv.json',JSON.stringify(process.argv.slice(2)));console.log(JSON.stringify({type:'item.completed',item:{id:'review',type:'agent_message',text:${JSON.stringify(JSON.stringify(response))}}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));`);
    const launch = vi.spyOn(chromium, "launch");
    const project = { id: "pipeline", name: "Fixture", summary: "Save records", type: "tool", scope: ["Save"], materials: [], analysis: { projectKind: "web-app", projectType: "web-app", summary: "Save records", users: ["user"], coreLoop: ["Save"], scope: ["Save"], missing: [], questions: [], confidence: 1 } } as unknown as Project;
    const review = await reviewGeneratedPrototypeVisuals(profile, emptyState().settings, project, workspace, artifact() as any);
    expect(launch).toHaveBeenCalledOnce(); expect(review?.screenshots).toHaveLength(2); expect(review?.stateScreenshots).toHaveLength(2);
    const args: string[] = JSON.parse(readFileSync(join(workspace, "argv.json"), "utf8"));
    const paths = args.flatMap((arg, index) => arg === "--image" ? [args[index + 1]] : []);
    expect(paths).toHaveLength(4); expect(paths.every(path => existsSync(path))).toBe(true);
    expect(paths.map(path => path.replace(workspace, ""))).toEqual(expect.arrayContaining(["/visual-review/desktop.png", "/visual-review/mobile.png", "/visual-review/states/desktop-success-save.png", "/visual-review/states/mobile-success-save.png"]));
    expect(args).toContain("read-only");
  }, 30_000);
  it("rejects missing images or unsupported CLI image transport before spawning", async () => {
    const workspace = root(); const profile = cli(workspace, "grok", 'require("node:fs").writeFileSync("started", "yes")');
    await expect(runCliVisualReview(profile, workspace, "review", undefined, ["image.png"])).rejects.toMatchObject({ code: "PROTOTYPE_VISUAL_IMAGE_INPUT_REQUIRED" });
    await expect(runCliVisualReview({ ...profile, id: "codex" }, workspace, "review")).rejects.toMatchObject({ code: "PROTOTYPE_VISUAL_IMAGE_INPUT_REQUIRED" });
    expect(existsSync(join(workspace, "started"))).toBe(false);
  });
  it("does not claim entry screenshots when an HTTP module dependency is missing", async () => {
    const input = artifact(); input.files = input.files.filter(file => file.path !== "label.js");
    await expect(capturePrototypeVisuals(input, root())).rejects.toThrow(/未提供|module|加载/i);
  }, 15_000);
  it("closes the HTTP origin and browser on mid-capture cancellation", async () => {
    const controller = new AbortController(); let browser: Browser | undefined; let origin = "";
    await expect(withPrototypeBrowser(artifact(), { signal: controller.signal }, async session => {
      browser = session.browser; origin = session.origin; controller.abort(new Error("fixture cancellation"));
      session.remaining();
    })).rejects.toThrow("fixture cancellation");
    expect(browser!.isConnected()).toBe(false); await expect(fetch(origin)).rejects.toThrow();
  }, 15_000);
  it("does not launch on pre-cancellation and closes a deadline-expired browser", async () => {
    const launch = vi.spyOn(chromium, "launch");
    await expect(capturePrototypeVisuals(artifact(), root(), { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(launch).not.toHaveBeenCalled();
    let browser: Browser | undefined;
    await expect(withPrototypeBrowser(artifact(), { timeoutMs: 1200 }, async session => {
      browser = session.browser; await new Promise(resolve => setTimeout(resolve, 1250)); session.remaining();
    })).rejects.toThrow(/预算/);
    if (browser) expect(browser.isConnected()).toBe(false);
  }, 10_000);
  it("runs contract-only recovery after exactly one real CLI edit timeout", async () => {
    const workspace = root();
    const profile = cli(workspace, "grok", `const fs=require('node:fs');const prompt=fs.readFileSync(process.argv[process.argv.indexOf('--prompt-file')+1],'utf8');fs.appendFileSync('calls',JSON.stringify(prompt)+'\\n');fs.mkdirSync('artifact',{recursive:true});if(prompt.startsWith('recover\\n')){fs.writeFileSync('artifact/specpilot-interactions.json',JSON.stringify({interactions:[{id:'save'}]}));}else{fs.writeFileSync('artifact/index.html','<button>Save</button>');setInterval(()=>{},1000)}`);
    let error: unknown;
    try { await runPrototypeStudio(profile, emptyState().settings, workspace, "edit", 2000, 3); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ code: "AGENT_TIMEOUT" });
    expect(existsSync(join(workspace, "artifact/index.html")), existsSync(join(workspace, "calls")) ? readFileSync(join(workspace, "calls"), "utf8") : "CLI did not reach fixture").toBe(true);
    await recoverPrototypeEditTimeout(error, workspace, false, () => runPrototypeStudio(profile, emptyState().settings, workspace, "recover", 2000, 1));
    const prompts = readFileSync(join(workspace, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(prompts).toEqual(["edit", "recover"].map(task => `${task}\n\n${secureCodingInstructions()}`));
    expect(readFileSync(join(workspace, "artifact/index.html"), "utf8")).toBe("<button>Save</button>");
    expect(existsSync(join(workspace, "artifact/specpilot-interactions.json"))).toBe(true);
  }, 12_000);
});
