export type InvocableSkillMeta = {
  id: string;
  name?: string;
  description: string;
  source: "built-in" | "user";
  kind?: "stage" | "specialist";
  enabled?: boolean;
  requiredForCoding?: boolean;
};

export type StagedSkillEntry = {
  id: string;
  description: string;
  path: string;
  referencesPath?: string;
};

export type ActiveSlashTrigger = {
  start: number;
  end: number;
  trigger: "/" | "$";
  query: string;
};

const MENTION_TOKEN_PATTERN =
  /(^|\s)([/$])([a-zA-Z0-9][a-zA-Z0-9_-]*)(?=$|\s|[，。、：；！？,.;:!?)\]])/g;

export function isUserInvocableSkill(skill: InvocableSkillMeta): boolean {
  if (skill.kind === "stage" || skill.requiredForCoding) return false;
  return skill.source === "built-in" || skill.enabled !== false;
}

function scoreField(value: string, query: string, exact: number, prefix: number, boundary: number, contains: number): number | null {
  if (!value) return null;
  if (value === query) return exact;
  if (value.startsWith(query)) return prefix;
  if (value.split(/[-_/\s·]+/).some((part) => part.startsWith(query))) return boundary;
  if (value.includes(query)) return contains;
  return null;
}

export function searchInvocableSkills<T extends InvocableSkillMeta>(
  skills: readonly T[],
  rawQuery: string,
  limit = 8,
): { items: T[]; total: number } {
  const seen = new Set<string>();
  const available = skills.filter((skill) => {
    if (!isUserInvocableSkill(skill)) return false;
    const key = skill.id.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const query = rawQuery.trim().replace(/^[/$\s]+/, "").toLowerCase();
  if (!query) {
    const sorted = available.slice().sort((a, b) => Number(b.source === "user") - Number(a.source === "user") || a.id.localeCompare(b.id));
    return { items: sorted.slice(0, Math.max(0, limit)), total: sorted.length };
  }
  const scored: Array<{ item: T; score: number }> = [];
  for (const skill of available) {
    const sourceLabel = skill.source === "built-in" ? "官方内置 built-in" : "我的自定义 user";
    const candidates = [
      scoreField(skill.id.toLowerCase(), query, 0, 2, 4, 8),
      scoreField((skill.name || "").toLowerCase(), query, 1, 3, 5, 9),
      scoreField(skill.description.toLowerCase(), query, 20, 22, 24, 28),
      scoreField(sourceLabel.toLowerCase(), query, 40, 42, 44, 48),
    ].filter((score): score is number => score !== null);
    if (!candidates.length) continue;
    scored.push({ item: skill, score: Math.min(...candidates) });
  }
  scored.sort((a, b) => a.score - b.score || Number(b.item.source === "user") - Number(a.item.source === "user") || a.item.id.localeCompare(b.item.id));
  return { items: scored.slice(0, Math.max(0, limit)).map((entry) => entry.item), total: scored.length };
}

export function findActiveSlashTrigger(value: string, cursorIndex: number): ActiveSlashTrigger | null {
  if (cursorIndex < 0 || cursorIndex > value.length) return null;
  const before = value.slice(0, cursorIndex);
  const match = before.match(/(^|\s)([/$])([a-zA-Z0-9_-]*)$/);
  if (!match) return null;
  const start = before.length - match[2].length - match[3].length;
  return { start, end: cursorIndex, trigger: match[2] as "/" | "$", query: match[3] };
}

export function insertSkillMention(value: string, skillId: string, trigger?: ActiveSlashTrigger | null, cursorIndex?: number) {
  const token = `/${skillId} `;
  if (trigger) {
    const prefix = value.slice(0, trigger.start);
    const suffix = value.slice(trigger.end).replace(/^\s+/, "");
    const nextValue = `${prefix}${token}${suffix}`;
    return { value: nextValue, cursor: prefix.length + token.length };
  }
  const pos = cursorIndex !== undefined && cursorIndex >= 0 && cursorIndex <= value.length ? cursorIndex : value.length;
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const spacer = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const nextAfter = after.replace(/^\s+/, "");
  const nextValue = `${before}${spacer}${token}${nextAfter}`;
  return { value: nextValue, cursor: before.length + spacer.length + token.length };
}

export function extractMentionedSkillIds(message: string, knownSkillIds: Iterable<string>): string[] {
  const lookup = new Map<string, string>();
  for (const id of knownSkillIds) lookup.set(id.toLowerCase(), id);
  const seen = new Set<string>();
  const mentioned: string[] = [];
  for (const match of message.matchAll(MENTION_TOKEN_PATTERN)) {
    const canonical = lookup.get((match[3] || "").toLowerCase());
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    mentioned.push(canonical);
  }
  return mentioned;
}

export function sanitizeHistorySkillMentions(text: string, knownSkillIds: Iterable<string>): string {
  const lookup = new Map<string, string>();
  for (const id of knownSkillIds) lookup.set(id.toLowerCase(), id);
  return text.replace(MENTION_TOKEN_PATTERN, (full, leading: string, _sigil: string, rawId: string) => {
    const canonical = lookup.get(rawId.toLowerCase());
    return canonical ? `${leading}[历史提及技能: ${canonical}]` : full;
  });
}

export function planPerTurnSkillDispatch<T extends { id: string }>(
  message: string,
  availableSkills: readonly T[],
  providerId?: string,
): { invokedSkills: T[]; userPromptText: string } {
  const byId = new Map(availableSkills.map((skill) => [skill.id, skill]));
  const invokedIds = extractMentionedSkillIds(message, byId.keys());
  const invokedSkills = invokedIds.map((id) => byId.get(id)!).filter(Boolean);
  if (invokedSkills.length === 0 || providerId !== "claude") {
    return { invokedSkills, userPromptText: message };
  }
  // Claude CLI treats leading /name tokens as native ~/.claude commands; rewrite
  // SpecPilot skill mentions cleanly while passing authoritative SKILL.md paths.
  const invokedSet = new Set(invokedIds.map((id) => id.toLowerCase()));
  const userPromptText = message.replace(MENTION_TOKEN_PATTERN, (full, leading: string, _sigil: string, rawId: string) => {
    const key = rawId.toLowerCase();
    return invokedSet.has(key) ? `${leading}「技能 ${byId.get(rawId)?.id || invokedIds.find((id) => id.toLowerCase() === key) || rawId}」` : full;
  });
  return { invokedSkills, userPromptText };
}
