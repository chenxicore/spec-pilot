import { containsCredentialMarker } from "../server/process/credential-markers.mjs";
import type { Project, ProjectRevision } from "../domain/project/types";
import { sanitizeHistorySkillMentions } from "./skill-mention-dispatch";

const mark = "〔中段已截断〕";
function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const head = Math.floor((limit - mark.length) / 2);
  return text.slice(0, head) + mark + text.slice(-(limit - mark.length - head));
}

// Redact whole historical clauses, not substrings in a new requirement or path.
export function historyTextFilter(project: Project, applicableIds: readonly string[], skills: readonly string[], secrets: readonly string[] = []) {
  const visible = new Set(applicableIds);
  const phrases = (d: NonNullable<Project["memory"]>["decisions"][number]) => [d.source.quote, d.text, d.reason, d.revocationSource?.quote];
  const decisions = project.memory?.decisions ?? [];
  const obsolete = new Set(decisions.filter(d => d.status !== "active" || !visible.has(d.id)).flatMap(phrases));
  for (const d of decisions.filter(d => d.status === "active" && visible.has(d.id))) for (const phrase of phrases(d)) obsolete.delete(phrase);
  return (value: string) => {
    if (containsCredentialMarker(value, secrets)) return "〔已隐藏含凭据的历史内容〕";
    const redact = (part: string) => obsolete.has(part.trim()) ? "〔以当前项目决定为准〕" : part;
    if (obsolete.has(value.trim())) return redact(value);
    return sanitizeHistorySkillMentions(value.split(/([，。！？；：、,!?;:\n]+)/u).map(redact).join(""), skills);
  };
}

// Do not replay withdrawn wording as an instruction. Old records have no reliable
// revocation time; keep that unknown rather than using their creation timestamp.
export function decisionBoundaries(project: Project, secrets: readonly string[]) {
  return (project.memory?.decisions ?? []).filter(d => d.status !== "active").map(d => ({
    id: d.id, status: d.status, scope: d.scope, sourceId: d.source.id, invalidatedAt: d.invalidatedAt ?? null,
    ...(d.replacedBy ? { replacedBy: d.replacedBy } : {})
  })).filter(item => !containsCredentialMarker(JSON.stringify(item), secrets));
}

// A legacy reply has no list of the decisions it saw. Keep its factual file
// evidence, but omit free text if a now-inapplicable decision was in effect.
export function replyAppliesToContext(project: Project, applicableIds: ReadonlySet<string>) {
  const hidden = (project.memory?.decisions ?? []).filter(d => !applicableIds.has(d.id));
  return (revision: ProjectRevision) => {
    const run = revision.conversationRun;
    const source = run?.id ?? revision.id;
    if (hidden.some(d => d.source.id === source)) return false;
    if (run?.memory) return run.memory.decisions.every(d => applicableIds.has(d.id));
    const time = run?.startedAt ?? Date.parse(revision.createdAt);
    return !hidden.some(d => {
      const from = Date.parse(d.createdAt);
      const until = Date.parse(d.invalidatedAt ?? "");
      return !(time < from || time > until);
    });
  };
}

export function workspaceContextHandoff(history: readonly ProjectRevision[], anchorId: string | undefined,
  filter: (text: string) => string, afterDelete?: string, includeReply?: (revision: ProjectRevision) => boolean) {
  const anchor = anchorId ? history.findIndex(r => r.id === anchorId) : -1;
  const eligible = (anchor < 0 ? history : history.slice(0, anchor)).filter(r =>
    !r.workspaceTurn?.reverted && !r.workspaceTurn?.incomplete &&
    (!afterDelete || (r.conversationRun?.startedAt ?? Date.parse(r.createdAt)) > Date.parse(afterDelete)));
  const turns = [];
  let remaining = 10000;
  for (const revision of eligible) {
    let entry = {
      sourceId: clip(filter(revision.conversationRun?.id ?? revision.id), 80),
      provider: revision.source?.providerId && clip(filter(revision.source.providerId), 80),
      createdAt: clip(filter(revision.createdAt), 40),
      request: clip(filter(revision.request), 1200),
      // Assistant summaries may paraphrase a decision. Its evidence IDs give
      // us a deterministic boundary without guessing the meaning of prose.
      reply: includeReply && !includeReply(revision)
        ? "〔此回复引用的决定已失效或不适用于当前范围〕" : clip(filter(revision.reply ?? ""), 1600),
      ...(revision.steeringMessages?.length ? { guidance: revision.steeringMessages.slice(-3).map(text => clip(filter(text), 300)) } : {}),
      files: revision.workspaceTurn?.security === "passed"
        ? (revision.workspaceTurn.files ?? []).slice(0, 8).map(file => clip(filter(file.path), 240)) : []
    };
    // JSON escaping can expand an otherwise bounded entry by up to 6x.
    if (!turns.length && JSON.stringify(entry).length + 1 > remaining) {
      entry = { sourceId: entry.sourceId, createdAt: entry.createdAt, provider: entry.provider, request: clip(entry.request, 500),
        reply: clip(entry.reply, 900), files: [] };
    }
    const size = JSON.stringify(entry).length + 1;
    if (size > remaining) break;
    turns.push(entry);
    remaining -= size;
  }
  return { strategy: anchor >= 0 ? "delta_since_last_turn" : "recent_history", omitted: eligible.length - turns.length, turns: turns.reverse() };
}
