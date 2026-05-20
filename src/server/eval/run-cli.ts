// CLI d'exécution de la suite d'évaluation.
// Usage : `npm run eval` ou `node --watch src/server/eval/run-cli.ts`.
//
// Options via env :
//   EVAL_EXECUTORS=mock,claude,gemini,codex   (défaut: mock)
//   EVAL_BENCHMARKS=trivial-hello,doc-list-files   (défaut: tous)
//   EVAL_MAX_RISK=low|medium|high              (défaut: low)
//   EVAL_OUTPUT=rapport.json                   (optionnel, écrit JSON)
import { writeFileSync } from "node:fs";
import { runEval, printReport, toJSON } from "./harness.ts";
import type { ExecutorId, Benchmark } from "./types.ts";

const executors = (process.env.EVAL_EXECUTORS || "mock")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean) as ExecutorId[];

const benchmarkIds = process.env.EVAL_BENCHMARKS
  ? process.env.EVAL_BENCHMARKS.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;

const maxRisk = (process.env.EVAL_MAX_RISK as Benchmark["risk"]) || "low";

const output = process.env.EVAL_OUTPUT;

async function main(): Promise<void> {
  console.log(
    `Lancement de l'évaluation — connecteurs : ${executors.join(", ")}, ` +
    `risque max : ${maxRisk}`,
  );
  const result = await runEval({ executors, benchmarkIds, maxRisk });
  printReport(result);
  if (output) {
    writeFileSync(output, toJSON(result), "utf-8");
    console.log(`\nRapport JSON écrit dans ${output}`);
  }
  // Code de sortie : 0 si tous PASS, 1 sinon (utilisable en CI).
  process.exit(result.passRate === 1 && result.errorCount === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Évaluation échouée :", err);
  process.exit(2);
});
