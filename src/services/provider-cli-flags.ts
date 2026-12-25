import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isolatedProviderEnvironment } from '../server/process/execution-environment';
import type { AgentProfile } from '../domain/project/types';

const execFileAsync = promisify(execFile);
const cache = new Map<string, { expires: number; flags: string[] }>();

/** Optional flags vary between CLI releases. Failed probes are never cached. */
export async function supportedCliFlags(profile: AgentProfile, timeout: number, signal?: AbortSignal, nativeSession = false): Promise<string[]> {
  if (!profile.command || !['claude', 'antigravity', 'opencode'].includes(profile.id)) return [];
  const key = `${profile.id}:${profile.command}:${nativeSession}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.flags;
  try {
    const args = profile.id === 'antigravity' && nativeSession ? ['acp', '--help'] : profile.id === 'opencode' ? ['run', '--help'] : profile.id === 'claude' ? ['-p', '--help'] : ['--help'];
    const result = await execFileAsync(profile.command, args, { timeout: Math.max(1, Math.min(timeout, 5000)), signal, env: isolatedProviderEnvironment(), maxBuffer: 1024 * 1024 });
    const help = result.stdout + result.stderr;
    const flags = ['--include-partial-messages', '--dangerously-skip-permissions', '--session-id', '--resume', '--settings', '--stdio', '--gemini-dir', '--app-data-dir', '--sandbox'].filter(flag => help.includes(flag));
    cache.set(key, { expires: Date.now() + 60_000, flags });
    return flags;
  } catch { return []; }
}
