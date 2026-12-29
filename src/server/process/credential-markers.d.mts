export const providerCredentialPattern: RegExp;
export const credentialAssignmentPattern: RegExp;
export function redactCredentialFields(text: string): string;
export function containsCredentialMarker(text: string, secrets?: readonly string[]): boolean;
export function containsCredentialValue(value: unknown, secrets?: readonly string[]): boolean;
