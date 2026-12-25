import { describe, expect, it } from 'vitest';
import { cliArgs, getDefaultProfiles, providerAdapter, providerInvocation } from './provider-adapters';
describe('explicit Provider integration capabilities', () => {
  it('registers every supported provider and returns isolated profiles/capabilities', () => {
    for (const profile of getDefaultProfiles()) {
      const adapter = providerAdapter(profile.id);
      expect(adapter.id).toBe(profile.id); expect(adapter.capabilities.resumableSession).toBe(['codex', 'antigravity', 'claude', 'opencode'].includes(profile.id));
      adapter.capabilities.resumableSession = !adapter.capabilities.resumableSession;
      expect(providerAdapter(profile.id).capabilities.resumableSession).toBe(['codex', 'antigravity', 'claude', 'opencode'].includes(profile.id));
    }
    const profiles = getDefaultProfiles(); profiles[0].capabilities.length = 0;
    expect(getDefaultProfiles()[0].capabilities.length).toBeGreaterThan(0);
  });
  it('preserves native policy/session differences instead of claiming uniform support', () => {
    expect(providerAdapter('codex').capabilities).toMatchObject({ workspacePolicy: 'native-sandbox', outputFormat: 'codex-jsonl', imageInput: 'cli-paths', sessionIsolation: 'provider-default' });
    expect(providerAdapter('claude').capabilities).toMatchObject({ workspacePolicy: 'native-permission-mode', sessionIsolation: 'provider-default' });
    for (const id of ['pi', 'copilot', 'grok', 'opencode'] as const) expect(providerAdapter(id).capabilities.workspacePolicy).toBe('post-validation');
    expect(cliArgs('codex', '/workspace', 'prompt', 'read-only', 'model', 'high', ['/image.png'])).toEqual(['exec', '--json', '--skip-git-repo-check', '--model', 'model', '-c', 'model_reasoning_effort="high"', '--image', '/image.png', '--sandbox', 'read-only', '-C', '/workspace']);
    expect(cliArgs('codex', '/workspace', 'resume prompt', 'workspace-write', undefined, undefined, [], 'thread-1')).toEqual(['exec', 'resume', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', 'thread-1']);
    expect(cliArgs('claude', '/workspace', 'prompt', 'read-only')).toContain('plan');
    expect(cliArgs('pi', '/workspace', 'prompt', 'workspace-write')).toEqual(['--mode', 'rpc']);
  });
  it('keeps Antigravity default model native and rejects unsupported image input', () => {
    const profile = getDefaultProfiles().find(profile => profile.id === 'antigravity')!;
    expect(profile).toMatchObject({ command: 'agy', enabled: false });
    const input = { workspace: '/tmp', prompt: 'private', mode: 'workspace-write' as const, imagePaths: [], model: 'default', sessionId: 'old', supportedFlags: ['--dangerously-skip-permissions'] };
    const invocation = providerInvocation(profile, input);
    expect(invocation.args).toContain('--dangerously-skip-permissions');
    expect(invocation.args).not.toContain('--mode');
    expect(invocation.args).not.toContain('--new-project');
    expect(invocation.args).not.toContain('--model');
    expect(invocation.args).toContain('--conversation');
    expect(invocation.args).toContain('old');
    expect(invocation.transport?.sessionId).toBe('old');
    expect(invocation.outputFormat).toBe('antigravity-jsonl');
    expect(() => providerInvocation(profile, { ...input, imagePaths: ['/image.png'] })).toThrow('图片传输');
  });
  it('preserves model variants without sending a conflicting effort override', () => {
    const args = cliArgs('antigravity', '/workspace', 'prompt', 'workspace-write', 'gemini-4-hydrogen-high', 'medium');
    expect(args).toContain('gemini-4-hydrogen-high');
    expect(args).not.toContain('--effort');
    expect(cliArgs('antigravity', '/workspace', 'prompt', 'read-only', 'default', 'medium')).toContain('--effort');
  });
  it('separates fresh and resumed AGY tasks with execution-only capability-gated approval', () => {
    for (const mode of ['read-only', 'workspace-write'] as const) {
      const fresh = cliArgs('antigravity', '/workspace', 'prompt', mode, undefined, undefined, [], undefined, ['--dangerously-skip-permissions']);
      expect(fresh.includes('--dangerously-skip-permissions')).toBe(mode === 'workspace-write');
      expect(fresh.includes('--sandbox')).toBe(mode === 'read-only');
      expect(fresh.filter(arg => arg === '--new-project')).toHaveLength(1);
      expect(fresh).not.toContain('--conversation');
      const resumed = cliArgs('antigravity', '/workspace', 'prompt', mode, undefined, undefined, [], 'session-1', ['--dangerously-skip-permissions']);
      expect(resumed.includes('--sandbox')).toBe(mode === 'read-only');
      expect(resumed).not.toContain('--new-project');
      expect(resumed[resumed.indexOf('--conversation') + 1]).toBe('session-1');
      if (mode === 'read-only') expect([...fresh, ...resumed]).not.toContain('--dangerously-skip-permissions');
    }
  });
});

it("streams Claude image bytes in the user message and rejects an invalid image", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const workspace = mkdtempSync(join(tmpdir(), "specpilot-claude-input-"));
  try {
    const image = join(workspace, "reference.jpg"), bytes = Buffer.from([255, 216, 255, 224]);
    writeFileSync(image, bytes);
    const profile = getDefaultProfiles().find(p => p.id === "claude")!;
    const encode = () => providerInvocation(profile, { workspace, mode: "read-only", prompt: "核对图片", imagePaths: [image] });
    const invocation = encode();
    expect(invocation.args).not.toContain(image);
    expect(JSON.parse(invocation.transport!.stdin!).message.content).toEqual([
      { type: "text", text: "核对图片" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: bytes.toString("base64") } }
    ]);
    writeFileSync(image, "invalid data");
    expect(encode).toThrow("图片格式");
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
