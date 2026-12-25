import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { runBrowserChecks } from './browser-check-runner.mts';
import { toolChecks, type ToolHost } from './tool-acceptance.mts';
import { toolControlChecks } from './tool-controls-acceptance.mts';
import { save, treeHash } from './runtime.mts';

const source = resolve(process.env.SPECPILOT_TOOL_SOURCE ?? '.specpilot/workspaces/project_1788337930636_ds49zx');
const root = resolve(process.env.SPECPILOT_TOOL_EVIDENCE ?? `.specpilot/evidence/verifier-tool-app-20261119/run-${Date.now()}`);
if (existsSync(join(root, 'started.json'))) throw new Error('Evidence directory already used');
mkdirSync(root, { recursive: true, mode: 0o700 });
const fileHash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const tracked = ['browser-check-runner.mts', 'tool-acceptance.mts', 'replay-tool-verifier.mts', 'fixtures.mts', 'holdout.mts'];
const hashes = () => Object.fromEntries(tracked.map(file => [file, fileHash(join('scripts/direct-benchmark', file))]));
const verifier = process.env.SPECPILOT_TOOL_VERIFIER || 'frozen-v1';
if (!['frozen-v1','controls-v2'].includes(verifier)) throw new Error('Unknown tool verifier');
if (verifier === 'controls-v2') tracked.push('tool-controls-acceptance.mts','visible-selection.mts');
const before = treeHash(source); const revisions = hashes(); const started = Date.now();
const abort = new AbortController();
process.once('SIGINT', () => abort.abort()); process.once('SIGTERM', () => abort.abort());
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(240000)]);
const faults = [
  { id: 'lost-persistence', check: 'TOOL-4', file: 'src/db.js', from: 'if (database.open) database.close();', to: "if (database.open) { database.exec('DELETE FROM tasks'); database.close(); }" },
  { id: 'ignored-completion', check: 'TOOL-3', file: 'src/db.js', from: 'updateStatement.run(completed ? 1 : 0, id)', to: '({ changes: 1 })' },
  { id: 'ignored-filter', check: 'TOOL-2', file: 'public/app.js', from: 'return tasks.filter((task) => task.priority === selectedPriority);', to: 'return tasks;' },
  { id: 'lost-failed-input', check: 'TOOL-6', file: 'public/app.js', from: '} catch (error) {\n    render();', to: "} catch (error) {\n    titleInput.value = '';\n    render();" },
  { id: 'mobile-overflow', check: 'TOOL-8', file: 'public/styles.css', from: '', to: '\n@media(max-width:600px){body{min-width:900px!important}}' },
];
const negatives = process.env.SPECPILOT_TOOL_NEGATIVES !== '0';
save(join(root, 'started.json'), { startedAt: new Date().toISOString(), source, sourceHash: before, revisions, verifier, negatives, providerCalls: 0,
  specificationHash: fileHash('.specpilot/evidence/verifier-tool-app-20261119/behavior-spec.md'),
  scope: 'Existing tool artifact, independent checks, isolated real SQLite/API; not a new generation benchmark' });
const rows: unknown[] = []; const cleanup: unknown[] = [];
async function replay(fault?: typeof faults[number]) {
  signal.throwIfAborted();
  const workspace = mkdtempSync(join(tmpdir(), 'specpilot-tool-verifier-'));
  let server: Server | undefined;
  type Database = { listTasks: ToolHost['tasks']; deleteTask(id: number): boolean; close(): void };
  let db: Database | undefined;
  const close = async () => {
    if (server?.listening) { const current = server; current.closeAllConnections(); await new Promise<void>((r, j) => current.close(e => e ? j(e) : r())); }
    db?.close();
  };
  try {
    for (const file of ['src', 'public', 'package.json']) cpSync(join(source, file), join(workspace, file), { recursive: true });
    // Dependencies are read-only at runtime; source and all SQLite state are temporary.
    symlinkSync(join(source, 'node_modules'), join(workspace, 'node_modules'), 'dir');
    if (fault) {
      const target = join(workspace, fault.file); const code = readFileSync(target, 'utf8');
      if (fault.from && !code.includes(fault.from)) throw new Error(`Mutation anchor missing: ${fault.id}`);
      writeFileSync(target, fault.from ? code.replace(fault.from, fault.to) : code + fault.to);
      save(join(root, `${fault.id}-mutation.json`), fault);
    }
    const { createDatabase } = await import(pathToFileURL(join(workspace, 'src/db.js')).href);
    const { createApp } = await import(pathToFileURL(join(workspace, 'src/server.js')).href);
    let port = 0;
    const start = async () => {
      db = createDatabase(join(workspace, 'isolated.sqlite')) as Database;
      server = createApp({ db, staticDir: join(workspace, 'public') }).listen(port, '127.0.0.1') as Server;
      const active = server;
      await new Promise<void>((r, j) => { active.once('listening', r); active.once('error', j); });
      port = (active.address() as { port: number }).port;
    };
    await start();
    const host: ToolHost = { tasks: () => db!.listTasks(), restart: async () => { await close(); await start(); } };
    const checks = (verifier === 'controls-v2' ? toolControlChecks(host) : toolChecks(host)).filter(c => !fault || c.id === fault.check);
    const result = await runBrowserChecks({ url: `http://127.0.0.1:${port}`, evidence: join(root, fault?.id ?? 'baseline'), signal, checks,
      setupContext: async () => { for (const task of db!.listTasks()) db!.deleteTask(task.id); } });
    const row = { id: fault?.id ?? 'baseline', fullCoverage: !fault, ...result };
    rows.push(row); save(join(root, 'results.json'), rows);
    console.log(JSON.stringify({ id: row.id, status: row.status, elapsedMs: row.elapsedMs,
      checks: row.checks.map(c => ({ id: c.id, viewport: c.viewport, status: c.status, detail: c.detail })) }));
  } finally {
    try { await close(); } finally {
      rmSync(workspace, { recursive: true, force: true });
      cleanup.push({ workspace, removed: !existsSync(workspace), serverClosed: !server?.listening });
      save(join(root, 'cleanup.json'), cleanup);
    }
  }
}
try { await replay(); if (negatives) for (const fault of faults) await replay(fault); }
finally {
  const after = treeHash(source);
  save(join(root, 'audit.json'), { sourceUnchanged: before === after, before, after, revisionsBefore: revisions, revisionsAfter: hashes(),
    elapsedMs: Date.now() - started, providerCalls: 0, rows: rows.length, cleanup });
  if (before !== after) throw new Error('Original source/data changed during verification');
}
