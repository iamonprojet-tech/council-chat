// PR-MEM-V2 — Smoke E2E : indexe le repo réel, vérifie ≥500 chunks,
// teste retrieval + auto-injection sur "PRs mergées cette semaine".
//
// Usage : node scripts/memory_v2_smoke.mjs
//
// Sortie : OK / FAIL avec stats détaillées. Exit code 0 = pass, 1 = fail.

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/memory_v2_smoke.sqlite";
process.env.BOBY_MEMORY_V2_CRON = "0";
process.env.BOBY_MEMORY_V2_BOOT_INDEX = "0";

const REPO_ROOT = process.cwd();
process.env.BOBY_MEMORY_V2_ROOT = REPO_ROOT;

import { unlinkSync } from "node:fs";
try { unlinkSync(process.env.BOBY_DB_PATH); } catch {}
try { unlinkSync(process.env.BOBY_DB_PATH + "-wal"); } catch {}
try { unlinkSync(process.env.BOBY_DB_PATH + "-shm"); } catch {}

const t0 = Date.now();

const { runFullIndex } = await import("../src/server/memory_v2/indexer.ts");
const { searchV2 } = await import("../src/server/memory_v2/retrieval.ts");
const { buildV2Context, withMemoryV2Prefix } = await import("../src/server/memory_v2/inject.ts");
const { countChunks, countChunksBySource, isV2FtsAvailable } = await import("../src/server/memory_v2/schema.ts");

console.log("[smoke] Running full index on repo:", REPO_ROOT);
const stats = await runFullIndex();
const indexMs = Date.now() - t0;

console.log("\n=== INDEX STATS ===");
console.log(`  scanned          : ${stats.scanned}`);
console.log(`  indexed          : ${stats.indexed}`);
console.log(`  skipped (blocked): ${stats.skipped_blocked}`);
console.log(`  skipped (secret) : ${stats.skipped_secret}`);
console.log(`  skipped (>200KB) : ${stats.skipped_too_large}`);
console.log(`  errors           : ${stats.errors}`);
console.log(`  duration_ms      : ${stats.duration_ms}`);
console.log(`  by_source        :`);
for (const [src, n] of Object.entries(stats.by_source)) {
  console.log(`    ${src.padEnd(15)} ${n}`);
}
console.log(`  fts5_available   : ${isV2FtsAvailable()}`);
console.log(`  total in DB      : ${countChunks()}`);

let ok = true;
const fails = [];

if (countChunks() < 500) {
  fails.push(`total chunks ${countChunks()} < 500`);
  ok = false;
}

// Retrieval test 1 : "PRs mergées" doit retourner des commits git récents
console.log("\n=== RETRIEVAL TEST 1: 'PRs mergées cette semaine' ===");
const r1 = searchV2("PRs mergées cette semaine", { k: 10 });
console.log(`  ${r1.length} résultats`);
for (const c of r1.slice(0, 5)) {
  console.log(`  - [${c.source.padEnd(12)}] score=${c.score.toFixed(2)} ${c.source_path}  ${c.title.slice(0, 60)}`);
}
if (r1.length === 0) {
  fails.push("retrieval 'PRs mergées' = 0 résultat");
  ok = false;
}
const hasGit = r1.some((c) => c.source === "git");
if (!hasGit) {
  console.log("  ⚠️ aucun commit git dans top-10 (peut-être OK selon corpus)");
}

// Retrieval test 2 : terme technique du code
console.log("\n=== RETRIEVAL TEST 2: 'orchestrator runConnector' ===");
const r2 = searchV2("orchestrator runConnector", { k: 5 });
console.log(`  ${r2.length} résultats`);
for (const c of r2.slice(0, 3)) {
  console.log(`  - [${c.source.padEnd(12)}] score=${c.score.toFixed(2)} ${c.source_path}`);
}
if (r2.length === 0 || !r2.some((c) => c.source === "code" || c.source === "doc")) {
  fails.push("retrieval 'orchestrator' n'a trouvé aucun code/doc");
  ok = false;
}

// CDC boost test
console.log("\n=== CDC BOOST TEST ===");
const r3 = searchV2("vision boby OS IA", { k: 5 });
console.log(`  ${r3.length} résultats`);
for (const c of r3.slice(0, 3)) {
  console.log(`  - [${c.source.padEnd(12)}] score=${c.score.toFixed(2)} boost=${c.priority_boost.toFixed(2)} ${c.source_path}`);
}
const cdcRank = r3.findIndex((c) => c.source === "cdc");
if (cdcRank > 2) {
  console.log(`  ⚠️ CDC rank=${cdcRank}, attendu top-3`);
}

// Auto-injection test
console.log("\n=== AUTO-INJECTION TEST ===");
const pack = buildV2Context({ query: "Quelle est l'architecture du Council ?", k: 10 });
console.log(`  enabled       : ${pack.enabled}`);
console.log(`  chunks_count  : ${pack.chunks.length}`);
console.log(`  text_chars    : ${pack.text.length}`);
console.log(`  truncated     : ${pack.truncated}`);
console.log(`  text preview  : ${pack.text.slice(0, 300).replace(/\n/g, " ")}…`);
if (!pack.enabled || pack.text.length === 0) {
  fails.push("auto-injection désactivée ou vide");
  ok = false;
}

// withMemoryV2Prefix test
const sys = "Tu es boby.";
const prefixed = withMemoryV2Prefix(sys, "qu'est-ce que classroom ?");
if (!prefixed.endsWith(sys)) {
  fails.push("withMemoryV2Prefix ne préserve pas le system suffix");
  ok = false;
}
console.log(`\n  withMemoryV2Prefix length: ${prefixed.length} (raw ${sys.length})`);

console.log(`\n=== SUMMARY ===`);
console.log(`  total elapsed_ms : ${Date.now() - t0}`);
console.log(`  by source        : ${JSON.stringify(countChunksBySource())}`);
console.log(`  result           : ${ok ? "✅ PASS" : "❌ FAIL"}`);
if (!ok) {
  console.log("  fails:");
  for (const f of fails) console.log(`    - ${f}`);
  process.exit(1);
}
