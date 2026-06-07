// boby_core_0 — ORCHESTRATEUR multi-run (item 2). Lance N runs RÉELS du périmètre figé,
// agrège la variance (multirun.mjs) et rend un verdict STABILITÉ + COUVERTURE pour décider
// si on peut câbler un seuil bloquant-CI. ADVISORY : informe, ne bloque pas.
//
// Usage (hors-prod, CLI LOCAL) :
//   node evals/harness/gate_multirun.mjs --runs=3 --tolerance=0.05
//   node evals/harness/gate_multirun.mjs --smoke        # câblage en executor=mock (0 coût, déterministe)
// Exit codes :
//   0 = la mesure s'est terminée (verdict STABLE/INSTABLE dans l'output — Codex Q3)
//   2 = erreur outil/config/runner
//   3 = refus (garde anti-OpenRouter)
//
// NB : les chemins purs (multirun.mjs) sont testés par multirun.test.mjs SANS spawn.

import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadGateConfig,
  GateRefusal,
  assertCliLocalOnly,
  latestResultsDir,
  loadResults,
  filterToPerimeter,
  computePassRates,
} from "./gate.mjs";
import { aggregateRuns, assessStability, summarizeCoverage, recommend } from "./multirun.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVALS_ROOT = resolve(__dirname, "..");
const RESULTS_ROOT = join(EVALS_ROOT, "results");
const RUNNER = join(__dirname, "runner.js");

function parseArgs(argv) {
  // Rejette les valeurs invalides (Codex APRÈS) plutôt que de coercer silencieusement
  // un typo (`--runs=abc` → 1) : un faux nombre de runs fausserait la calibration.
  const opts = { runs: 3, tolerance: 0.05, smoke: false };
  for (const a of argv.slice(2)) {
    if (a.startsWith("--runs=")) {
      const raw = a.split("=")[1];
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) opts.runsError = raw;
      else opts.runs = n;
    } else if (a.startsWith("--tolerance=")) {
      const raw = a.split("=")[1];
      const t = Number(raw);
      if (!Number.isFinite(t) || t < 0 || t > 1) opts.toleranceError = raw;
      else opts.tolerance = t;
    } else if (a === "--smoke") {
      opts.smoke = true;
    }
  }
  return opts;
}

function resultDirNames() {
  if (!existsSync(RESULTS_ROOT)) return new Set();
  return new Set(
    readdirSync(RESULTS_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name),
  );
}

function runRunnerOnce(config, smoke) {
  return new Promise((resolveP) => {
    const args = [
      RUNNER,
      "--mode=full",
      "--category=all",
      `--case-filter=${config.case_ids.join(",")}`,
      `--executor=${smoke ? "mock" : config.executor}`,
      `--judge=${smoke ? "mock" : config.judge}`,
      `--model=${config.model}`,
    ];
    if (!smoke && config.cost_stop_usd != null) args.push(`--cost-stop=${config.cost_stop_usd}`);
    const child = spawn("node", args, { stdio: "inherit", env: process.env });
    child.on("exit", (code) => resolveP(code ?? 1));
    child.on("error", () => resolveP(1));
  });
}

// Mesure UN run : spawn runner, exige un dossier de résultats FRAIS (anti-stale, Codex mod 3),
// filtre au périmètre EXACT. Retourne {rates|null, coverage|null} ; null = run NON mesuré.
async function measureRun(config, smoke) {
  const before = resultDirNames();
  await runRunnerOnce(config, smoke);
  const after = resultDirNames();
  const fresh = [...after].filter((d) => !before.has(d)).sort();
  if (fresh.length === 0) {
    console.error("[multirun] aucun dossier de résultats FRAIS produit → run non mesuré.");
    return { rates: null, coverage: null };
  }
  const dir = join(RESULTS_ROOT, fresh[fresh.length - 1]);
  let results;
  try {
    results = loadResults(dir);
  } catch (e) {
    console.error(`[multirun] lecture résultats KO (${dir}) : ${e.message} → run non mesuré.`);
    return { rates: null, coverage: null };
  }
  const { scoped, missing } = filterToPerimeter(results, config.case_ids);
  if (missing.length > 0) {
    console.error(`[multirun] ${missing.length} case(s) du périmètre manquante(s) → run non mesuré : ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? "…" : ""}`);
    return { rates: null, coverage: null };
  }
  const r = computePassRates(scoped);
  const byCategory = {};
  for (const [cat, s] of Object.entries(r.byCategory)) byCategory[cat] = s.rate;
  return {
    rates: { global: r.global.rate, byCategory },
    coverage: {
      eligible: r.global.eligible,
      skipped: r.global.skipped,
      inconclusive: r.global.inconclusive,
      inconclusive_executor: r.global.inconclusive_executor,
    },
  };
}

