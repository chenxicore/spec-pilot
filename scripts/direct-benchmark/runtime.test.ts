// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { isolatedCommand } from './runtime.mts';
import { cliArgs } from '../../src/services/provider-adapters';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
describe.skipIf(process.platform !== 'darwin')('native benchmark tool scope', () => {
  function invoke(denyNativeMcp: boolean, nativeAuto = true, resume = false) {
    const root = mkdtempSync(join(tmpdir(), 'benchmark-argv-'));
    roots.push(root);
    const command = join(root, 'argv');
    writeFileSync(command, '#!/bin/bash\nprintf "%s\\0" "$@"\n', { mode: 0o700 });
    const wrapper = isolatedCommand({ root, workspace: root, protectedPaths: [], command,
      name: 'wrapper', nativeAuto, nativeSandbox: !nativeAuto, denyNativeMcp });
    const args = nativeAuto
      ? cliArgs('antigravity', root, 'literal $() and spaces', 'workspace-write', undefined, undefined, [], resume ? 'original-session' : undefined, ['--dangerously-skip-permissions'])
      : ['literal $() and spaces'];
    return execFileSync(wrapper, args).toString().split('\0').filter(Boolean);
  }
  it('applies documented session-only deny without changing the prompt or sandbox', () => {
    const args = invoke(true);
    expect(args).toContain('--dangerously-skip-permissions');
    expect(args).toContain('--new-project');
    expect(args.filter(arg => arg === '--dangerously-skip-permissions')).toHaveLength(1);
    expect(args.filter(arg => arg === '--new-project')).toHaveLength(1);
    expect(args).not.toContain('--mode');
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({ permissions: { deny: ['mcp(*)'] } });
  });
  it('keeps resumed identity and never creates another project for recovery', () => {
    const args = invoke(true, true, true);
    expect(args).not.toContain('--new-project');
    expect(args[args.indexOf('--conversation') + 1]).toBe('original-session');
  });
  it('only adds explicit experiment MCP scope and leaves other providers unchanged', () => {
    expect(invoke(false)).not.toContain('--settings');
    expect(invoke(true, false)).toEqual(['literal $() and spaces']);
  });
});
