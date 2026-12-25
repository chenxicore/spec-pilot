import { describe, expect, it } from "vitest";
import { acceptanceCriterionCategory, acceptanceCriterionFingerprint, acceptanceCriterionRefs, buildAcceptanceEvidenceMatrix, criterionValidationKinds, freezeAcceptanceEvidenceMatrix, freezeTaskAcceptanceEvidenceMatrix, parseTaskVerificationRequirements, processCriterionPassed, requiredEvidenceKinds, requiredTaskEvidenceKinds, requiredValidationKinds, validationEvidenceKinds } from "./acceptanceCriteria";

describe("acceptance criteria evidence", () => {
  it("infers behavior from acceptance rather than build substrings or read/rollback context", () => {
    expect(requiredEvidenceKinds("运行 pnpm run build")).toEqual(["test"]);
    expect(requiredEvidenceKinds("UI 可操作")).toEqual(["test", "browser"]);
    expect(requiredEvidenceKinds("实现UI交互")).toEqual(["test", "browser"]);
    const line = "T01 工程基线｜上下文：读取原型、API、数据库与页面入口｜验收：记录工程差距｜验证：pnpm run test；pnpm run lint；pnpm run build｜回滚：恢复接口与数据库说明";
    expect(requiredEvidenceKinds(line)).toEqual(["test"]);
    expect(parseTaskVerificationRequirements([line])[0]).toMatchObject({
      command: "pnpm run test && pnpm run lint && pnpm run build",
      evidenceKinds: ["test", "build", "lint"]
    });
    expect(freezeAcceptanceEvidenceMatrix([line], [{ criterion: line, evidenceKinds: ["test", "browser", "api"] }])[0].evidenceKinds).toEqual(["test", "browser", "api"]);
    expect(requiredEvidenceKinds("T02 业务模块｜上下文：工程基线｜验收：页面按钮调用API并持久化数据库｜验证：Playwright｜回滚：恢复检查点")).toEqual(["test", "page", "browser", "api", "database"]);
    expect(requiredEvidenceKinds("T03 UI 实现｜验证：pnpm test")).toEqual(["test", "browser"]);
  });

  it("does not count prototype simulation as implementation evidence", () => {
    const validation = { kind: "test" as const, command: "playwright test", status: "passed" as const, output: ["[AC-01]"], acceptanceCriterionIds: ["AC-01"], evidenceScope: "prototype" as const };
    expect(validationEvidenceKinds(validation, "AC-01")).toEqual([]);
    expect(validationEvidenceKinds({ ...validation, evidenceScope: "implementation" }, "AC-01")).toEqual(["test", "browser"]);
  });
  it("creates stable fingerprints without conflating different criterion text", () => {
    expect(acceptanceCriterionFingerprint("  实现 API 路由  ")).toBe(acceptanceCriterionFingerprint("实现   API 路由"));
    expect(acceptanceCriterionFingerprint("实现 API 路由")).not.toBe(acceptanceCriterionFingerprint("完成最终运行验收"));
    expect(acceptanceCriterionFingerprint("实现 API 路由")).toMatch(/^[a-f0-9]{8}$/);
  });

  it("separates product requirements from execution process checks", () => {
    expect(acceptanceCriterionCategory("搜索交互测试已通过")).toBe("requirement");
    expect(acceptanceCriterionCategory("项目配置的测试和构建命令通过")).toBe("process");
    expect(acceptanceCriterionCategory("所有文件变更完成逐文件审阅")).toBe("process");
    expect(requiredValidationKinds("项目配置的测试、Lint、类型检查和构建命令通过")).toEqual(["test", "lint", "typecheck", "build"]);
    expect(requiredEvidenceKinds("实现首页按钮和响应式交互")).toEqual(["test", "page", "browser"]);
    expect(requiredEvidenceKinds("运行 Playwright 验证核心流程")).toEqual(["test", "browser"]);
    expect(requiredEvidenceKinds("完成订单 API 与数据库持久化")).toEqual(["test", "api", "database"]);
    expect(requiredEvidenceKinds("实现核心算法")).toEqual(["test"]);
    const fileInventory = "创建 src/server.js、src/db.js、public/index.html、public/app.js、test/api.test.js 和 test/e2e.spec.js。";
    expect(requiredEvidenceKinds(fileInventory)).toEqual(["test"]);
    expect(freezeAcceptanceEvidenceMatrix([fileInventory], [{ criterion: fileInventory, evidenceKinds: ["test", "browser", "api"] }])).toEqual([
      { criterion: fileInventory, evidenceKinds: ["test"] }
    ]);
    expect(requiredTaskEvidenceKinds(fileInventory, "AC-01", [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "browser", "api"] }])).toEqual(["test"]);
    expect(requiredEvidenceKinds("创建 src/api.js 和 test/api.test.js，并实现 API 路由与请求验证")).toEqual(["test", "page", "api"]);
    expect(requiredTaskEvidenceKinds("创建 src/api.js 和 test/api.test.js，并实现 API 路由与请求验证", "AC-01", [{ criterionId: "AC-01", requiredEvidenceKinds: ["test", "api"] }])).toEqual(["test", "api"]);
    expect(buildAcceptanceEvidenceMatrix(["实现核心算法"])).toEqual([{ criterion: "实现核心算法", evidenceKinds: ["test"] }]);
    expect(freezeAcceptanceEvidenceMatrix(["实现首页交互", "实现核心算法"], [{ criterion: "实现核心算法", evidenceKinds: ["test", "api"] }])).toEqual([
      { criterion: "实现首页交互", evidenceKinds: ["test", "page", "browser"] },
      { criterion: "实现核心算法", evidenceKinds: ["test", "api"] }
    ]);
    expect(freezeTaskAcceptanceEvidenceMatrix(["实现首页交互", "实现核心算法"], [{ criterion: "实现核心算法", evidenceKinds: ["test", "api"] }])).toEqual([
      { criterionId: "AC-01", requiredEvidenceKinds: ["test", "page", "browser"] },
      { criterionId: "AC-02", requiredEvidenceKinds: ["test", "api"] }
    ]);
    expect(freezeAcceptanceEvidenceMatrix(["实现接口"], [{ criterion: "实现接口", evidenceKinds: ["unknown" as never] }])).toEqual([
      { criterion: "实现接口", evidenceKinds: ["test", "api"] }
    ]);
    expect(requiredTaskEvidenceKinds("实现首页页面和交互", "AC-01", [{ criterionId: "AC-01", requiredEvidenceKinds: ["test"] }])).toEqual(["test"]);
    expect(acceptanceCriterionRefs("[task_123:AC-01] task_123:AC-01 task_456:ac-02")).toEqual(["task_123:AC-01", "task_456:AC-02"]);
  });

  it("ignores failed and stale validation evidence", () => {
    const task = { validations: [
      { kind: "test" as const, command: "test", status: "passed" as const, output: [], acceptanceCriterionIds: ["AC-01"] },
      { kind: "build" as const, command: "build", status: "failed" as const, output: [], acceptanceCriterionIds: ["AC-01"] },
      { kind: "lint" as const, command: "lint", status: "passed" as const, output: [], acceptanceCriterionIds: ["AC-01"], stale: { staleAt: "now", reason: "old", revisionId: "revision_old" } }
    ] };
    expect(criterionValidationKinds(task, "AC-01")).toEqual(["test"]);
  });

  it("extracts typed verification requirements without inventing missing commands", () => {
    const lines = [
      "T01 页面与搜索｜上下文：读取当前原型｜验收：页面可搜索｜验证：pnpm test --filter search；浏览器检查桌面与手机｜回滚：恢复本任务变更",
      "T02 API 联调｜上下文：读取接口方案｜验收：接口返回结果｜验证：待定位具体命令｜回滚：恢复本任务变更",
      "T03 领域库｜上下文：读取技术方案｜验收：可被其他程序导入调用｜回滚：恢复本任务变更"
    ];
    expect(parseTaskVerificationRequirements(lines)).toEqual([
      { taskIndex: 0, instruction: "pnpm test --filter search；浏览器检查桌面与手机", command: "pnpm test --filter search", checks: ["浏览器检查桌面与手机"], evidenceKinds: ["test", "page", "browser"], status: "specified" },
      { taskIndex: 1, instruction: "待定位具体命令", evidenceKinds: ["test", "api"], status: "missing" },
      { taskIndex: 2, instruction: "", evidenceKinds: ["test"], status: "missing" }
    ]);
    expect(parseTaskVerificationRequirements(["T04 页面｜验证：pnpm test --filter ui 或浏览器检查手机视口"])[0]).toEqual({ taskIndex: 0, instruction: "pnpm test --filter ui 或浏览器检查手机视口", command: "pnpm test --filter ui", checks: ["浏览器检查手机视口"], evidenceKinds: ["test", "page", "browser"], status: "specified" });
  });

  it("keeps typed validation evidence scoped to its acceptance criterion", () => {
    const validation = { kind: "test" as const, command: "npm test", status: "passed" as const, output: [], acceptanceCriterionIds: ["AC-01"], acceptanceEvidence: [{ criterionId: "AC-01", evidenceKinds: ["api" as const, "database" as const] }] };
    expect(validationEvidenceKinds(validation, "AC-01")).toEqual(["test", "api", "database"]);
    expect(validationEvidenceKinds(validation, "AC-02")).toEqual([]);
  });

  it.each(["及", "以及", "并且", "、", "，", "；", ";", " && ", "\n"])("preserves every command separated by %j", (separator) => {
    const instruction = ["node --test", "node --check src/index.js", "node --check src/error.js"].join(separator);
    const line = `T01 库入口｜验收：可被导入；无构建｜验证：${instruction}｜回滚：恢复入口`;
    expect(parseTaskVerificationRequirements([line], [{ criterion: line, evidenceKinds: ["test"] }], ["library"])[0]).toMatchObject({
      command: "node --test && node --check src/index.js && node --check src/error.js", evidenceKinds: ["test", "typecheck"], status: "specified"
    });
  });

  it("keeps quoted punctuation and Chinese command-like text inside a real argument", () => {
    const command = `node -e "console.log('a, b；c、d及node --test')"`;
    const line = `T01 工具｜验证：${command}；node --check src/index.js`;
    expect(parseTaskVerificationRequirements([line])[0].command).toBe(`${command} && node --check src/index.js`);
  });

  it("extracts commands from a Chinese verification prefix", () => {
    const line = "T01 Library｜验证：执行 node --test 与 node --check src/index.js｜回滚：恢复工作区";
    expect(parseTaskVerificationRequirements([line], undefined, ["library"])[0]).toMatchObject({
      command: "node --test && node --check src/index.js",
      evidenceKinds: ["test", "typecheck"],
      status: "specified"
    });
  });

  it.each(['node --test 或 npm test', 'node --test || true', 'node -e "unfinished'])('keeps ambiguous instructions pending rather than executing %j', (instruction) => {
    expect(parseTaskVerificationRequirements([`T01 工具｜验证：${instruction}`])[0]).toMatchObject({ status: "missing" });
    expect(parseTaskVerificationRequirements([`T01 工具｜验证：${instruction}`])[0].command).toBeUndefined();
  });

  it("filters non-UI evidence by capability without removing real UI or HTTP requirements", () => {
    const line = "T01 工程入口｜上下文：已有页面文档｜验收：库调用正确，无构建任务｜验证：node --test；构建不适用｜回滚：保留API文档";
    const matrix = [{ criterion: line, evidenceKinds: ["test" as const] }];
    expect(parseTaskVerificationRequirements([line], matrix, ["library"])[0].evidenceKinds).toEqual(["test"]);
    const ui = "T01 页面｜验证：运行浏览器与API检查";
    expect(parseTaskVerificationRequirements([ui], undefined, ["ui", "http-api"])[0].evidenceKinds).toEqual(expect.arrayContaining(["test", "page", "browser", "api"]));
    expect(parseTaskVerificationRequirements([ui], undefined, ["library"])[0].evidenceKinds).toEqual(["test"]);
  });

  it("requires every named command and completed file review for process evidence", () => {
    const task = { status: "done" as const, changes: [{ path: "src/app.ts", type: "modified" as const, binary: false, diff: "+change", review: "accepted" as const }], validations: [] };
    expect(processCriterionPassed(task, "项目配置的测试和构建命令通过", ["test"])).toBe(false);
    expect(processCriterionPassed(task, "项目配置的测试和构建命令通过", ["test", "build"])).toBe(true);
    expect(processCriterionPassed(task, "所有文件变更完成逐文件审阅", [])).toBe(true);
    expect(processCriterionPassed({ ...task, changes: undefined }, "所有文件变更完成逐文件审阅", [])).toBe(true);
    expect(processCriterionPassed({ ...task, status: "awaiting-review", changes: undefined }, "所有文件变更完成逐文件审阅", [])).toBe(false);
    expect(processCriterionPassed({ ...task, changes: [{ ...task.changes[0], review: "pending" }] }, "所有文件变更完成逐文件审阅", [])).toBe(false);
  });
});
