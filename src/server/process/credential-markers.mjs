export const providerCredentialPattern = /\b(?:sk_live_[A-Za-z0-9]{24,}|gh[pousr]_[A-Za-z0-9]{36,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})(?![\w-])/g;
export const credentialAssignmentPattern = /(?:^|[^\w-])["']?(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|token)["']?[ \t]*[:=][ \t]*(?:["'](?!YOUR_|EXAMPLE|REPLACE_|PLACEHOLDER)[A-Za-z0-9_+/=-]{16,}["']|(?!YOUR_|EXAMPLE|REPLACE_|PLACEHOLDER)[A-Za-z0-9_+/=-]{16,}(?=[ \t\r\n;,}]|$))/gim;
export const privateKeyMarker = /-----(?:BEGIN|END) (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/;

export function containsCredentialMarker(text, secrets = []) {
  return privateKeyMarker.test(text) || text.search(providerCredentialPattern) >= 0
    || text.search(credentialAssignmentPattern) >= 0
    || secrets.some(secret => typeof secret === 'string' && secret.length >= 4 && text.includes(secret));
}

/** Inspect decoded JSON fields too: escaped quotes can conceal assignments in a serialized string. */
export function containsCredentialValue(value, secrets = []) {
  if (typeof value === 'string') return containsCredentialMarker(value, secrets);
  if (!value || typeof value !== 'object') return false;
  return containsCredentialMarker(JSON.stringify(value), secrets)
    || Object.values(value).some(item => containsCredentialValue(item, secrets));
}
