import type { ProjectRevision } from "../domain/project/types";
import { containsCredentialMarker } from "../server/process/credential-markers.mjs";
import { localContextPathPolicy } from "./conversation-file-context";

/** Recheck saved evidence created before the current credential rules. */
export function publicWorkspaceRevision(revision: ProjectRevision, secrets: readonly string[] = []): ProjectRevision {
  const evidence = revision.workspaceTurn;
  if (!evidence) return revision;
  const allowed = (path: string) => !localContextPathPolicy.sensitive(path) && !containsCredentialMarker(path, secrets);
  const acceptance = evidence.acceptance && containsCredentialMarker(JSON.stringify(evidence.acceptance), secrets)
    ? { version: evidence.acceptance.version, checkedAt: evidence.acceptance.checkedAt, status: "unverified" as const, results: [] }
    : evidence.acceptance;
  let withheld = false;
  const files = (evidence.files ?? []).flatMap(file => {
    if (!allowed(file.path)) {
      withheld = true;
      return [];
    }
    if (!containsCredentialMarker(file.diff, secrets)) return [file];
    withheld = true;
    return [{ ...file, diff: "差异待检查" }];
  });
  const documents = (evidence.documents ?? []).filter(allowed);
  const previews = (evidence.previews ?? []).filter(preview => allowed(preview.path));
  if (acceptance === evidence.acceptance && !withheld && documents.length === evidence.documents?.length && previews.length === evidence.previews?.length) return revision;
  return { ...revision, workspaceTurn: {
    ...evidence,
    acceptance,
    security: withheld ? "failed" : evidence.security,
    files,
    documents: withheld ? [] : documents,
    previews: withheld ? [] : previews,
  } };
}
