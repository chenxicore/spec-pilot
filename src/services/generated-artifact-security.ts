import { reviewCodeSecurityFiles } from "../server/code-security-review";
import { ProviderRuntimeError } from "./provider-runtime-error";

/** Use only reviewer-authored diagnostics, since generated source can contain credentials. */
export function requireGeneratedArtifactSecurity(
  files: Parameters<typeof reviewCodeSecurityFiles>[0],
  previousFiles?: Parameters<typeof reviewCodeSecurityFiles>[1]
) {
  const review = reviewCodeSecurityFiles(files, previousFiles);
  if (review.status === "passed") return;
  const details = review.findings.slice(0, 12).map(finding => {
    const location = finding.line ? `${finding.path}:${finding.line}` : finding.path;
    return `${location} · ${finding.rule} · ${finding.message}`;
  });
  const code = review.status === "failed" ? "GENERATED_CODE_SECURITY_FAILED" : "GENERATED_CODE_SECURITY_UNVERIFIED";
  throw new ProviderRuntimeError(code, [review.summary, ...details].join("\n"));
}
