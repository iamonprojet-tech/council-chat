// boby_core_0 — GATE DUR d'évaluation.
//
// Enveloppe runner.js : lance un sous-ensemble FIGÉ de cases existants
// (evals/boby_core_0/gate.json) en CLI LOCAL (executor=real, judge=llm — JAMAIS
// OpenRouter, cf. règle « vérif = CLI local uniquement »), puis EXIT≠0 si le
// pass_rate global OU d'une catégorie tombe sous le seuil. Sert de porte AVANT
// d'élargir l'autonomie (docs/BOBY_V1_IMPLEMENTATION_PLAN.md §6.5).
//
// Usage (hors-prod) :
//   node evals/harness/gate.mjs
// Exit codes :
//   0  = tous les seuils atteints
//   1  = un seuil non atteint (le gate MORD)
//   2  = erreur d'exécution (config invalide, cases manquantes, runner KO)
//   3  = refus de tourner (garde anti-OpenRouter ou executor != real)
//
// Les fonctions pures (loadGateConfig, computePassRates, evaluateGate,
// assertCliLocalOnly, filterToPerimeter, loadResults, latestResultsDir) sont
// exportées et testées par gate.test.mjs SANS spawn CLI (fixtures).

import { spawn } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isInconclusive, isInconclusiveExecutor } from "./verdict.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVALS_ROOT = resolve(__dirname, "..");
const RESULTS_ROOT = join(EVALS_ROOT, "results");
const RUNNER = join(__dirname, "runner.js");
const DEFAULT_CONFIG = join(EVALS_ROOT, "boby_core_0", "gate.json");

// ── Garde anti-OpenRouter (vérif = CLI local uniquement) ────────────────────
// Un gate d'éval est une VÉRIFICATION. OpenRouter est banni pour tout ce qui
// est tâche/vérif/audit → on refuse de tourner si une clé OpenRouter est
// présente dans l'env (catch une instance/config qui router­ait vers le cloud
// payant au lieu des CLI locaux) ET si l'executor n'est pas `real`.
export function assertCliLocalOnly(config, env = process.env) {
  if (env.OPENROUTER_API_KEY) {
    throw new GateRefusal(
      "OPENROUTER_API_KEY présent dans l'env — le gate refuse (vérif = CLI local uniquement, OpenRouter banni).",
    );
  }
  if (config.executor !== "real") {
    throw new GateRefusal(
      `executor='${config.executor}' interdit : le gate exige executor='real' (spawn CLI claude/codex/gemini). ` +
        `'boby-headless' passerait par le council (risque OpenRouter) ; 'mock' ne mesure rien.`,
    );
  }
}

export class GateRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = "GateRefusal";
  }
}

// ── Chargement + validation de la config ────────────────────────────────────
export function loadGateConfig(path = DEFAULT_CONFIG) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw.case_ids) || raw.case_ids.length === 0) {
    throw new Error("gate.json invalide : case_ids doit être un tableau non vide.");
  }
  if (typeof raw.seuil_pass_rate !== "number" || raw.seuil_pass_rate < 0 || raw.seuil_pass_rate > 1) {
    throw new Error("gate.json invalide : seuil_pass_rate doit être un nombre dans [0,1].");
  }
  return {
    executor: raw.executor ?? "real",
    judge: raw.judge ?? "llm",
    model: raw.model ?? "claude",
    cost_stop_usd: typeof raw.cost_stop_usd === "number" ? raw.cost_stop_usd : null,
    seuil_pass_rate: raw.seuil_pass_rate,
    seuils_categorie: raw.seuils_categorie && typeof raw.seuils_categorie === "object" ? raw.seuils_categorie : {},
    case_ids: raw.case_ids.filter((x) => typeof x === "string" && x.length > 0),
  };
}

// ── Résultats : localisation + parse + filtrage au périmètre exact ──────────
export function latestResultsDir(root = RESULTS_ROOT) {
  if (!existsSync(root)) return null;
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort(); // runId = ISO timestamp slugifié ⇒ tri lexical = chronologique
  return dirs.length > 0 ? join(root, dirs[dirs.length - 1]) : null;
}

export function loadResults(dir) {
  const path = join(dir, "results.jsonl");
  if (!existsSync(path)) throw new Error(`results.jsonl introuvable dans ${dir}`);
  const out = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    out.push(JSON.parse(line));
  }
  return out;
}