function fmtPct(x) {
  return x == null ? "n/a" : `${(x * 100).toFixed(1)}%`;
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.runsError !== undefined) {
    console.error(`[multirun] --runs invalide : '${opts.runsError}' (entier ≥ 1 attendu).`);
    process.exit(2);
  }
  if (opts.toleranceError !== undefined) {
    console.error(`[multirun] --tolerance invalide : '${opts.toleranceError}' (réel dans [0,1]).`);
    process.exit(2);
  }
  let config;
  try {
    config = loadGateConfig();
    // Path PROD intact : assertion stricte (executor=real + anti-OpenRouter). En --smoke on
    // valide seulement le CÂBLAGE en mock → on garde l'interdit OpenRouter mais on autorise mock.
    if (opts.smoke) {
      if (process.env.OPENROUTER_API_KEY) {
        throw new GateRefusal("OPENROUTER_API_KEY présent — refus (vérif = CLI local uniquement).");
      }
    } else {
      assertCliLocalOnly(config);
    }
  } catch (e) {
    if (e instanceof GateRefusal) {
      console.error(`[multirun] REFUS : ${e.message}`);
      process.exit(3);
    }
    console.error(`[multirun] config invalide : ${e.message}`);
    process.exit(2);
  }

  console.log(`[multirun] ${opts.runs} run(s)${opts.smoke ? " (SMOKE mock)" : ` réel(s) executor=${config.executor} judge=${config.judge}`}, périmètre ${config.case_ids.length} cases, tolérance spread=${opts.tolerance}`);

  const runRates = [];
  const runCoverages = [];
  for (let i = 1; i <= opts.runs; i++) {
    console.log(`\n[multirun] ── run ${i}/${opts.runs} ──`);
    const { rates, coverage } = await measureRun(config, opts.smoke);
    runRates.push(rates ?? { global: null, byCategory: {} });
    runCoverages.push(coverage);
    if (rates) {
      const catStr = Object.entries(rates.byCategory).map(([c, v]) => `${c}=${fmtPct(v)}`).join(" ");
      console.log(`[multirun] run ${i} : global=${fmtPct(rates.global)} | ${catStr}`);
    }
  }

  const agg = aggregateRuns(runRates);
  const stability = assessStability(agg, { tolerance: opts.tolerance, minRuns: opts.runs });
  const coverage = summarizeCoverage(runCoverages, config.case_ids.length);
  const reco = recommend({ stability, coverage, requestedRuns: opts.runs });

  console.log("\n[multirun] ═══ STABILITÉ (spread = max-min sur les runs mesurés) ═══");
  const line = (key, s) => console.log(
    `[multirun]   ${key.padEnd(12)} n=${s.n}/${s.n + s.nNull} median=${fmtPct(s.median)} min=${fmtPct(s.min)} max=${fmtPct(s.max)} spread=${s.spread == null ? "n/a" : (s.spread * 100).toFixed(1) + "pts"} stddev=${s.stddev == null ? "n/a" : (s.stddev * 100).toFixed(1) + "pts"}`,
  );
  line("global", agg.global);
  for (const [cat, s] of Object.entries(agg.byCategory)) line(cat, s);

  console.log(`\n[multirun] STABLE = ${stability.stable ? "OUI" : "NON"} (tolérance spread ${opts.tolerance})`);
  for (const v of stability.violations) {
    console.log(`[multirun]   ✗ ${v.key} : ${v.reason}${v.spread != null ? ` spread=${(v.spread * 100).toFixed(1)}pts > ${(v.tolerance * 100).toFixed(1)}pts` : ""}${v.reason === "insufficient_valid_runs" ? ` (${v.n}/${v.minRuns} runs valides)` : ""}`);
  }

  console.log(`\n[multirun] COUVERTURE : ${coverage.validRuns}/${opts.runs} runs valides, ${coverage.fullyCovered} à couverture pleine, min éligibles=${coverage.minEligible ?? "n/a"}/${coverage.expectedTotal}, non-mesurés cumulés=${coverage.totalUncovered}`);
  console.log(`\n[multirun] ➜ RECOMMANDATION : ${reco.recommendation}`);
  if (reco.reasons.length) for (const r of reco.reasons) console.log(`[multirun]     - ${r}`);
  if (reco.recommendation === "ELIGIBLE_TO_WIRE") {
    console.log("[multirun]   (signal stable + couverture pleine → on PEUT proposer un seuil bloquant-CI ; décision Bibi)");
  } else {
    console.log("[multirun]   (gate RESTE ADVISORY — ne pas câbler de seuil bloquant tant que ci-dessus non résolu)");
  }
  process.exit(0);
}

// Exécution directe seulement (pas à l'import par les tests).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
