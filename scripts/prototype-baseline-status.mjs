export function classifyPrototypeBaseline(prototype, contract, runnerError, quality) {
  if (runnerError || !prototype?.artifact?.files?.some((file) => file.path === prototype.artifact.entryPath)) return "failed";
  if (!quality || !quality.passed) return "failed";
  if (!prototype.artifact.interactions?.length || contract.failures?.length || contract.layout?.some((viewport) => viewport.overflow || viewport.brokenImages > 0)) return "failed";
  const review = prototype.artifact.visualReview;
  if (!review || review.overall !== "passed" || (review.findings || []).some((finding) => finding.severity === "blocker" || finding.severity === "high")) return "attention";
  return "passed";
}

export function classifyDeliveryBaseline(prototypeStatus, acceptanceAudit) {
  if (prototypeStatus === "failed" || !acceptanceAudit || acceptanceAudit.status !== "passed") return "failed";
  return prototypeStatus;
}

export function summarizeBaseline(items, field) {
  return {
    total: items.length,
    passed: items.filter((item) => item[field] === "passed").length,
    attention: items.filter((item) => item[field] === "attention").length,
    failed: items.filter((item) => item[field] === "failed").length
  };
}
