// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../domain/project/types";
import { emptyState } from "../server/stateStore";
import * as readiness from "./provider-readiness";
import { generateDesignSystemWithProvider } from "./provider-resource-generation";
import { secureCodingInstructions } from "./secure-coding-policy";

const project = { name: "Design preview", materials: [], scope: [] } as unknown as Project;
const design = {
  name: "Desktop", description: "Desktop design system", tags: ["design"],
  previewHtml: "<!doctype html><main>" + "Preview ".repeat(14) + "</main>",
  tokensCss: ":root { --surface-background-color: white; }",
  designMarkdown: "Desktop typography and layout guidelines. ".repeat(3)
};

function expectDesignInstructions(prompt: string) {
  expect(prompt).toContain(secureCodingInstructions());
  expect(prompt).toContain("previewHtml");
  expect(prompt).toContain(project.name);
}

describe("security rules for generated design-system HTML and CSS", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("blocks a model's generated design preview before returning it to the resource library", async () => {
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({
      id: "embedded", kind: "model", name: "Design model", enabled: true, capabilities: ["planning"],
      routeRole: "thinking", routeReason: "test", endpoint: "https://model.example.invalid", model: "fixture"
    });
    const candidate = { ...design, previewHtml: design.previewHtml + "<script>view.innerHTML = location.hash;</script>" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(candidate) } }] })));
    const result = generateDesignSystemWithProvider(project, emptyState().settings);
    await expect(result).rejects.toMatchObject({ code: "GENERATED_CODE_SECURITY_FAILED", message: expect.stringContaining("preview.html") });
    await expect(result).rejects.toThrow("dom-html-input");
    await expect(result).rejects.not.toThrow("view.innerHTML");
  });

  it("includes the required rules in the outgoing model request", async () => {
    vi.spyOn(readiness, "resolveProvider").mockResolvedValue({
      id: "embedded", kind: "model", name: "Design model", enabled: true, capabilities: ["planning"],
      routeRole: "thinking", routeReason: "test", endpoint: "https://model.example.invalid", model: "fixture"
    });
    const fetch = vi.fn(async (_input: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const system = body.messages.find((message: { role: string }) => message.role === "system").content;
      const user = body.messages.find((message: { role: string }) => message.role === "user").content;
      expect(system.split(secureCodingInstructions())).toHaveLength(2);
      expect(system).not.toContain(project.name);
      expect(user).not.toContain(secureCodingInstructions());
      expect(user).toContain("previewHtml");
      expect(user).toContain(project.name);
      return Response.json({ choices: [{ message: { content: JSON.stringify(design) } }] });
    });
    vi.stubGlobal("fetch", fetch);
    await expect(generateDesignSystemWithProvider(project, emptyState().settings)).resolves.toMatchObject(design);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("sends the rules to a read-only CLI that returns HTML as JSON", async () => {
    const root = mkdtempSync(join(tmpdir(), "specpilot-design-skill-"));
    try {
      const command = join(root, "fixture-cli");
      writeFileSync(command, [
        "#!/usr/bin/env node", "const fs = require('node:fs');",
        "fs.writeFileSync('prompt.txt', fs.readFileSync(0));",
        "fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));",
        "console.log(" + JSON.stringify(JSON.stringify({ type: "item.completed", item: {
          type: "agent_message", text: JSON.stringify(design)
        } })) + ");",
        "console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));"
      ].join("\n"), { mode: 0o700 });
      vi.spyOn(readiness, "resolveProvider").mockResolvedValue({
        id: "codex", kind: "cli", name: "Design CLI", enabled: true, capabilities: ["planning"],
        routeRole: "thinking", routeReason: "test", command
      });
      const settings = { ...emptyState().settings, workspacePath: root };
      await expect(generateDesignSystemWithProvider(project, settings)).resolves.toMatchObject(design);
      expectDesignInstructions(readFileSync(join(root, "prompt.txt"), "utf8"));
      expect(JSON.parse(readFileSync(join(root, "args.json"), "utf8"))).toContain("read-only");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
