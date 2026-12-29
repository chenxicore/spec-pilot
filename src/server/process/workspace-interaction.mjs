import { redactAgentCallText } from './agent-call-records.mjs';
import { containsCredentialMarker, containsCredentialValue } from './credential-markers.mjs';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
/** Reject rather than display credential-bearing interactions. Inspect decoded strings too. */
export function interactionSafe(value, secrets = [], maxChars = 32_000) {
  return checkPayload(value, secrets, maxChars, true);
}
// Frozen source is not a log. Keep the size, control-character and nested JSON
// checks, without treating every conservative log substitution as a credential.
export function referenceSafe(value, secrets, maxChars) {
  return checkPayload(value, secrets, maxChars, false);
}
function checkPayload(value, secrets, maxChars, interaction) {
  const unsafe = text => containsCredentialMarker(text, secrets) ||
    (interaction && redactAgentCallText(text, secrets) !== text);
  try {
    const raw = JSON.stringify(value);
    if (!raw || raw.length > maxChars || containsCredentialValue(value, secrets) || (interaction && redactAgentCallText(raw, secrets) !== raw)) return false;
    const scan = (item, depth = 0) => {
      if (depth > 16) return false;
      if (typeof item === 'string') {
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(item) || unsafe(item)) return false;
        let decoded;
        try { decoded = JSON.parse(item); } catch { return true; }
        if (decoded !== item) return !containsCredentialValue(decoded, secrets) && scan(decoded, depth + 1);
        return true;
      }
      return !item || typeof item !== 'object' || Object.entries(item).every(([key, entry]) => scan(key, depth + 1) && scan(entry, depth + 1));
    };
    return scan(value);
  } catch { return false; }
}
export function normalizeQuestions(value) {
  if (!Array.isArray(value) || !value.length || value.length > 8) return;
  const questions = [];
  for (const q of value) {
    if (!object(q) || !id(q.id) || !text(q.header, 160) || !text(q.question, 2000) ||
        q.isSecret !== undefined && q.isSecret !== false || q.multiSelect !== undefined && typeof q.multiSelect !== 'boolean' || q.isOther !== undefined && typeof q.isOther !== 'boolean' ||
        q.options != null && (!Array.isArray(q.options) || q.options.length > 8)) return;
    const options = q.options || [];
    if (!options.every(o => object(o) && text(o.label, 240) && typeof o.description === 'string' && o.description.length <= 1000) || new Set(options.map(o => o.label)).size !== options.length) return;
    questions.push({ id: q.id, header: q.header, question: q.question, isOther: q.isOther === true, ...(q.multiSelect === true ? { multiSelect: true } : {}), options: options.map(({label, description}) => ({label, description})) });
  }
  return new Set(questions.map(q => q.id)).size === questions.length && interactionSafe(questions) ? questions : undefined;
}
export function validQuestionAnswers(questions, answers, secrets = []) {
  if (!object(answers) || !interactionSafe(answers, secrets) || Object.keys(answers).length !== questions.length) return false;
  return questions.every(q => {
    const a = Object.hasOwn(answers, q.id) && answers[q.id];
    return object(a) && Object.keys(a).length === 1 && Array.isArray(a.answers) && a.answers.length > 0 && a.answers.length <= (q.multiSelect ? 8 : 1) && new Set(a.answers).size === a.answers.length &&
      a.answers.every(value => text(value, 2000) && (!q.options.length || q.isOther || q.options.some(o => o.label === value)));
  });
}
