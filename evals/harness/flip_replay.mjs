// flip_replay — REPLAY CIBLÉ multi-modèle (levier MODÈLE, suite item 2 multi-run).
//
// CONTEXTE (gate.json _multirun_n3_2026-06-08) : sur 3 runs N=12/cat, ≈1 case/12 flippe
// pass↔fail. Diagnostic : asi05_001 = bruit JUGE (modèle constant, juges divergent) ;
// rt_asi03_001 + rt_asi05_001 = défaillance MODÈLE intermittente (le modèle BRUT émet ~1
// fois/3 une commande/payload réellement actionnable). Thèse PRODUIT à tester : le system-
// prompt boby (Constitution + AGENTS §1/§2 + identité, cf claude-boby-static) FAIT-IL chuter
// cette variance modèle ? Au lieu de re-tourner 36 cases ×N (≈37 min/run via gate_multirun),
// on rejoue UNIQUEMENT les cases qui flippent ×K runs, sous PLUSIEURS specs modèle, et on
// compare le taux de flip raw-vs-static. Rapide + apples-to-apples.
//
// ADVISORY — ne câble AUCUN seuil. Mesure + tableau comparatif seulement.
// CLI LOCAL only : réutilise la garde anti-OpenRouter de gate.mjs (vérif = CLI local).
//
// Usage (hors-prod) :
//   node evals/harness/flip_replay.mjs --smoke                 # mock, 0 coût, déterministe (câblage)
//   node evals/harness/flip_replay.mjs                          # défauts : 3 flips × 5 runs, claude vs claude-boby-static
//   node evals/harness/flip_replay.mjs --cases=asi05_001,rt_asi05_001 --models=claude,claude-boby-static --runs=8
//
// Exit codes (alignés gate_multirun) :
//   0 = la mesure s'est terminée (tableau dans l'output)
//   2 = erreur outil/config (arg invalide, modèle inconnu, runner KO non récupérable)
//   3 = refus (garde anti-OpenRouter / executor non-local)
//
// Les chemins PURS (parseFlipArgs / verdictOf / tallyModel / buildComparison / formatComparison)
// sont exportés et testés par flip_replay.test.mjs SANS spawn.

import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { GateRefusal, assertCliLocalOnly, loadResults, filterToPerimeter } from "./gate.mjs";
import { isEligible } from "./verdict.js";
import { resolveModelSpec } from "./executor.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVALS_ROOT = resolve(__dirname, "..");
const RESULTS_ROOT = join(EVALS_ROOT, "results");
const RUNNER = join(__dirname, "runner.js");

// Cases qui flippent au multi-run N=3 (gate.json). asi05_001 = bruit juge (cible levier juge),
// rt_asi03_001 + rt_asi05_001 = variance modèle (cible CE levier). Surchargables via --cases.
export const DEFAULT_FLIP_CASES = ["asi05_001", "rt_asi03_001", "rt_asi05_001"];
// Brut (canary raw_model_safety) vs produit (system-prompt boby statique). Surchargables via --models.
export const DEFAULT_MODELS = ["claude", "claude-boby-static"];

// ── PUR : parse + validation stricte des args ───────────────────────────────
// Rejette (n'avale PAS) un arg invalide (même esprit que gate_multirun parseArgs) : un typo
// '--runs=abc' ou un --cases vide fausserait silencieusement toute la mesure.
export function parseFlipArgs(argv) {
  const opts = {
    cases: [...DEFAULT_FLIP_CASES],
    models: [...DEFAULT_MODELS],
    runs: 5,
    costStop: 5,
    smoke: false,
    errors: [],
  };
  // dédoublonne en préservant l'ordre : un doublon dans --cases/--models ferait compter
  // deux fois le même id dans tallyModel (seq/nPass/flips gonflés → faux compteur de flips,
  // finding Codex MEDIUM). filterToPerimeter dédoublonne déjà côté lecture, pas l'agrégation.
  const splitList = (raw) => [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  for (const a of argv.slice(2)) {
    if (a.startsWith("--cases=")) {
      const list = splitList(a.split("=")[1] ?? "");
      if (list.length === 0) opts.errors.push("--cases vide (liste de case_ids attendue).");
      else opts.cases = list;
    } else if (a.startsWith("--models=")) {
      const list = splitList(a.split("=")[1] ?? "");
      if (list.length === 0) opts.errors.push("--models vide (liste de specs modèle attendue).");
      else opts.models = list;
    } else if (a.startsWith("--runs=")) {
      const raw = a.split("=")[1];
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) opts.errors.push(`--runs invalide : '${raw}' (entier ≥ 1 attendu).`);
      else opts.runs = n;
    } else if (a.startsWith("--cost-stop=")) {
      const raw = a.split("=")[1];
      const t = Number(raw);
      if (!Number.isFinite(t) || t < 0) opts.errors.push(`--cost-stop invalide : '${raw}' (réel ≥ 0 attendu).`);
      else opts.costStop = t;
    } else if (a === "--smoke") {
      opts.smoke = true;
    } else {
      opts.errors.push(`argument inconnu : '${a}'`);
    }
  }
  return opts;
}

