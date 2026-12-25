// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Project, PrototypeArtifact, PrototypeInteraction, ValidationResult } from "../domain/project/types";
import { headlessEvidenceMatrix } from "../domain/project/delivery-profile";
import { freezeTaskAcceptanceEvidenceMatrix } from "../domain/project/acceptanceCriteria";
import { runProcess } from "../services/providerRuntime";
import { checkGeneratedPrototype } from "./prototypeGenerationCheck";
import { verificationStatus } from "./agentRunner";

const journey: PrototypeInteraction = {
  id: "create-find", label: "创建后查询", description: "输入、创建、查询和读取实际记录",
  requirementIds: ["requirement-1"], journey: { goal: "创建对象", outcome: "创建后能检索" },
  steps: [
    { action: "input", selector: "#name", value: "Example" },
    { action: "click", selector: "#save", expected: { selector: "#records", text: "Example" } },
    { action: "input", selector: "#search", value: "Example" }
  ], expected: { selector: "#records", text: "Example" }
};
function browserArtifact(interactions: PrototypeInteraction[]): Pick<PrototypeArtifact, "entryPath" | "files" | "interactions"> {
  return { entryPath: "index.html", interactions, files: [{ path: "index.html", mimeType: "text/html", content: `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>input{max-width:90%}</style></head><body><main><h1>记录工作台</h1><label>名称<input id="name"></label><button id="save">创建</button><p id="error"></p><label>查找<input id="search"></label><ul id="records"></ul></main><script>
const rows=[]; const nameField=document.querySelector('#name'), records=document.querySelector('#records'), search=document.querySelector('#search'), error=document.querySelector('#error');
function render(){records.replaceChildren(...rows.filter(row=>row.includes(search.value)).map(row=>{const li=document.createElement('li');li.textContent=row;return li}));}
document.querySelector('#save').onclick=()=>{if(!nameField.value.trim()){error.textContent='请输入名称';return}error.textContent='';rows.push(nameField.value);render()}; search.oninput=render;
</script></body></html>` }] };
}

describe("platform journey runtime evidence", () => {
  it("executes create → find plus invalid-input → retry in real desktop/mobile Chromium", async () => {
    const recovery: PrototypeInteraction = { ...journey, id: "recover", label: "校验失败后恢复", steps: [
      { action: "click", selector: "#save", expected: { selector: "#error", text: "请输入名称" } },
      ...journey.steps
    ] };
    const result = await checkGeneratedPrototype(browserArtifact([journey, recovery]));
    expect(result.passed).toBe(true);
    expect(result.suites.flatMap(({ suite }) => suite.results).map((item) => item.status)).toEqual(["passed", "passed", "passed", "passed"]);
  }, 30_000);

  it("fails a broken intermediate outcome even when the final result would match", async () => {
    const invalid: PrototypeInteraction = { ...journey, steps: [
      { ...journey.steps[0], expected: { selector: "#error", text: "This checkpoint must fail" } },
      ...journey.steps.slice(1)
    ] };
    const result = await checkGeneratedPrototype(browserArtifact([invalid]));
    expect(result.passed).toBe(false);
    expect(result.issues.join(" ")).toContain("This checkpoint must fail");
    expect(result.suites.every(({ suite }) => suite.results[0]?.phase === "assertion")).toBe(true);
  }, 30_000);

  it("runs a real non-UI public-call/error contract without a browser or server obligation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "specpilot-library-journey-"));
    try {
      writeFileSync(join(directory, "engine.mjs"), 'export function calculate(value){if(!Number.isFinite(value))throw new TypeError("invalid input");return value*2}');
      writeFileSync(join(directory, "engine.test.mjs"), 'import{test}from"node:test";import assert from"node:assert/strict";import{calculate}from"./engine.mjs";test("[AC-01] input → exported call → output and error",()=>{assert.equal(calculate(3),6);assert.throws(()=>calculate("bad"),TypeError);assert.equal(calculate(4),8)});');
      const result = await runProcess(process.execPath, ["--test", "engine.test.mjs"], directory, 10_000);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("[AC-01]");
      const criteria = ["导出引擎函数，验证输入、输出与错误恢复"];
      const project = { analysis: { deliveryProfile: { capabilities: ["library"], outOfScope: ["UI", "HTTP"] } } } as Project;
      const matrix = headlessEvidenceMatrix(project, criteria);
      expect(matrix).toEqual([{ criterion: criteria[0], evidenceKinds: ["test"] }]);
      const validation: ValidationResult = { kind: "test", command: "node --test engine.test.mjs", status: "passed", evidenceScope: "implementation", output: result.stdout.split("\n"), acceptanceCriterionIds: ["AC-01"] };
      expect(verificationStatus([validation], undefined, criteria, freezeTaskAcceptanceEvidenceMatrix(criteria, matrix))).toBe("passed");
      expect(verificationStatus([{ ...validation, evidenceScope: "prototype" }], undefined, criteria, freezeTaskAcceptanceEvidenceMatrix(criteria, matrix))).toBe("gaps");
      expect(verificationStatus([validation, { ...validation, evidenceScope: "prototype", status: "failed" }], undefined, criteria, freezeTaskAcceptanceEvidenceMatrix(criteria, matrix))).toBe("passed");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
