// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { executionSandboxStatus, sandboxedInvocation } from './execution-sandbox';

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

it('enforces real workspace writes while blocking direct and symlink writes outside it', context => {
  const status = executionSandboxStatus('required');
  if (!status.available) { context.skip(`OS sandbox unavailable: ${status.detail}`); return; }
  // Stay outside globally allowed /tmp: otherwise an escaping write could pass.
  const parent = join(process.cwd(), '.specpilot');
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, 'sandbox-boundary-test-')));
  roots.push(root);
  const workspace = join(root, 'workspace');
  const temporary = join(root, 'temporary');
  const outside = join(root, 'outside');
  for (const directory of [workspace, temporary, outside]) mkdirSync(directory);
  const alias = join(root, 'workspace-alias');
  symlinkSync(workspace, alias, 'dir');
  symlinkSync(outside, join(workspace, 'escape'), 'dir');
  writeFileSync(join(outside, 'sentinel'), 'unchanged');
  vi.stubEnv('TMPDIR', temporary);
  const script = `
    const fs = require('node:fs');
    const [workspace, temporary, outside] = process.argv.slice(1);
    const write = path => { try { fs.writeFileSync(path, 'changed'); return true; } catch { return false; } };
    process.stdout.write(JSON.stringify({
      workspace: write(workspace + '/allowed'), temporary: write(temporary + '/allowed'),
      privateScratch: write(process.env.TMPDIR + '/allowed'),
      outside: write(outside + '/sentinel'), symlink: write(workspace + '/escape/sentinel')
    }));
  `;
  const invocation = sandboxedInvocation(process.execPath, ['-e', script, alias, temporary, outside], alias, 'required');
  try {
    const result = JSON.parse(execFileSync(invocation.command, invocation.args, { cwd: alias, env: invocation.env, encoding: 'utf8', timeout: 10000 }));
    expect(result).toEqual({ workspace: true, temporary: false, privateScratch: true, outside: false, symlink: false });
    expect(invocation.env.CLAUDE_CODE_TMPDIR).toBe(invocation.env.TMPDIR);
  } finally { invocation.cleanup(); }
  expect(readFileSync(join(workspace, 'allowed'), 'utf8')).toBe('changed');
  expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('unchanged');
});
