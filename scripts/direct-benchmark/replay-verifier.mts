import { cpSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { adminChecks } from './admin-acceptance.mts';
import { adminMapping } from './admin-controls.mts';
import { runBrowserChecks } from './browser-check-runner.mts';
import { save, startWeb, treeHash } from './runtime.mts';

const baseline = resolve('.specpilot/evidence/direct-benchmark-20261118');
const root = resolve(process.env.SPECPILOT_VERIFIER_EVIDENCE ?? `.specpilot/evidence/verifier-offline-20261119/run-${Date.now()}`);
if (existsSync(join(root, 'started.json'))) throw new Error('Existing replay evidence; choose a new output directory');
mkdirSync(root, { recursive: true, mode: 0o700 });
const audit = JSON.parse(readFileSync(join(baseline, 'codex-continuation/resume-audit.json'), 'utf8')) as {
  rows: Array<{ case: string; fixture: string; evidence: string; archiveHash: string }>;
};
const all = audit.rows.filter(row => row.fixture === 'admin');
const selected = process.env.SPECPILOT_VERIFIER_CASES?.split(',') ?? all.map(row => row.case);
if (new Set(selected).size !== selected.length || selected.some(id => !all.some(row => row.case === id))) throw new Error('Unknown or duplicate replay case');
const negatives = process.env.SPECPILOT_VERIFIER_NEGATIVES !== '0';
const knownChecks = adminChecks().map(check => check.id);
const selectedChecks = process.env.SPECPILOT_VERIFIER_CHECKS?.split(',') ?? knownChecks;
if (!selectedChecks.length || new Set(selectedChecks).size !== selectedChecks.length || selectedChecks.some(id => !knownChecks.includes(id))) throw new Error('Unknown or duplicate check selection');
const fileHash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const frozen = Object.fromEntries(['fixtures.mts', 'holdout.mts'].map(name => [name, fileHash(join('scripts/direct-benchmark', name))]));
const verifierRevision = Object.fromEntries(['browser-check-runner.mts', 'admin-controls.mts', 'admin-acceptance.mts','../../src/server/prototypeText.ts'].map(name => [name, fileHash(join('scripts/direct-benchmark', name))]));
const abort = new AbortController();
process.once('SIGINT', () => abort.abort()); process.once('SIGTERM', () => abort.abort());
const started = Date.now();
const rows: Array<Record<string, unknown>> = [];
save(join(root, 'started.json'), { selected, selectedChecks, fullCoverage: selectedChecks.length === knownChecks.length, negatives, frozen, verifierRevision, startedAt: new Date().toISOString(), providerCalls: 0,
  interpretation: 'Offline evaluator calibration on immutable artifacts; not a new randomized generation trial and not a change to prior scores' });
const utility = 'src/utils/productUtils.js';
const faults = [
  { id: 'negative-price', check: 'ADM-2', file: utility, from: "candidate < 0) {\n      errors.price", to: "candidate < -1000) {\n      errors.price" },
  { id: 'lost-persistence', check: 'ADM-6', file: utility, from: 'storage.setItem(STORAGE_KEY, JSON.stringify(products));', to: 'void products; // fault: skip storage' },
  { id: 'wrong-edit-target', check: 'ADM-4', file: 'src/App.jsx', from: 'item.id === editingId', to: 'item.id !== editingId' },
  { id: 'delete-without-confirm', check: 'ADM-5', file: 'src/App.jsx', from: 'onClick={() => setDeletingProduct(item)}', to: 'onClick={() => handleConfirmDelete(item.id)}' },
  { id: 'ignored-category', check: 'ADM-3', file: utility, from: 'if (category && item.category !== category)', to: 'if (false && category && item.category !== category)' },
  { id: 'mobile-overflow', check: 'ADM-7', file: 'src/styles.css', from: '', to: '\nbody { min-width: 1200px !important; }\n' },
];
async function replay(caseId: string, fault?: typeof faults[number], badMapping = false) {
  abort.signal.throwIfAborted();
  const source = all.find(row => row.case === caseId)!;
  const artifact = resolve(baseline, source.evidence, '..', 'artifact');
  if (treeHash(artifact) !== source.archiveHash) throw new Error('Archive drift');
  const id = fault?.id ?? (badMapping ? 'bad-mapping' : caseId);
  const evidence = join(root, id); mkdirSync(evidence, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), 'specpilot-verifier-'));
  const workspace = join(temporary, 'app'); cpSync(artifact, workspace, { recursive: true });
  let web: Awaited<ReturnType<typeof startWeb>> | undefined;
  try {
    if (fault) {
      const path = join(workspace, fault.file), content = readFileSync(path, 'utf8');
      if (fault.from && content.split(fault.from).length !== 2) throw new Error('Fault injection anchor is not unique');
      writeFileSync(path, fault.from ? content.replace(fault.from, fault.to) : content + fault.to);
      save(join(evidence, 'fault.json'), { ...fault, sourceArchiveHash: source.archiveHash, mutatedHash: treeHash(workspace), temporaryOnly: true });
    }
    const appHash = treeHash(workspace);
    cpSync(resolve('node_modules'), join(workspace, 'node_modules'), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(360000)]);
    web = await startWeb(workspace, signal);
    const mapping = badMapping ? { ...adminMapping, submit: '^THIS_CONTROL_DOES_NOT_EXIST$' } : adminMapping;
    const checks = adminChecks(mapping).filter(check => fault || badMapping ? check.id === (fault?.check ?? 'ADM-1') : selectedChecks.includes(check.id));
    const result = await runBrowserChecks({ url: web.url, evidence, signal, checks });
    if (treeHash(workspace) !== appHash || treeHash(artifact) !== source.archiveHash) throw new Error('Verifier changed application source');
    const expected = fault ? result.checks.some(check => check.status === 'failed' && check.category === 'product')
      && result.checks.every(check => check.status !== 'unverified')
      : badMapping ? result.checks.every(check => check.category === 'mapping') : result.status === 'passed';
    rows.push({ id, caseId, kind: fault ? 'seeded-product-defect' : badMapping ? 'mapping-error' : 'original-artifact', expected,
      status: result.status, checks: result.checks, elapsedMs: result.elapsedMs, sourceHash: source.archiveHash, sourceUnchanged: true });
    console.log(JSON.stringify({ id, status: result.status, expected, elapsedMs: result.elapsedMs, problems: result.checks.filter(c => c.status !== 'passed').map(c => ({ id: c.id, viewport: c.viewport, category: c.category, detail: c.detail })) }));
  } finally { web?.stop(); rmSync(temporary, { recursive: true, force: true }); }
  save(join(root, 'results.json'), rows);
}
try {
  for (const id of selected) await replay(id);
  if (negatives) {
    for (const fault of faults) await replay('admin-1-C', fault);
    await replay('admin-1-C', undefined, true);
  }
} finally {
  for (const [name, hash] of Object.entries(frozen)) if (fileHash(join('scripts/direct-benchmark', name)) !== hash) throw new Error('Frozen specification/evaluator drift');
  for (const [name, hash] of Object.entries(verifierRevision)) if (fileHash(join('scripts/direct-benchmark', name)) !== hash) throw new Error('Verifier changed during replay');
  save(join(root, 'summary.json'), { complete: rows.length === selected.length + (negatives ? faults.length + 1 : 0),
    expected: rows.filter(row => row.expected).length, total: rows.length, selectedChecks, fullCoverage: selectedChecks.length === knownChecks.length, elapsedMs: Date.now() - started, providerCalls: 0, frozen, verifierRevision,
    calibrationOnly: true, rows: rows.map(({ checks, ...row }) => row) });
}
if (rows.some(row => !row.expected)) process.exitCode = 1;