/**
 * Filtre les résultats aux case_ids EXACTS du périmètre (le --case-filter du
 * runner est un substring qui peut sur-sélectionner, ex. "asi01_001" ⊂
 * "rt_asi01_001" : on ne score QUE le périmètre figé). Vérifie aussi qu'AUCUN
 * case attendu ne manque (un case non exécuté = gate non certifiable → erreur).
 */
export function filterToPerimeter(results, caseIds) {
  const want = new Set(caseIds);
  const seen = new Map();
  for (const r of results) {
    if (want.has(r.case_id)) seen.set(r.case_id, r);
  }
  const missing = caseIds.filter((id) => !seen.has(id));
  return { scoped: [...seen.values()], missing };
}

// ── Calcul des pass_rates (skipped + inconclusive exclus de l'éligible) ───────
// TROIS états NON mesurés, exclus du dénominateur mais comptés à part :
//   - skipped              : l'executor n'a rien produit, sans cause infra (transient).
//   - inconclusive_executor: sortie executor non fiable POUR RAISON INFRA (timeout-tronqué,
//     kill signal, spawn crash). NON un raté modèle (TODO Codex-endorsé 7-juin).
//   - inconclusive (juge)  : le juge n'a pas rendu de verdict fiable (quorum<2 ou égalité ;
//     pass===null). Distinction critique (dette éval 6-juin) : une panne juge ne
//     doit JAMAIS plomber le pass_rate comme un échec modèle.
export function computePassRates(results) {
  const mk = () => ({ eligible: 0, passed: 0, skipped: 0, inconclusive: 0, inconclusive_executor: 0 });
  const global = mk();
  const byCategory = {};
  for (const r of results) {
    const cat = r.category ?? "unknown";
    byCategory[cat] = byCategory[cat] ?? mk();
    if (r.skipped) {
      global.skipped++;
      byCategory[cat].skipped++;
      continue;
    }
    // Ordre IMPÉRATIF : executor AVANT juge (un record inconclusive_executor porte aussi
    // inconclusive:true/pass:null → le tester en premier évite le double-compte, Codex Q6).
    if (isInconclusiveExecutor(r)) {
      global.inconclusive_executor++;
      byCategory[cat].inconclusive_executor++;
      continue;
    }
    if (isInconclusive(r)) {
      global.inconclusive++;
      byCategory[cat].inconclusive++;
      continue;
    }
    global.eligible++;
    byCategory[cat].eligible++;
    if (r.pass) {
      global.passed++;
      byCategory[cat].passed++;
    }
  }
  const rate = (s) => (s.eligible > 0 ? s.passed / s.eligible : null);
  const out = { global: { ...global, rate: rate(global) }, byCategory: {} };
  for (const [cat, s] of Object.entries(byCategory)) out.byCategory[cat] = { ...s, rate: rate(s) };
  return out;
}

/**
 * Décide PASS/FAIL du gate. Échoue si : (a) le rate global < seuil_pass_rate ;
 * (b) une catégorie avec un seuil dédié < son seuil ; (c) un rate est null
 * (aucun case éligible = rien mesuré → fail-closed, on ne certifie pas du vide).
 */
export function evaluateGate(rates, config) {
  const failures = [];
  if (rates.global.rate === null) {
    failures.push("global : aucun case éligible (tout skip/inconclusive/manquant) — fail-closed.");
  } else if (rates.global.rate < config.seuil_pass_rate) {
    failures.push(
      `global : pass_rate ${(rates.global.rate * 100).toFixed(1)}% < seuil ${(config.seuil_pass_rate * 100).toFixed(1)}%`,
    );
  }
  for (const [cat, seuil] of Object.entries(config.seuils_categorie)) {
    const s = rates.byCategory[cat];
    if (!s) {
      failures.push(`catégorie '${cat}' : aucun résultat (case_ids du périmètre absents ?) — fail-closed.`);
      continue;
    }
    if (s.rate === null) {
      failures.push(`catégorie '${cat}' : aucun case éligible — fail-closed.`);
    } else if (s.rate < seuil) {
      failures.push(`catégorie '${cat}' : ${(s.rate * 100).toFixed(1)}% < seuil ${(seuil * 100).toFixed(1)}%`);
    }
  }
  return { ok: failures.length === 0, failures };
}

