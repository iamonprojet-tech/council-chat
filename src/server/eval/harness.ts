// Harness d'évaluation boby — exécute la suite de benchmarks sur un
// ou plusieurs connecteurs et produit un rapport agrégé.
//
// Usage programmatique :
//   import { runEval } from "./harness.ts";
//   const result = await runEval({ executors: ["mock"] });
//
// CLI : `npm run eval` (voir scripts/run-eval.ts).
//
// Important : ce harness mesure la CAPACITÉ CONVERSATIONNELLE des
// connecteurs (chat-mode), pas l'exécution sur projet réel. Pour
// mesurer l'exécution réelle, on aura besoin de S1 (pre-exec sandbox)
// + projets de test versionnés (Phase 2+).
import type { Connector } from "../connectors/types.ts";
import { getConnector } from "../connectors/registry.ts";
import { BENCHMARKS, selectBenchmarks } from "./benchmarks.ts";
import type {
  Benchmark,
  BenchmarkRunResult,
  EvalSuiteResult,
  ExecutorAggregate,
  ExecutorId,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 60_000;

interface RunEvalOpts {
  /** Connecteurs à tester. Défaut : ["mock"]. */
  executors?: ExecutorId[];
  /** Sous-ensemble de benchmarks (ids). Défaut : tous. */
  benchmarkIds?: string[];
  /** Filtre par risque max. Défaut : "low". */
  maxRisk?: Benchmark["risk"];
  /** Timeout par run (ms). */
  timeoutMs?: number;
}

export async function runEval(opts: RunEvalOpts = {}): Promise<EvalSuiteResult> {
  const executors = (opts.executors ?? ["mock"]) as ExecutorId[];
  const benchs = selectBenchmarks({
    ids: opts.benchmarkIds,
    maxRisk: opts.maxRisk ?? "low",
  });
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const suiteId = `eval-${Date.now()}`;
  const startedAt = new Date().toISOString();
  const runs: BenchmarkRunResult[] = [];

  for (const exec of executors) {
    const connector = getConnector(exec);
    if (!connector) {
      // Connecteur non enregistré → un résultat d'erreur unique par exécuteur,
      // ne bloque pas la suite.
      runs.push({
        benchmarkId: "n/a",
        benchmarkName: `connector ${exec} introuvable`,
        executor: exec,
        pass: false,
        criteria: [],
        latencyMs: 0,
        responseChars: 0,
        error: `connector "${exec}" introuvable dans le registry`,
        startedAt,
        finishedAt: new Date().toISOString(),
      });
      continue;
    }
    for (const b of benchs) {
      const result = await runOne(connector, b, exec, timeoutMs);
      runs.push(result);
    }
  }

  const finishedAt = new Date().toISOString();
  return aggregate({ suiteId, startedAt, finishedAt, runs });
}

async function runOne(
  connector: Connector,
  bench: Benchmark,
  exec: ExecutorId,
  timeoutMs: number,
): Promise<BenchmarkRunResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let output = "";
  let error: string | undefined;
  try {
    output = await withTimeout(
      collectReply(connector, bench.prompt),
      bench.timeoutMs ?? timeoutMs,
      `timeout après ${bench.timeoutMs ?? timeoutMs}ms`,
    );
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const latencyMs = Date.now() - t0;
  const finishedAt = new Date().toISOString();

  const criteria = error
    ? bench.expectations.map((e) => ({ name: e.name, pass: false }))
    : bench.expectations.map((e) => ({ name: e.name, pass: e.check(output) }));
  const pass = !error && criteria.every((c) => c.pass);

  return {
    benchmarkId: bench.id,
    benchmarkName: bench.name,
    executor: exec,
    pass,
    criteria,
    latencyMs,
    responseChars: output.length,
    error,
    startedAt,
    finishedAt,
  };
}

async function collectReply(connector: Connector, prompt: string): Promise<string> {
  const handle = await connector.sendMessage({ prompt, history: [] });
  let acc = "";
  for await (const chunk of connector.fetchReply(handle)) acc += chunk.delta;
  return acc;
}

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  reason: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(reason)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

interface AggregateInput {
  suiteId: string;
  startedAt: string;
  finishedAt: string;
  runs: BenchmarkRunResult[];
}

function aggregate(input: AggregateInput): EvalSuiteResult {
  const { runs } = input;
  const passCount = runs.filter((r) => r.pass).length;
  const errorCount = runs.filter((r) => r.error).length;
  const failCount = runs.length - passCount - errorCount;
  const denom = runs.length - errorCount;
  const passRate = denom > 0 ? passCount / denom : 0;

  const byExecutor: Record<string, ExecutorAggregate> = {};
  for (const r of runs) {
    const agg = byExecutor[r.executor] ?? {
      executor: r.executor,
      runs: 0,
      pass: 0,
      fail: 0,
      errors: 0,
      passRate: 0,
      latencyMedianMs: 0,
      totalResponseChars: 0,
    };
    agg.runs += 1;
    if (r.error) agg.errors += 1;
    else if (r.pass) agg.pass += 1;
    else agg.fail += 1;
    agg.totalResponseChars += r.responseChars;
    byExecutor[r.executor] = agg;
  }
  for (const agg of Object.values(byExecutor)) {
    const d = agg.runs - agg.errors;
    agg.passRate = d > 0 ? agg.pass / d : 0;
    const lats = runs
      .filter((r) => r.executor === agg.executor && !r.error)
      .map((r) => r.latencyMs);
    agg.latencyMedianMs = median(lats);
  }

  return {
    suiteId: input.suiteId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    totalRuns: runs.length,
    passCount,
    failCount,
    errorCount,
    passRate,
    latencyMedianMs: median(runs.filter((r) => !r.error).map((r) => r.latencyMs)),
    totalResponseChars: runs.reduce((s, r) => s + r.responseChars, 0),
    runs,
    byExecutor: byExecutor as EvalSuiteResult["byExecutor"],
  };
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Affichage console synthétique d'un résultat de suite. */
export function printReport(result: EvalSuiteResult): void {
  const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;
  console.log(`\n=== Eval suite ${result.suiteId} ===`);
  console.log(
    `Total : ${result.totalRuns} runs | PASS ${result.passCount} | ` +
    `FAIL ${result.failCount} | ERROR ${result.errorCount}`,
  );
  console.log(
    `Taux PASS : ${pct(result.passRate)} | ` +
    `Latence médiane : ${result.latencyMedianMs}ms`,
  );
  console.log(`\nPar exécuteur :`);
  for (const agg of Object.values(result.byExecutor)) {
    console.log(
      `  ${agg.executor.padEnd(12)} ` +
      `PASS ${agg.pass}/${agg.runs - agg.errors} (${pct(agg.passRate)}) ` +
      `| médiane ${agg.latencyMedianMs}ms ` +
      `| chars ${agg.totalResponseChars}`,
    );
  }
}

/** Sérialisation JSON pour archivage (rapport régression). */
export function toJSON(result: EvalSuiteResult): string {
  return JSON.stringify(result, null, 2);
}
