// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expectEventually, MappingFailure, ProductFailure, runBrowserChecks, summarizeChecks } from './browser-check-runner.mts';

let server: Server, url: string;
const roots: string[] = [];
const evidence = () => { const root = mkdtempSync(join(tmpdir(), 'browser-checks-')); roots.push(root); return root; };
beforeAll(async () => {
  server = createServer((_req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html><body><input aria-label="标题" value="previous"><script>setTimeout(()=>document.querySelector("input").value="current",160)</script></body></html>'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const viewports = [{ name: 'desktop', width: 1000, height: 700 }];

describe('isolated trusted browser checks', () => {
  it('waits for asynchronous state without accepting a persistent wrong value', async () => {
    const result = await runBrowserChecks({ url, evidence: evidence(), signal: AbortSignal.timeout(10000), viewports, checks: [
      { id: 'ASYNC', run: async page => {
        await expectEventually(async () => await page.getByLabel('标题').inputValue() === 'current', 'initialization failed'); return 'settled';
      } },
      { id: 'BROKEN', run: async page => {
        await expectEventually(async () => await page.getByLabel('标题').inputValue() === 'missing', 'wrong value persists', { timeoutMs: 250 }); return 'invalid';
      } },
    ] });
    expect(result.checks.map(c => c.status)).toEqual(['passed', 'failed']);
    expect(result.productFailures[0]).toContain('wrong value persists');
  });
  it('isolates failed checks, keeps mappings separate, and writes actual per-check evidence', async () => {
    const result = await runBrowserChecks({ url, evidence: evidence(), signal: AbortSignal.timeout(10000), viewports, checks: [
      { id: 'DIRTY', run: async page => { await page.evaluate(() => localStorage.setItem('dirty', 'yes')); throw new ProductFailure('known defect'); } },
      { id: 'MAPPING', run: async () => { throw new MappingFailure('ambiguous label'); } },
      { id: 'CLEAN', run: async page => { expect(await page.evaluate(() => localStorage.getItem('dirty'))).toBeNull(); return 'independent'; } },
    ] });
    expect(result.checks.map(c => c.category)).toEqual(['product', 'mapping', 'passed']);
    expect(result.status).toBe('unverified');
    expect(JSON.parse(readFileSync(result.evidenceFile, 'utf8')).checks).toHaveLength(3);
    expect(result.checks.every(c => c.screenshot)).toBe(true);
  });
  it('closes a timed-out context and ignores late completion', async () => {
    let finish!: () => void; let closed: (() => boolean) | undefined;
    const root = evidence();
    const result = await runBrowserChecks({ url, evidence: root, signal: AbortSignal.timeout(10000), viewports, checkTimeoutMs: 800, checks: [
      { id: 'HANG', run: async page => { closed = () => page.isClosed(); await new Promise<void>(resolve => { finish = resolve; }); return 'late pass'; } },
      { id: 'NEXT', run: async () => 'next check still runs' },
    ] });
    expect(result.checks.map(c => c.category)).toEqual(['timeout', 'passed']);
    expect(closed?.()).toBe(true);
    const before = readFileSync(result.evidenceFile, 'utf8'); finish();
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(readFileSync(result.evidenceFile, 'utf8')).toBe(before);
  });
  it('explicit cancellation closes the active page and prevents subsequent checks', async () => {
    const abort = new AbortController(); let next = false;
    const result = await runBrowserChecks({ url, evidence: evidence(), signal: abort.signal, viewports, checks: [
      { id: 'CANCEL', run: async () => { abort.abort(); return new Promise<string>(() => {}); } },
      { id: 'NEXT', run: async () => { next = true; return 'unexpected'; } },
    ] });
    expect(next).toBe(false);
    expect(result.checks.map(c => c.category)).toEqual(['cancelled', 'cancelled']);
    expect(result.status).toBe('unverified');
  });
  it('rejects duplicate IDs before starting and never reports empty coverage as passed', async () => {
    const root = evidence();
    await expect(runBrowserChecks({ url, evidence: root, signal: new AbortController().signal,
      checks: [{ id: 'DUP', run: async () => '' }, { id: 'DUP', run: async () => '' }] })).rejects.toThrow('duplicate');
    expect(readdirSync(root)).toEqual([]);
    expect(summarizeChecks([]).status).toBe('unverified');
  });
});
