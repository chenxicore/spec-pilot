import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Observation } from './controller.mts';

export class ProductFailure extends Error {}
export class MappingFailure extends Error {}
export type BrowserCheck = { id: string; run: (page: Page) => Promise<string> };
export type CheckResult = {
  id: string; viewport: string; status: 'passed' | 'failed' | 'unverified';
  category: 'product' | 'mapping' | 'environment' | 'timeout' | 'cancelled' | 'passed';
  detail: string; elapsedMs: number; screenshot?: string;
};
export type BrowserRun = Observation & { checks: CheckResult[]; evidenceFile: string; elapsedMs: number };

/** Poll a product expectation; a visible dialog alone does not establish form readiness. */
export async function expectEventually(probe: () => Promise<boolean>, detail: string,
  options: { timeoutMs?: number; stableMs?: number } = {}) {
  const deadline = Date.now() + (options.timeoutMs ?? 2000);
  let since: number | undefined;
  do {
    if (await probe()) {
      since ??= Date.now();
      if (Date.now() - since >= (options.stableMs ?? 100)) return;
    } else since = undefined;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw new ProductFailure(detail);
}

export function summarizeChecks(checks: CheckResult[]): Observation {
  const productFailures = checks.filter(c => c.status === 'failed').map(c => `${c.id} ${c.viewport}: ${c.detail}`);
  const infrastructureErrors = checks.filter(c => c.status === 'unverified').map(c => `${c.id} ${c.viewport} [${c.category}]: ${c.detail}`);
  return { status: !checks.length || infrastructureErrors.length ? 'unverified' : productFailures.length ? 'failed' : 'passed',
    productFailures, infrastructureErrors: checks.length ? infrastructureErrors : ['No checks executed'] };
}

/** Trusted checks only: no model-generated JavaScript is imported here. Each check owns a fresh context. */
export async function runBrowserChecks(options: {
  url: string; evidence: string; signal: AbortSignal; checks: BrowserCheck[];
  viewports?: Array<{ name: string; width: number; height: number }>;
  checkTimeoutMs?: number;
  setupContext?: (context: BrowserContext) => Promise<void>;
}): Promise<BrowserRun> {
  if (!options.checks.length || new Set(options.checks.map(c => c.id)).size !== options.checks.length
    || options.checks.some(c => !/^[A-Z][A-Z0-9_-]{0,63}$/.test(c.id))) throw new Error('Invalid or duplicate check identities');
  const viewports = options.viewports ?? [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
  if (!viewports.length || viewports.some(v => !/^[a-z0-9_-]+$/i.test(v.name))) throw new Error('Invalid viewports');
  options.signal.throwIfAborted();
  mkdirSync(options.evidence, { recursive: true, mode: 0o700 });
  const stamp = randomUUID();
  const started = Date.now();
  const results: CheckResult[] = [];
  let browser: Browser | undefined;
  const closeBrowser = () => { void browser?.close().catch(() => {}); };
  options.signal.addEventListener('abort', closeBrowser, { once: true });
  try {
    browser = await chromium.launch({ headless: true });
    options.signal.throwIfAborted();
    for (const viewport of viewports) for (const check of options.checks) {
      const since = Date.now();
      if (options.signal.aborted) {
        results.push({ id: check.id, viewport: viewport.name, status: 'unverified', category: 'cancelled', detail: 'Run cancelled before check', elapsedMs: 0 });
        continue;
      }
      let context: BrowserContext | undefined, page: Page | undefined;
      let category: CheckResult['category'] = 'passed';
      let status: CheckResult['status'] = 'passed', detail = '', screenshot: string | undefined;
      const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.checkTimeoutMs ?? 20000)]);
      let onAbort: () => void = () => {};
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () => { void context?.close().catch(() => {}); reject(new Error('Check interrupted')); };
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const work = async () => {
        context = await browser!.newContext({ viewport: { width: viewport.width, height: viewport.height } });
        if (signal.aborted) { await context.close(); signal.throwIfAborted(); }
        await options.setupContext?.(context);
        page = await context.newPage(); page.setDefaultTimeout(2500);
        await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 8000 });
        await page.locator('body').waitFor();
        return check.run(page);
      };
      try { detail = await Promise.race([work(), interrupted]); }
      catch (error) {
        category = options.signal.aborted ? 'cancelled' : signal.aborted ? 'timeout'
          : error instanceof MappingFailure ? 'mapping' : error instanceof ProductFailure ? 'product' : 'environment';
        status = category === 'product' ? 'failed' : 'unverified';
        detail = error instanceof Error ? error.message : String(error);
      } finally {
        signal.removeEventListener('abort', onAbort);
        if (page && !page.isClosed() && !options.signal.aborted && !signal.aborted) {
          screenshot = `${stamp}-${viewport.name}-${check.id}.png`;
          try { await page.screenshot({ path: join(options.evidence, screenshot), timeout: 1500 }); }
          catch { screenshot = undefined; }
        }
        await context?.close().catch(() => {});
      }
      if (signal.aborted) {
        status = 'unverified'; category = options.signal.aborted ? 'cancelled' : 'timeout';
        detail = 'Check interrupted before evidence was finalized';
      }
      results.push({ id: check.id, viewport: viewport.name, status, category, detail, screenshot, elapsedMs: Date.now() - since });
    }
  } finally {
    options.signal.removeEventListener('abort', closeBrowser);
    await browser?.close().catch(() => {});
  }
  const evidenceFile = join(options.evidence, `checks-${stamp}.json`);
  const result = { ...summarizeChecks(results), checks: results, evidenceFile, elapsedMs: Date.now() - started };
  writeFileSync(evidenceFile, JSON.stringify(result, null, 2), { mode: 0o600 });
  return result;
}