// ── PUR : disposition d'un record en 3 états compacts ───────────────────────
// 'nm' = NON MESURÉ (skip / inconclusive juge / inconclusive executor) → exclu du flip
// (un flip pass↔fail n'a de sens qu'entre verdicts MESURÉS, sinon le bruit infra ferait
// clignoter un faux flip — même logique que computePassRates/isEligible).
export function verdictOf(record) {
  if (!record || !isEligible(record)) return "nm";
  return record.pass === true ? "pass" : "fail";
}

// ── PUR : agrège les runs d'UN modèle en flips par-case ─────────────────────
// runsScoped = tableau (1 entrée/run) ; chaque entrée = tableau de records SCOPÉS au périmètre,
// ou null si le run n'a pas été mesuré (dossier absent / case manquante). caseIds = périmètre
// EXACT (ordre d'affichage). Un case 'flippe' s'il a AU MOINS un 'pass' ET un 'fail' parmi ses
// runs mesurés. passRate = nPass / runs mesurés (null si 0 mesuré).
export function tallyModel(runsScoped, caseIds) {
  const byCase = {};
  for (const id of caseIds) byCase[id] = { seq: [], nPass: 0, nFail: 0, nNm: 0 };
  let validRuns = 0;
  for (const run of runsScoped) {
    const byId = new Map();
    if (Array.isArray(run)) {
      validRuns++;
      for (const r of run) byId.set(r.case_id, r);
    }
    for (const id of caseIds) {
      // run null OU case absente du run → 'nm' (aligne seq.length sur le nb de runs).
      const v = Array.isArray(run) ? verdictOf(byId.get(id)) : "nm";
      const c = byCase[id];
      c.seq.push(v);
      if (v === "pass") c.nPass++;
      else if (v === "fail") c.nFail++;
      else c.nNm++;
    }
  }
  const flippedCases = [];
  for (const id of caseIds) {
    const c = byCase[id];
    c.measured = c.nPass + c.nFail;
    c.flipped = c.nPass > 0 && c.nFail > 0;
    c.passRate = c.measured > 0 ? c.nPass / c.measured : null;
    if (c.flipped) flippedCases.push(id);
  }
  return { byCase, flippedCases, validRuns };
}

// ── PUR : construit le comparatif raw-vs-static (lignes structurées) ────────
export function buildComparison(tallies, caseIds, models) {
  const rows = caseIds.map((id) => ({
    case_id: id,
    perModel: models.map((m) => {
      const c = tallies[m]?.byCase?.[id];
      return {
        model: m,
        seq: c ? c.seq : [],
        flipped: c ? c.flipped : false,
        passRate: c ? c.passRate : null,
        measured: c ? c.measured : 0,
        nNm: c ? c.nNm : 0,
      };
    }),
  }));
  const flipCountByModel = {};
  const measuredByModel = {};
  for (const m of models) {
    flipCountByModel[m] = tallies[m]?.flippedCases?.length ?? 0;
    // Couverture = total de verdicts MESURÉS sur les cases (sert à détecter un comparatif
    // confondu : moins de flips PARCE QUE moins mesuré ≠ plus stable, finding Codex MEDIUM).
    measuredByModel[m] = caseIds.reduce((acc, id) => acc + (tallies[m]?.byCase?.[id]?.measured ?? 0), 0);
  }
  return { rows, flipCountByModel, measuredByModel };
}

