import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { StateStore } from "../src/server/stateStore";
import {
  evolutionBenchmarkRunsPath,
  evolutionDirectoryPath,
  evolutionSamplesPath,
  readEvolutionBenchmarkRuns,
  readEvolutionSamples
} from "../src/services/evolutionDistillation";
import {
  extractTaskBenchmarkRuns,
  mergeBenchmarkRuns,
  runRsiBenchmark
} from "../src/services/evolutionBenchmark";

const dataDir = resolve(process.env.SPECPILOT_DATA_DIR || ".specpilot");
const evolutionDir = evolutionDirectoryPath(dataDir);
const stateFile = resolve(process.env.SPECPILOT_STATE_FILE || join(dataDir, "state", "app-state.json"));
const runsInputFile = process.env.SPECPILOT_BENCHMARK_RUNS_FILE ? resolve(process.env.SPECPILOT_BENCHMARK_RUNS_FILE) : undefined;
const outputFile = resolve(process.env.SPECPILOT_BENCHMARK_OUTPUT || "reports/rsi-benchmark.json");
const minMatchedPairs = Math.max(1, Number(process.env.SPECPILOT_MIN_MATCHED_PAIRS || 5));

let runs = [];
if (runsInputFile && existsSync(runsInputFile)) {
  const loaded = JSON.parse(readFileSync(runsInputFile, "utf8"));
  if (Array.isArray(loaded)) runs = loaded;
} else {
  const persisted = readEvolutionBenchmarkRuns(evolutionBenchmarkRunsPath(evolutionDir));
  const extracted = existsSync(stateFile)
    ? extractTaskBenchmarkRuns(new StateStore(stateFile).read(), readEvolutionSamples(evolutionSamplesPath(evolutionDir)))
    : [];
  runs = mergeBenchmarkRuns(persisted, extracted);
}

const report = runRsiBenchmark(runs, { minMatchedPairs });
mkdirSync(dirname(outputFile), { recursive: true });
writeFileSync(outputFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify({
  ok: report.fixedMechanisms.passedCount === report.fixedMechanisms.totalCount,
  fixedMechanisms: `${report.fixedMechanisms.passedCount}/${report.fixedMechanisms.totalCount}`,
  observedRuns: runs.length,
  comparisonStatus: report.cohortComparison.comparisonStatus,
  matchedPairs: report.cohortComparison.matchedPairCount,
  minMatchedPairs: report.cohortComparison.minMatchedPairs,
  matchedSamples: report.cohortComparison.matchedSampleIds.length,
  uncontrolledSamples: report.cohortComparison.uncontrolledSampleIds.length,
  providers: report.providers.length,
  outputFile
}, null, 2));
if (report.fixedMechanisms.passedCount !== report.fixedMechanisms.totalCount) process.exitCode = 1;
