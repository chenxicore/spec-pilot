import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The process owner (foreground runner or supervisor) owns this private file.
// Prompts never appear in argv, and Bridge restarts do not remove live inputs.
export function preparePromptFile(args, transport) {
  if (transport?.promptFile === undefined) return { args, cleanup() {} };
  const marker = '__SPECPILOT_PRIVATE_PROMPT_FILE__';
  if (args.filter(arg => arg === marker).length !== 1) throw new Error('Invalid prompt-file invocation');
  const directory = mkdtempSync(join(tmpdir(), 'specpilot-prompt-'));
  const path = join(directory, 'prompt.txt');
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  try {
    writeFileSync(path, transport.promptFile, { mode: 0o600, flag: 'wx' });
    return { args: args.map(arg => arg === marker ? path : arg), cleanup };
  } catch (error) { cleanup(); throw error; }
}