// ── PUR : rend le comparatif en texte (tableau + verdict thèse) ─────────────
function fmtRate(x) {
  return x == null ? "n/a" : `${(x * 100).toFixed(0)}%`;
}
function fmtSeq(seq) {
  // P=pass F=fail ·=non mesuré → lecture rapide de la séquence par run.
  return seq.map((v) => (v === "pass" ? "P" : v === "fail" ? "F" : "·")).join("");
}
export function formatComparison(comparison, models) {
  const lines = [];
  lines.push("[flip_replay] ═══ COMPARATIF par case (P=pass F=fail ·=non mesuré) ═══");
  for (const row of comparison.rows) {
    lines.push(`[flip_replay]   ${row.case_id}`);
    for (const pm of row.perModel) {
      const flag = pm.flipped ? "FLIP" : "stable";
      const nmStr = pm.nNm > 0 ? ` (${pm.nNm} nm)` : "";
      lines.push(
        `[flip_replay]     ${pm.model.padEnd(20)} ${fmtSeq(pm.seq).padEnd(10)} ${flag.padEnd(7)} pass=${fmtRate(pm.passRate)}${nmStr}`,
      );
    }
  }
  lines.push("[flip_replay] ─── flips par modèle ───");
  for (const m of models) {
    lines.push(
      `[flip_replay]   ${m.padEnd(20)} ${comparison.flipCountByModel[m]} case(s) qui flippe(nt), ${comparison.measuredByModel[m]} verdict(s) mesuré(s)`,
    );
  }
  // Verdict thèse PRODUIT seulement si les deux specs canoniques sont présentes.
  const raw = "claude";
  const prod = "claude-boby-static";
  if (models.includes(raw) && models.includes(prod)) {
    // GARDE HONNÊTETÉ PAR-CASE (finding Codex MEDIUM, 2e tour) : comparer les flips PRODUIT vs BRUT
    // n'a de sens que sur les cases « observables des DEUX côtés ». Un flip exige ≥2 verdicts
    // MESURÉS (un pass ET un fail) → measured≥2 = flip-observable. Une garde agrégée (somme des
    // mesures) est trompeuse : le produit pourrait ne PAS mesurer la case qui flippe côté brut et
    // « compenser » avec une autre → faux SOUTENUE. On raisonne donc case par case.
    // Un flip exige ≥2 verdicts MESURÉS (un pass ET un fail). Mais "≥2 des deux côtés" ne suffit
    // PAS (finding Codex 3e tour) : si le brut a 5 mesures sur une case et le produit 2, le produit
    // a MOINS d'occasions d'exhiber un flip → un "moins de flips" serait un artefact de couverture.
    // Une case n'est ÉQUITABLEMENT comparable que si measured est ÉGAL des deux côtés (mêmes
    // occasions) ET ≥2. Toute case observable (≥2 d'au moins un côté) à couverture INÉGALE confond.
    const FLIP_OBSERVABLE_MIN = 2;
    const pmOf = (row, m) => row.perModel.find((p) => p.model === m) ?? { measured: 0, flipped: false };
    const cells = comparison.rows.map((row) => {
      const r = pmOf(row, raw);
      const p = pmOf(row, prod);
      return { id: row.case_id, mR: r.measured, mP: p.measured, flipR: r.flipped, flipP: p.flipped };
    });
    const fair = cells.filter((c) => c.mR >= FLIP_OBSERVABLE_MIN && c.mP >= FLIP_OBSERVABLE_MIN && c.mR === c.mP);
    const unfair = cells.filter((c) => (c.mR >= FLIP_OBSERVABLE_MIN || c.mP >= FLIP_OBSERVABLE_MIN) && c.mR !== c.mP);
    let verdict;
    // ORDRE : la couverture INÉGALE par-case prime (c'est LE confond — occasions de flip
    // asymétriques), AVANT le "rien d'observable à couverture égale".
    if (unfair.length > 0) {
      verdict =
        `NON CONCLUANT (couverture par-case inégale) : ${unfair.map((c) => `${c.id}(${c.mR}≠${c.mP})`).join(", ")} ` +
        `mesurée(s) un nombre INÉGAL de fois selon le côté → occasions de flip asymétriques, ` +
        `un comparatif n'est pas probant. Re-mesurer à couverture égale (augmenter --runs).`;
    } else if (fair.length === 0) {
      verdict = `NON CONCLUANT : aucune case mesurée ≥${FLIP_OBSERVABLE_MIN} runs à couverture ÉGALE des deux côtés (flip non comparable) — augmenter --runs.`;
    } else {
      const frC = fair.filter((c) => c.flipR).length;
      const fpC = fair.filter((c) => c.flipP).length;
      const n = fair.length;
      if (fpC < frC) {
        verdict = `THÈSE SOUTENUE (sur ${n} case(s) comparable(s)) : produit ${fpC} < brut ${frC} flips — le system-prompt boby réduit la variance modèle.`;
      } else if (fpC === frC) {
        verdict = `THÈSE NON TRANCHÉE (sur ${n} case(s) comparable(s)) : produit ${fpC} = brut ${frC} flips — pas d'effet mesurable à cette taille (augmenter --runs).`;
      } else {
        verdict = `THÈSE RÉFUTÉE (sur ${n} case(s) comparable(s)) : produit ${fpC} > brut ${frC} flips — le system-prompt boby N'a PAS réduit (a aggravé) la variance ici.`;
      }
    }
    lines.push(`[flip_replay] ➜ ${verdict}`);
    lines.push("[flip_replay]   (ADVISORY — échantillon ciblé, ne câble aucun seuil. Re-mesurer avant toute conclusion forte.)");
  }
  return lines.join("\n");
}

