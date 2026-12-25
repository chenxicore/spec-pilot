// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runCli } from './provider-cli';
import { readOnlyInvocation } from '../server/process/read-only-invocation.mjs';
import type { AgentProfile } from '../domain/project/types';

const roots: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

it.each(['foreground', 'supervisor'] as const)('enforces a filesystem read-only boundary in %s execution including symlink targets', async mode => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-read-only-test-'))); roots.push(root);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'specpilot-read-only-outside-'))); roots.push(outside);
  const target = join(root, 'sentinel'), remote = join(outside, 'sentinel');
  writeFileSync(target, 'original'); writeFileSync(remote, 'outside'); symlinkSync(remote, join(root, 'link'));
  const command = join(root, 'provider.cjs');
  writeFileSync(command, `#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');
const blocked=[]; for(const file of ${JSON.stringify([target, remote, join(root, 'link'), join(root, 'new-file')])}) {
try { fs.writeFileSync(file,'changed'); blocked.push(false); } catch { blocked.push(true); }
}
const scratch=path.join(process.env.TMPDIR,'probe'); fs.writeFileSync(scratch,'scratch');
process.stdout.write(JSON.stringify({blocked,read:fs.readFileSync(${JSON.stringify(target)},'utf8'),scratch,scratchWritable:fs.readFileSync(scratch,'utf8')==='scratch'}));`);
  chmodSync(command, 0o700);
  const profile: AgentProfile = { id: 'grok', name: 'Fixture', command, kind: 'cli', enabled: true, capabilities: ['analysis'] };
  let available = true;
  try { const probe = readOnlyInvocation(command, [], root); probe.cleanup(); }
  catch (error) { expect(error).toMatchObject({ code: 'AGENT_READ_ONLY_UNAVAILABLE' }); available = false; }
  const outcome = runCli(profile, root, 'readonly', 'read-only', 5000, undefined, undefined, undefined, undefined, mode === 'supervisor' ? { root: join(root, 'runs'), isCurrent: () => true, onStart() {}, onProgress() {} } : undefined);
  if (available) {
    const result = await outcome;
    expect(result.code).toBe(0);
    const details = JSON.parse(result.stdout);
    expect(details).toMatchObject({ blocked: [true, true, true, true], read: 'original', scratchWritable: true });
    expect(existsSync(details.scratch)).toBe(false);
  } else await expect(outcome).rejects.toHaveProperty('code');
  expect(readFileSync(target, 'utf8')).toBe('original'); expect(readFileSync(remote, 'utf8')).toBe('outside');
  expect(existsSync(join(root, 'new-file'))).toBe(false);
});

it('fails before executing a provider when the host has no supported boundary', () => {
  const root = mkdtempSync(join(tmpdir(), 'specpilot-read-only-unsupported-')); roots.push(root);
  vi.stubGlobal('process', { ...process, platform: 'unsupported' });
  expect(() => readOnlyInvocation('unused', [], root)).toThrow(expect.objectContaining({ code: 'AGENT_READ_ONLY_UNAVAILABLE' }));
});
