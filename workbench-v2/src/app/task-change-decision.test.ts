import { expect, it } from "vitest";
import { taskCheckConclusion } from "./TaskChangeDecision";
const stale = { revisionId: "r", staleAt: "2026-01-01", reason: "updated" };
it("surfaces a security block even if older task checks had passed", () => {
  for (const status of ["failed", "unverified"] as const) {
    const securityReview = { status, summary: "候选文件需要复核", findings: [], fingerprint: "" };
    expect(taskCheckConclusion({status:"done", verificationStatus:"passed", securityReview})).toBe(securityReview.summary);
  }
});
it("does not equate completion, a stale pass or partial coverage with acceptance", () => {
  expect(taskCheckConclusion({status:"done"})).toContain("尚无");
  expect(taskCheckConclusion({status:"done", verificationStatus:"passed", stale})).toContain("旧结果");
  expect(taskCheckConclusion({status:"done", verificationStatus:"passed", validations:[{kind:"test",command:"test",status:"passed",output:[],stale}]})).toContain("过期");
  expect(taskCheckConclusion({status:"done", validations:[{kind:"test",command:"test",status:"passed",output:[]}]})).toContain("尚未确认");
});
it("reports current failures and skipped checks before a recorded pass", () => {
  for (const [status,text] of [["failed","未通过"],["skipped","未完成"]] as const) {
    expect(taskCheckConclusion({status:"done", verificationStatus:"passed", validations:[{kind:"test",command:"test",status,output:[]}]})).toContain(text);
  }
  expect(taskCheckConclusion({status:"done",verificationStatus:"passed"})).toBe("已验证完成。");
});