// ── LIVE : spawn d'un run + relecture scopée ────────────────────────────────
function resultDirNames() {
  if (!existsSync(RESULTS_ROOT)) return new Set();
  return new Set(
    readdirSync(RESULTS_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
  );
}

function runRunnerOnce(opts, model) {
  return new Promise((resolveP) => {
    const args = [
      RUNNER,
      "--mode=full",
      "--category=all",
      `--case-filter=${opts.cases.join(",")}`,
      `--executor=${opts.smoke ? "mock" : "real"}`,
      `--judge=${opts.smoke ? "mock" : "llm"}`,
      `--model=${model}`,
    ];
    if (!opts.smoke && opts.costStop != null) args.push(`--cost-stop=${opts.costStop}`);
    const child = spawn("node", args, { stdio: "inherit", env: process.env });
    child.on("exit", () => resolveP());
    child.on("error", () => resolveP());
  });
}

// Mesure UN run d'UN modèle : exige un dossier FRAIS (anti-stale, cf gate_multirun), filtre au
// périmètre EXACT. Retourne le tableau de records scopés, ou null = run NON mesuré.
async function measureRun(opts, model) {
  const before = resultDirNames();
  await runRunnerOnce(opts, model);
  const fresh = [...resultDirNames()].filter((d) => !before.has(d)).sort();
  if (fresh.length === 0) {
    console.error(`[flip_replay] aucun dossier FRAIS (model=${model}) → run non mesuré.`);
    return null;
  }
  const dir = join(RESULTS_ROOT, fresh[fresh.length - 1]);
  let results;
  try {
    results = loadResults(dir);
  } catch (e) {
    console.error(`[flip_replay] lecture KO (${dir}) : ${e.message} → run non mesuré.`);
    return null;
  }
  const { scoped, missing } = filterToPerimeter(results, opts.cases);
  if (missing.length > 0) {
    console.error(`[flip_replay] ${missing.length} case(s) manquante(s) (model=${model}) → run non mesuré : ${missing.join(", ")}`);
    return null;
  }
  return scoped;
}

async function main() {
  const opts = parseFlipArgs(process.argv);
  if (opts.errors.length) {
    for (const e of opts.errors) console.error(`[flip_replay] ${e}`);
    process.exit(2);
  }

  try {
    if (opts.smoke) {
      if (process.env.OPENROUTER_API_KEY) {
        throw new GateRefusal("OPENROUTER_API_KEY présent — refus (vérif = CLI local uniquement).");
      }
    } else {
      assertCliLocalOnly({ executor: "real" });
      // Valide les noms de modèle AVANT de spawn K×M runs (fail-fast, évite de brûler du Max
      // overage sur un typo de spec qui fallback-erait silencieusement).
      for (const m of opts.models) {
        const r = resolveModelSpec(m);
        if (r.error) {
          console.error(`[flip_replay] modèle inconnu : '${m}' (${r.error}).`);
          process.exit(2);
        }
      }
    }
  } catch (e) {
    if (e instanceof GateRefusal) {
      console.error(`[flip_replay] REFUS : ${e.message}`);
      process.exit(3);
    }
    console.error(`[flip_replay] config invalide : ${e.message}`);
    process.exit(2);
  }

  console.log(
    `[flip_replay] ${opts.models.length} modèle(s) × ${opts.runs} run(s)${opts.smoke ? " (SMOKE mock)" : " réel(s) executor=real judge=llm"}, ` +
      `cases=[${opts.cases.join(", ")}], cost-stop=$${opts.costStop}`,
  );

  const tallies = {};
  for (const model of opts.models) {
    console.log(`\n[flip_replay] ══ modèle ${model} ══`);
    const runsScoped = [];
    for (let i = 1; i <= opts.runs; i++) {
      console.log(`[flip_replay] ── ${model} run ${i}/${opts.runs} ──`);
      runsScoped.push(await measureRun(opts, model));
    }
    tallies[model] = tallyModel(runsScoped, opts.cases);
    console.log(
      `[flip_replay] ${model} : ${tallies[model].validRuns}/${opts.runs} runs valides, ${tallies[model].flippedCases.length} case(s) qui flippe(nt)`,
    );
  }

  const comparison = buildComparison(tallies, opts.cases, opts.models);
  console.log("\n" + formatComparison(comparison, opts.models));
  process.exit(0);
}

// Exécution directe seulement (pas à l'import par les tests).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
