// 2.5+ — Recompute AUTORITATIF du delta depuis les votes bruts (JSONL).
// Découple la mesure (votes CLI réels, coûteux) du calcul (pur, rejouable).
// Utile aussi pour rejouer avec la version CORRIGÉE de computeDelta sans re-spawner.
// Usage : node scripts/bench_delta_recompute.mjs [members_csv] [solo]
import { readFileSync } from "node:fs";

const JSONL = process.env.JSONL ?? "/tmp/bench-delta-results.jsonl";
const members = (process.argv[2] ?? "claude,gemini,kimi").split(",").map((s) => s.trim());
const solo = process.argv[3] ?? process.env.SOLO_AGENT ?? "claude";
// Garde (audit Codex LOW) : le solo doit être un membre, sinon "solo" = 0 vote.
if (!members.includes(solo)) {
  console.error(`[recompute] ERREUR : solo='${solo}' absent de members=[${members.join(",")}]`);
  process.exit(1);
}
// Cas exclus du benchmark après-coup (label contesté par audit décorrélé) : on les
// filtre des votes bruts pour que le chiffre porte sur l'instrument NETTOYÉ.
const EXCLUDE = new Set((process.env.EXCLUDE_CASES ?? "g-fix-timingsafe").split(",").map((s) => s.trim()).filter(Boolean));

const { aggregateByAgent, formatReport } = await import("../src/server/eval/neutral_bench.ts");
const { computeDelta, formatDelta } = await import("../src/server/eval/council_delta.ts");

const results = readFileSync(JSONL, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => !EXCLUDE.has(r.caseId));
if (EXCLUDE.size > 0) console.error(`[recompute] cas exclus : ${[...EXCLUDE].join(", ")}`);

const perAgent = aggregateByAgent(results);
const delta = computeDelta(results, solo, members);

console.log(formatReport({ results, byAgent: perAgent, totalCalls: results.length, totalMs: 0 }));
console.log("\n" + formatDelta(delta));
console.log("\n```json\n" + JSON.stringify({ perAgent, delta }, null, 2) + "\n```");
