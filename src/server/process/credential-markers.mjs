export const providerCredentialPattern = /\b(?:sk_live_[A-Za-z0-9]{24,}|gh[pousr]_[A-Za-z0-9]{36,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})(?![\w-])/g;
export const privateKeyMarker = /-----(?:BEGIN|END) (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/;

// File withholding needs evidence of a value. A key name or JS expression alone is not one.
// Keep the field boundary and operator identical for the broader in-place log scrubber.
const field = String.raw`["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|passwd|token|secret|cookie|set-cookie)["']?`;
const assignment = String.raw`(?:^[+-]?|[^\w-])${field}\s*(?::|=(?![=>]))\s*`;
const placeholder = String.raw`(?:YOUR_|EXAMPLE(?:_|\b)|REPLACE_|PLACEHOLDER|<[^>\r\n]*>|\$\{|\[已脱敏\])`;
const literal = String.raw`(?!"${placeholder}|'${placeholder}|\x60${placeholder})(?:"(?:\\.|[^"\\\r\n])+"|'(?:\\.|[^'\\\r\n])+'|\x60(?:\\.|[^\x60\\\r\n])+\x60)`;
// Bare config entries (including diff lines) and opaque values, not property accesses,
// function calls, TS types, or identifier references in source.
const bare = String.raw`(?!${placeholder}|(?:true|false|null|undefined|string|number|boolean|token)\b)`;
const opaque = String.raw`(?:\d{6,}|(?=[\w+/=-]*[0-9+/=-])[\w+/=-]{16,})(?=[\s"'\x60;,}<]|$)`;
// Compact KEY=value and standalone long config values are also valid without quotes.
const configLine = String.raw`(?:^[+-]?|>)[ \t]*(?:export[ \t]+)?${field}(?:=(?![=>])${bare}[\w+/=-]+|[ \t]*:[ \t]*${bare}[\w+/=-]{16,})[ \t]*(?=$|<)`;
export const credentialAssignmentPattern = new RegExp(
  String.raw`${assignment}(?:${literal}|${bare}${opaque})|${configLine}`, 'gim');
const tokenPattern = /\b(?:eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|(?:sk|rk|pk)-[\w-]{12,})\b/g;
const urlPattern = /(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const queryPattern = /((?<!\\)[?&](?:key|api[-_]?key|token|signature|sig)=)(?!\[已脱敏\]|\$\{|<)[^\s&"']+/gi;
const authWord = String.raw`(?:token|auth|authentication|authorization|credentials?|scheme)(?=[\s"',;<]|$)`;
const authPattern = new RegExp(String.raw`(?:\bauthorization["']?[ \t]*:[ \t]*["']?|^[+-]?[ \t]*)(?:Bearer|Basic)[ \t]+(?!${authWord}|${placeholder})[\w.~+/-]+=*(?=[\s"',;<]|$)`, 'gim');

const logAuth = new RegExp(String.raw`\b(Bearer|Basic)[ \t]+(?!${authWord})[^\s"',;]+`, 'gi');
const logField = new RegExp(String.raw`(${assignment})("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|[^\s,;}]+)`, 'gim');
export function redactCredentialFields(text) {
  return text
    .replace(logAuth, '$1 [已脱敏]')
    .replace(logField, '$1[已脱敏]')
    .replace(queryPattern, '$1[已脱敏]')
    .replace(urlPattern, '$1[已脱敏]@')
    .replace(tokenPattern, '[已脱敏]');
}

export function containsCredentialMarker(text, secrets = []) {
  return privateKeyMarker.test(text) || text.search(providerCredentialPattern) >= 0
    || text.search(tokenPattern) >= 0 || text.search(urlPattern) >= 0 || text.search(queryPattern) >= 0
    || text.search(authPattern) >= 0 || text.search(credentialAssignmentPattern) >= 0
    || secrets.some(secret => typeof secret === 'string' && secret.length >= 4 && text.includes(secret));
}

/** Inspect decoded JSON fields too: escaped quotes can conceal assignments in a serialized string. */
export function containsCredentialValue(value, secrets = []) {
  if (typeof value === 'string') return containsCredentialMarker(value, secrets);
  if (!value || typeof value !== 'object') return false;
  return containsCredentialMarker(JSON.stringify(value), secrets)
    || Object.values(value).some(item => containsCredentialValue(item, secrets));
}
