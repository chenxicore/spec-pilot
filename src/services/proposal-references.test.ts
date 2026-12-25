// @vitest-environment node
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { proposalReferences, stageCodexProposalReferences } from "./proposal-references";

const roots: string[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "specpilot-select-")); roots.push(root); return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const inspect = (message: string) => proposalReferences({ message, signal: AbortSignal.timeout(5000) });

it("selects a named module, its guide and bounded in-scope links instead of sibling projects", async () => {
  const root = await directory();
  for (const module of ["payments", "pay"]) await mkdir(join(root, module));
  await writeFile(join(root, "README.md"), "[contract](payments/contract.md) [other](pay/internal.md) [secret](payments/.env)");
  await writeFile(join(root, "payments", "README.md"), "Payment entry. PRIVATE_MARKER");
  await writeFile(join(root, "payments", "contract.md"), "cost contract");
  await writeFile(join(root, "payments", ".env"), "sensitive");
  await writeFile(join(root, "pay", "internal.md"), "wrong sibling");
  await symlink(join(root, "pay", "internal.md"), join(root, "payments", "alias.md"));
  for (let n=0; n<20; n++) await writeFile(join(root, "payments", `sample-${n}.txt`), "evidence ".repeat(2000));
  const result = await inspect(`Plan payments in ${root}`);
  const data = JSON.stringify(result);
  expect(data).toContain("cost contract"); expect(result?.files.map(f => f.name)).toContain("payments/README.md");
  expect(result?.files.map(f => f.name).join(" ")).not.toMatch(/pay\/internal|\.env|alias/);
  expect(data).not.toContain("wrong sibling");
  expect(result!.unreadFiles).toBeGreaterThan(15);
  const workspace = await directory();
  const index = await stageCodexProposalReferences(result, workspace, ["PRIVATE_MARKER"]);
  const entry = index!.files.find(f => f.name === "payments/README.md")!;
  expect(JSON.stringify(index)).not.toMatch(/PRIVATE_MARKER|Payment entry|cost contract/);
  expect("snapshot" in entry && await readFile(join(workspace, entry.snapshot), "utf8")).toBe("Payment entry. [已脱敏]");
  expect(await readdir(workspace)).not.toContain("README.md");
});

it("keeps a specifically requested long file, but never fills an ambiguous directory with arbitrary siblings", async () => {
  const root = await directory();
  for (const name of ["alpha","beta"]) {
    await mkdir(join(root,name)); await writeFile(join(root,name,"notes.md"), "sample".repeat(1400) + "TAIL_FACT");
  }
  expect((await inspect(`参考 ${root} 制定方案`))?.files).toEqual([]);
  const direct = await inspect(`参考 ${join(root,"beta","notes.md")} 制定方案`);
  expect(direct?.files[0].content).toContain("TAIL_FACT");
  expect(direct?.files[0].truncated).toBe(false);
  expect(await inspect("设计一个去重工具")).toBeUndefined();
});

it("reads requirements and detailed design for a prototype even without a guide", async () => {
  const root = await directory();
  await mkdir(join(root, "docs"));
  for (const name of ["requirements", "detailed-design", "meeting"])
    await writeFile(join(root, "docs", name + ".md"), name + " content");
  const result = await proposalReferences({ message: root + " 根据项目内容生成一下原型图", prototype: true, signal: AbortSignal.timeout(5000) });
  expect(result?.files.map(item => item.content).sort()).toEqual(["detailed-design content", "requirements content"]);
});