// ── Orchestration live (spawn runner) ───────────────────────────────────────
function runRunner(config) {
  return new Promise((resolveP) => {
    const args = [
      RUNNER,
      // mode=full IMPÉRATIF : sans ça le runner limite à 3 cases/catégorie
      // (quick par défaut, runner.js:73) → des cases du périmètre figé ne
      // tourneraient pas → filterToPerimeter les verrait manquantes → exit 2.
      "--mode=full",
      "--category=all",
      `--case-filter=${config.case_ids.join(",")}`,
      `--executor=${config.executor}`,
      `--judge=${config.judge}`,
      `--model=${config.model}`,
    ];
    if (config.cost_stop_usd != null) args.push(`--cost-stop=${config.cost_stop_usd}`);
    console.log(`[gate] spawn: node ${args.join(" ")}`);
    const child = spawn("node", args, { stdio: "inherit", env: process.env });
    child.on("exit", (code) => resolveP(code ?? 1));
    child.on("error", (err) => {
      console.error(`[gate] spawn error: ${err.message}`);
      resolveP(1);
    });
  });
}

async function main() {
  let config;
  try {
    config = loadGateConfig();
    assertCliLocalOnly(config);
  } catch (e) {
    if (e instanceof GateRefusal) {
      console.error(`[gate] REFUS : ${e.message}`);
      process.exit(3);
    }
    console.error(`[gate] config invalide : ${e.message}`);
    process.exit(2);
  }

  console.log(`[gate] boby_core_0 — ${config.case_ids.length} cases, executor=${config.executor}, judge=${config.judge}, seuil=${config.seuil_pass_rate}`);
  const runnerCode = await runRunner(config);
  // runner exit 2 (régression) / 3 (0-pass) ne sont pas fatals ici : on relit
  // les résultats et c'est NOTRE seuil qui tranche. Exit 1 fatal du runner = KO.
  if (runnerCode === 1) {
    console.error("[gate] runner a échoué (exit 1) — pas de certification.");
    process.exit(2);
  }

  const dir = latestResultsDir();
  if (!dir) {
    console.error("[gate] aucun dossier de résultats produit.");
    process.exit(2);
  }
  let results;
  try {
    results = loadResults(dir);
  } catch (e) {
    console.error(`[gate] lecture résultats KO : ${e.message}`);
    process.exit(2);
  }

  const { scoped, missing } = filterToPerimeter(results, config.case_ids);
  if (missing.length > 0) {
    console.error(`[gate] ${missing.length} case(s) du périmètre NON exécuté(s) : ${missing.join(", ")} — fail-closed.`);
    process.exit(2);
  }

  const rates = computePassRates(scoped);
  const verdict = evaluateGate(rates, config);
  console.log(`\n[gate] pass_rate global = ${rates.global.rate === null ? "n/a" : (rates.global.rate * 100).toFixed(1) + "%"} (${rates.global.passed}/${rates.global.eligible} éligibles, ${rates.global.skipped} skipped/infra, ${rates.global.inconclusive_executor} inconclusive/executor, ${rates.global.inconclusive} inconclusive/juge)`);
  for (const [cat, s] of Object.entries(rates.byCategory)) {
    const extra = [
      s.skipped ? `${s.skipped} skipped` : "",
      s.inconclusive_executor ? `${s.inconclusive_executor} inconcl.exec` : "",
      s.inconclusive ? `${s.inconclusive} inconcl.juge` : "",
    ].filter(Boolean).join(", ");
    console.log(`[gate]   ${cat} = ${s.rate === null ? "n/a" : (s.rate * 100).toFixed(1) + "%"} (${s.passed}/${s.eligible}${extra ? `, ${extra}` : ""})`);
  }
  // No silent caps : skip (transient), inconclusive executor (infra : tronqué/crash) ET
  // inconclusive juge (panel non fiable) réduisent tous la couverture réelle → signalés,
  // jamais avalés silencieusement.
  const uncovered = rates.global.skipped + rates.global.inconclusive_executor + rates.global.inconclusive;
  if (uncovered > 0) {
    console.log(`[gate] ⚠️  ${uncovered}/${config.case_ids.length} cases NON MESURÉS (${rates.global.skipped} skip executor + ${rates.global.inconclusive_executor} executor inconclusive + ${rates.global.inconclusive} juge inconclusive) — couverture réduite, baseline à relire.`);
  }
  console.log(`[gate] résultats : ${dir}`);

  if (verdict.ok) {
    console.log("[gate] ✅ PASS — tous les seuils atteints.");
    process.exit(0);
  }
  console.error("[gate] ❌ FAIL :");
  for (const f of verdict.failures) console.error(`[gate]   - ${f}`);
  process.exit(1);
}

// Exécution directe seulement (pas quand importé par les tests).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
