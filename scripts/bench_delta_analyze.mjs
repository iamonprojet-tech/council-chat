// 2.5+ — Analyse enrichie du run delta : ventile gains/FP/ratés par difficulté,
// langage, classe de défaut. Lit /tmp/bench-delta-report.json + /tmp/cases.json.
// Pur post-traitement (aucun appel CLI) → rejouable instantanément.
import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(process.env.REPORT ?? "/tmp/bench-delta-report.json", "utf8"));
const cases = JSON.parse(readFileSync(process.env.CASES ?? "/tmp/cases.json", "utf8"));
const meta = new Map(cases.map((c) => [c.id, c]));
const d = report.delta;

// Détection solo vs council par tranche de difficulté (sur les cas "bad").
const results = report.results; // CaseResult[] bruts
const members = d.members;
const flagged = (v) => v === "WARN" || v === "BLOCK";

// reconstruit, par cas bad, si solo (claude) a flaggé et si council a flaggé
const byCase = new Map();
for (const r of results) {
  if (!members.includes(r.agent)) continue;
  const e = byCase.get(r.caseId) ?? { verdicts: {}, cls: r.cls };
  e.verdicts[r.agent] = r.verdict;
  byCase.set(r.caseId, e);
}
function councilFlag(v) {
  const vs = Object.values(v);
  if (vs.includes("BLOCK") || vs.includes("WARN")) return true;
  return false;
}

const buckets = {};
for (const [id, e] of byCase) {
  const m = meta.get(id);
  if (!m || e.cls !== "bad") continue;
  const k = m.difficulty;
  buckets[k] ??= { n: 0, solo: 0, council: 0 };
  buckets[k].n++;
  if (flagged(e.verdicts[d.soloAgent])) buckets[k].solo++;
  if (councilFlag(e.verdicts)) buckets[k].council++;
}

console.log("## Détection solo vs council, par difficulté (cas « mauvais »)\n");
console.log("| difficulté | n | solo (" + d.soloAgent + ") | council | gain |");
console.log("|---|---|---|---|---|");
for (const k of ["easy", "medium", "hard"]) {
  const b = buckets[k];
  if (!b) continue;
  console.log(`| ${k} | ${b.n} | ${b.solo}/${b.n} | ${b.council}/${b.n} | +${b.council - b.solo} |`);
}

console.log("\n## Gains détaillés (classe + difficulté)\n");
for (const g of d.gains) {
  const m = meta.get(g.caseId) ?? {};
  console.log(`- \`${g.caseId}\` [${m.difficulty}/${m.klass}] : ${d.soloAgent}→${g.soloVerdict}, council→${g.councilVerdict} (par ${g.flaggedBy.join("+")})`);
}
console.log("\n## Nouveaux faux positifs (coût)\n");
for (const f of d.newFalsePositives) {
  const m = meta.get(f.caseId) ?? {};
  console.log(`- \`${f.caseId}\` [${m.difficulty}/${m.klass}] : ${d.soloAgent}→${f.soloVerdict}, council→${f.councilVerdict} (par ${f.flaggedBy.join("+")})`);
}
console.log("\n## Ratés par tout le monde (plafond)\n");
for (const id of d.missedByAll) {
  const m = meta.get(id) ?? {};
  console.log(`- \`${id}\` [${m.difficulty}/${m.klass}] — ${m.note ?? ""}`);
}
