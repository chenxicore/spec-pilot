import { ProviderRuntimeError } from './provider-runtime-error';

export function isTargetPayload(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.length > 0 && typeof value[0] === "object" && value[0] !== null && ("id" in value[0] && ("lines" in value[0] || "title" in value[0]));
  }
  const record = value as Record<string, unknown>;
  return "deliverables" in record
    || (Array.isArray(record.pages) && Array.isArray(record.checks) && typeof record.goal === "string")
    || Array.isArray(record.tasks) && record.tasks.some(task => task && typeof task === "object" && "acceptance" in task && "verify" in task)
    || "documentUpdates" in record
    || (["read", "plan", "ask"].includes(String(record.action)) && "reason" in record && ("fileIds" in record || "masterPlan" in record || "questions" in record))
    || "contractVersion" in record
    || "projectKind" in record
    || "projectName" in record
    || ("interactions" in record && Array.isArray(record.interactions))
    || "pageMap" in record
    || ("overall" in record && "checks" in record);
}

export function parseJson(text: string): unknown {
  const direct = tryJson(text.trim());
  if (direct && typeof direct === "object") {
    if (isTargetPayload(direct)) return direct;
    return findJsonValue(direct) ?? direct;
  }
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (codeBlockMatch) {
    const directCode = tryJson(codeBlockMatch[1].trim());
    if (directCode && typeof directCode === "object") {
      if (isTargetPayload(directCode)) return directCode;
      return findJsonValue(directCode) ?? directCode;
    }
  }
  const match = text.match(/\{[\s\S]*\}/);
  const embedded = match ? tryJson(match[0]) : undefined;
  if (embedded !== undefined && typeof embedded === "object" && embedded !== null) {
    if (isTargetPayload(embedded)) return embedded;
    return findJsonValue(embedded) ?? embedded;
  }
  // CLI providers may prepend diagnostics or wrap the response in text. A
  // greedy regexp is fragile when those diagnostics contain braces, so make a
  // balanced-scan pass and choose the largest valid JSON value. This
  // also handles pretty-printed objects whose opening brace is not on its own
  // line and output that contains nested JSON metadata.
  const balanced = balancedJsonCandidates(text);
  for (const candidate of balanced.sort((a, b) => (b.end - b.start) - (a.end - a.start) || b.start - a.start)) {
    const parsed = tryJson(candidate.value);
    if (parsed && typeof parsed === "object") {
      if (isTargetPayload(parsed)) return parsed;
      return findJsonValue(parsed) ?? parsed;
    }
  }
  for (const line of text.split("\n").reverse()) {
    const parsed = tryJson(line.trim());
    if (parsed && typeof parsed === "object") {
      if (isTargetPayload(parsed)) return parsed;
      const nested = findJsonValue(parsed);
      if (nested !== undefined) return nested;
      return parsed;
    }
  }
  throw new ProviderRuntimeError("AGENT_JSON_INVALID", "Agent 没有返回可解析的 JSON");
}

export function balancedJsonCandidates(text: string): Array<{ start: number; end: number; value: string }> {
  const candidates: Array<{ start: number; end: number; value: string }> = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "{" && text[start] !== "[") continue;
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') { inString = true; continue; }
      if (character === "{" || character === "[") { stack.push(character); continue; }
      if (character !== "}" && character !== "]") continue;
      const opener = stack.pop();
      if ((character === "}" && opener !== "{") || (character === "]" && opener !== "[")) break;
      if (!stack.length) {
        candidates.push({ start, end: index + 1, value: text.slice(start, index + 1) });
        break;
      }
    }
    if (stack.length && !inString) {
      candidates.push({ start, end: text.length, value: text.slice(start) });
    }
  }
  return candidates;
}

export function repairUnclosedJsonSuffix(text: string): string | undefined {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === "{" || c === "[") { stack.push(c); continue; }
    if (c === "}" && stack.length && stack[stack.length - 1] === "{") { stack.pop(); continue; }
    if (c === "]" && stack.length && stack[stack.length - 1] === "[") { stack.pop(); continue; }
  }
  if (!stack.length || inString) return undefined;
  let suffix = "";
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    suffix += stack[i] === "{" ? "}" : "]";
  }
  return suffix;
}

export function tryJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    const suffix = repairUnclosedJsonSuffix(text);
    if (suffix) {
      try {
        return JSON.parse(text + suffix) as unknown;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

export function findJsonValue(value: unknown): unknown {
  if (!value || typeof value !== "object") return undefined;
  if (isTargetPayload(value)) return value;
  const record = value as Record<string, unknown>;
  for (const key of ["result", "content", "text", "message"]) {
    if (typeof record[key] === "string") {
      const parsed = tryJson(record[key]);
      if (parsed && typeof parsed === "object") return findJsonValue(parsed) ?? parsed;
    }
  }
  for (const nested of Object.values(record)) {
    const found = findJsonValue(nested);
    if (found !== undefined) return found;
  }
  return undefined;
}
