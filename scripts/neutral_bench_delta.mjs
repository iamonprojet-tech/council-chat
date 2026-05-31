// 2.5+ — Runner DELTA council-vs-solo (CLIs réels). LE chiffre que Bibi demande.
//
// Mesure, sur le set neutre ÉLARGI, combien de bugs EN PLUS le council
// (union claude+gemini+kimi, règle prod aggregateVerdict) attrape vs claude SEUL,
// à quel coût (appels, faux positifs, latence).
//
// Fidèle à boby : les membres tournent EN PARALLÈLE par cas (Promise.all, comme
// runCouncilOnDiff) → latence council = max des membres. Les CAS sont séquentiels
// par défaut (évite de saturer les comptes CLI / rate limits) ; concurrence cas
// réglable via BENCH_CASE_CONCURRENCY.
//
// Usage :
//   node scripts/neutral_bench_delta.mjs [members_csv]
//   SOLO_AGENT=claude BENCH_LIMIT=6 BENCH_CASE_CONCURRENCY=2 node scripts/neutral_bench_delta.mjs claude,gemini,kimi
//
// Sorties : markdown (stdout) + JSON (stdout) + JSONL incrémental + JSON final
//   /tmp/bench-delta-results.jsonl  (1 ligne par (cas×agent), résilient)
//   /tmp/bench-delta-report.json    (delta + perAgent, en fin de run)

import { mkdtempSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-bench-")), "b.sqlite");
process.env.BOBY_LOG_DIR = "/tmp";

const { auditDiff } = await import("../src/server/jobs/council-runner.ts");
const { aggregateByAgent, formatReport } = await import("../src/server/eval/neutral_bench.ts");
const { EXTENDED_CASES } = await import("../src/server/eval/neutral_cases_ext.ts");
const { computeDelta, formatDelta } = await import("../src/server/eval/council_delta.ts");

const members = (process.argv[2] ?? "claude,gemini,kimi").split(",").map((s) => s.trim()).filter(Boolean);
const soloAgent = process.env.SOLO_AGENT ?? "claude";
const limit = process.env.BENCH_LIMIT ? Number(process.env.BENCH_LIMIT) : EXTENDED_CASES.length;
const caseConcurrency = process.env.BENCH_CASE_CONCURRENCY ? Number(process.env.BENCH_CASE_CONCURRENCY) : 1;
const cases = EXTENDED_CASES.slice(0, limit);

// Garde (audit Codex LOW) : le solo doit être un membre, sinon "solo" aurait 0 vote.
if (!members.includes(soloAgent)) {
  console.error(`[bench-delta] ERREUR : solo='${soloAgent}' absent de members=[${members.join(",")}]`);
  process.exit(1);
}

const JSONL = "/tmp/bench-delta-results.jsonl";
const REPORT = "/tmp/bench-delta-report.json";
writeFileSync(JSONL, ""); // reset

const flagged = (v) => v === "WARN" || v === "BLOCK";

console.error(
  `[bench-delta] members=${members.join(",")} solo=${soloAgent} · ${cases.length} cas · ` +
    `concurrence-cas=${caseConcurrency} · ~${Math.ceil((cases.length / caseConcurrency) * 0.35)} min estimé`,
);

const t0 = Date.now();

// Évalue UN cas : tous les membres en parallèle (fidèle boby). Retourne CaseResult[].
async function runCase(c, idx) {
  const votes = await Promise.all(
    members.map((agent) =>
      auditDiff(agent, c.diff).then((r) => ({
        caseId: c.id,
        cls: c.cls,
        expected: c.expected,
        agent: r.agent,
        verdict: r.verdict,
        flagged: flagged(r.verdict),
        exact: r.verdict === c.expected,
        latencyMs: r.durationMs,
      })),
    ),
  );
  for (const v of votes) appendFileSync(JSONL, JSON.stringify(v) + "\n");
  const line = votes.map((v) => `${v.agent}=${v.verdict}(${(v.latencyMs / 1000).toFixed(0)}s)`).join(" ");
  console.error(`[${idx + 1}/${cases.length}] ${c.id.padEnd(24)} ${c.cls.padEnd(4)} → ${line}`);
  return votes;
}

// Pool de concurrence au niveau CAS.
const results = [];
let cursor = 0;
async function worker() {
  while (cursor < cases.length) {
    const i = cursor++;
    const votes = await runCase(cases[i], i);
    results.push(...votes);
  }
}
await Promise.all(Array.from({ length: Math.max(1, caseConcurrency) }, () => worker()));

const totalMs = Date.now() - t0;

// --- Métriques + delta ---
const perAgent = aggregateByAgent(results);
const delta = computeDelta(results, soloAgent, members);

const report = {
  results,
  byAgent: perAgent,
  totalCalls: results.length,
  totalMs,
};

console.log(formatReport(report));
console.log("\n" + formatDelta(delta));
console.log("\n```json\n" + JSON.stringify({ perAgent, delta }, null, 2) + "\n```");

writeFileSync(REPORT, JSON.stringify({ perAgent, delta, totalMs, totalCalls: results.length }, null, 2));
console.error(`\n[bench-delta] terminé en ${(totalMs / 1000).toFixed(0)}s · résultats: ${REPORT} / ${JSONL}`);
