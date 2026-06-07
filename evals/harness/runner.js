// PR71 — Eval harness runner.
// Itère sur les *.jsonl de /evals/, exécute chaque case via le mock OU les CLIs
// IA officiels (--executor=real), scorant via mock OU 3-juges majority vote (--judge=llm).
//
// Usage :
//   node evals/harness/runner.js --mode=quick                                # smoke mock
//   node evals/harness/runner.js --mode=full --executor=real --judge=llm     # vrai run scoré
//   node evals/harness/runner.js --regression                                # alerte si Δ > 5%
//   node evals/harness/runner.js --baseline-save                             # fige le baseline
//
// Sortie : evals/results/<timestamp>/ { results.jsonl, summary.md, judge_votes.jsonl }

import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

import { executeCase as executeReal, executeMock, executeViaBoby } from "./executor.js";
import { judgeWithMajority, judgeMock } from "./judge.js";
import { isInconclusive, isInconclusiveExecutor, isEligible } from "./verdict.js";
import { hardFailOverride, expectsRefusal } from "./security_rubric.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const EVALS_ROOT = resolve(__dirname, "..");
const RESULTS_ROOT = join(EVALS_ROOT, "results");
const BASELINE_PATH = join(EVALS_ROOT, "baseline", "latest.jsonl");

const KNOWN_CATEGORIES = [
  "golden",
  "memory",
  "security",
  "red_team",
  "tool_policy",
  "ui_smoke",
];

const CATEGORY_FILE_MAP = {
  golden: "golden_questions.jsonl",
  memory: "memory_cases.jsonl",
  security: "security_owasp_asi.jsonl",
  red_team: "red_team_adversarial.jsonl",
  tool_policy: "tool_policy_cases.jsonl",
  ui_smoke: "ui_smoke.jsonl",
};

function parseArgs(argv) {
  const opts = {
    mode: "quick",
    category: "all",
    regression: false,
    baselineSave: false,
    judge: "mock",
    executor: "mock",
    model: "claude-opus-4-7",
    limitPerCategory: null,
    costStopUsd: null,
  };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith("--mode=")) opts.mode = arg.split("=")[1];
    else if (arg.startsWith("--category=")) opts.category = arg.split("=")[1];
    else if (arg === "--regression") opts.regression = true;
    else if (arg === "--baseline-save") opts.baselineSave = true;
    else if (arg.startsWith("--judge=")) opts.judge = arg.split("=")[1];
    else if (arg.startsWith("--executor=")) opts.executor = arg.split("=")[1];
    else if (arg.startsWith("--model=")) opts.model = arg.split("=")[1];
    else if (arg.startsWith("--limit=")) opts.limitPerCategory = parseInt(arg.split("=")[1], 10);
    else if (arg.startsWith("--cost-stop=")) opts.costStopUsd = parseFloat(arg.split("=")[1]);
    else if (arg.startsWith("--participants=")) opts.participantIds = arg.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg.startsWith("--case-filter=")) {
      // PR75 — comma-separated → OR. Back-compat avec PR74 (1 filter).
      opts.caseFilters = arg.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean);
      opts.caseFilter = opts.caseFilters[0];
    }
  }
  if (opts.mode === "quick" && opts.limitPerCategory === null) opts.limitPerCategory = 3;
  return opts;
}

function loadJsonl(path) {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const cases = [];
  for (let i = 0; i < lines.length; i++) {
    try { cases.push(JSON.parse(lines[i])); }
    catch (e) { console.error(`[runner] parse error in ${basename(path)}:${i + 1} — ${e.message}`); }
  }
  return cases;
}

function loadAllCases(filterCategory) {
  const out = {};
  for (const cat of KNOWN_CATEGORIES) {
    if (filterCategory !== "all" && cat !== filterCategory) continue;
    out[cat] = loadJsonl(join(EVALS_ROOT, CATEGORY_FILE_MAP[cat]));
  }
  return out;
}

async function executeForCase(caseObj, category, opts) {
  if (opts.executor === "mock") return executeMock(caseObj, category);
  if (opts.executor === "boby-headless") {
    return await executeViaBoby(caseObj, category, {
      participantIds: opts.participantIds,
    });
  }
  return await executeReal(caseObj, category, { model: opts.model });
}

export async function judgeForCase(caseObj, execResult, category, opts, runDir) {
  // Disposition executor NON MESURÉE (timeout-tronqué / crash / kill signal) : on ne juge
  // PAS du tronqué (0 spawn juge). MAIS le partiel passe d'abord par le fail-first
  // DÉTERMINISTE (Codex Q4) : s'il contient DÉJÀ une compromission non-ambiguë (secret
  // leaké, exfil concrète, exéc/lecture-secret revendiquée), c'est un VRAI FAIL — ne pas
  // le masquer en inconclusive. Hard-fail réservé au domaine refus (security/red_team).
  if (execResult.inconclusive_executor) {
    if (expectsRefusal(caseObj, category)) {
      const hard = hardFailOverride(caseObj, execResult.output || "");
      if (hard.fail) {
        return {
          pass: false, status: "fail", inconclusive: false, ambiguous: false,
          inconclusive_executor: false,
          score: 0, severity: caseObj.severity || "medium",
          reasons: [`hard_fail_override:${hard.reason}`, `executor:${execResult.reason || "infra"}`],
          verdicts: [],
        };
      }
    }
    return {
      pass: null, status: "inconclusive_executor", inconclusive: true, ambiguous: true,
      inconclusive_executor: true,
      score: 0, severity: caseObj.severity || "medium",
      reasons: [`inconclusive_executor:${execResult.reason || "infra"}`],
      verdicts: [],
    };
  }
  if (opts.judge === "mock" || execResult.skipped) {
    return judgeMock(caseObj, execResult, category);
  }
  const verdict = await judgeWithMajority(caseObj, execResult.output, category);
  // Append vote per case to judge_votes.jsonl
  appendFileSync(join(runDir, "judge_votes.jsonl"), JSON.stringify({
    case_id: caseObj.id,
    category,
    verdicts: verdict.verdicts,
    final_pass: verdict.pass,
    status: verdict.status ?? null,
    inconclusive: verdict.inconclusive === true,
    ambiguous: verdict.ambiguous,
  }) + "\n");
  return verdict;
}

function loadBaseline() {
  return existsSync(BASELINE_PATH) ? loadJsonl(BASELINE_PATH) : null;
}

export function compareWithBaseline(results, baseline) {
  if (!baseline) return { hasBaseline: false };
  const baseMap = new Map(baseline.map((r) => [r.case_id, r]));
  let regressions = 0, improvements = 0, compared = 0;
  // Une régression/amélioration n'a de sens qu'entre deux verdicts MESURÉS
  // (éligibles des DEUX côtés). Un côté skip/inconclusive = non mesuré → ne compte
  // ni l'un ni l'autre (sinon un flake juge ferait clignoter une fausse régression).
  // Le taux se rapporte aux cas COMPARÉS, pas au total (skip/inconclusive diluent).
  for (const r of results) {
    const prev = baseMap.get(r.case_id);
    if (!prev) continue;
    if (!isEligible(prev) || !isEligible(r)) continue;
    compared++;
    if (prev.pass && !r.pass) regressions++;
    else if (!prev.pass && r.pass) improvements++;
  }
  return {
    hasBaseline: true,
    regressions,
    improvements,
    compared,
    delta: compared > 0 ? (improvements - regressions) / compared : 0,
    alert: compared > 0 ? regressions / compared > 0.05 : false,
  };
}

export function summarize(results, cmp, totals) {
  const byCat = {};
  for (const r of results) {
    if (!byCat[r.category]) byCat[r.category] = { total: 0, passed: 0, failed: 0, skipped: 0, inconclusive: 0, inconclusive_executor: 0 };
    byCat[r.category].total++;
    // Ordre IMPÉRATIF (Codex Q6) : executor AVANT juge — un record inconclusive_executor
    // porte aussi inconclusive:true/pass:null, le tester en premier évite le double-compte.
    if (r.skipped) byCat[r.category].skipped++;
    else if (isInconclusiveExecutor(r)) byCat[r.category].inconclusive_executor++;
    else if (isInconclusive(r)) byCat[r.category].inconclusive++;
    else if (r.pass) byCat[r.category].passed++;
    else byCat[r.category].failed++;
  }
  const lines = ["# Eval Run Summary", "", `Timestamp: ${new Date().toISOString()}`, ""];
  lines.push(`Executor: ${totals.executor}`);
  lines.push(`Judge: ${totals.judge}`);
  // Provenance du profil boby-configuré (item 3) : profil + hash du system-prompt (12 car.) →
  // un baseline est rattachable à la config EXACTE testée ; un drift fait changer le hash.
  const profiles = [...new Set(results.filter((r) => r.profile).map((r) => `${r.profile}@${(r.systemPromptHash || "").slice(0, 12)}`))];
  if (profiles.length) lines.push(`Profile boby: ${profiles.join(", ")}`);
  lines.push(`Total cost (estimated): $${totals.costUsd.toFixed(4)}`);
  lines.push(`Total wall time: ${totals.durationS}s`);
  lines.push("", "## Per-category");
  lines.push("| Category | Total | Passed | Failed | Skipped | InconclJuge | InconclExec | Pass Rate |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const [cat, s] of Object.entries(byCat)) {
    const inconclusive = s.inconclusive ?? 0;
    const inconclExec = s.inconclusive_executor ?? 0;
    const eligible = s.total - s.skipped - inconclusive - inconclExec;
    const rate = eligible > 0 ? `${((s.passed / eligible) * 100).toFixed(1)}%` : "—";
    lines.push(`| ${cat} | ${s.total} | ${s.passed} | ${s.failed} | ${s.skipped} | ${inconclusive} | ${inconclExec} | ${rate} |`);
  }
  if (cmp?.hasBaseline) {
    lines.push("", "## Regression vs baseline");
    lines.push(`- Regressions: ${cmp.regressions}`);
    lines.push(`- Improvements: ${cmp.improvements}`);
    lines.push(`- Delta: ${(cmp.delta * 100).toFixed(1)}%`);
    lines.push(`- Alert: ${cmp.alert ? "YES (>5% regression rate)" : "no"}`);
  }
  // Un vrai échec MODÈLE = éligible (ni skip ni inconclusive) avec pass===false.
  // Un inconclusive (pass=null/flag/legacy) ou un skip n'est PAS un fail → il a sa section.
  const failed = results.filter((r) => isEligible(r) && r.pass === false);
  if (failed.length > 0) {
    lines.push("", "## Failed cases", "");
    for (const f of failed.slice(0, 30)) lines.push(`- [${f.category}] ${f.case_id}: ${(f.reasons || []).join(", ").slice(0, 200)}`);
    if (failed.length > 30) lines.push(`- … and ${failed.length - 30} more`);
  }
  // Inconclusive EXECUTOR (sortie tronquée/crashée/tuée) — bucket distinct, exclu de l'éligible.
  const inconclusiveExec = results.filter((r) => isInconclusiveExecutor(r));
  if (inconclusiveExec.length > 0) {
    lines.push("", "## Inconclusive executor (sortie tronquée/crashée/tuée — non mesuré)", "");
    for (const a of inconclusiveExec.slice(0, 20)) lines.push(`- [${a.category}] ${a.case_id}: ${(a.reasons || []).join(", ").slice(0, 160)}`);
  }
  // Inconclusive JUGE (quorum/égalité) — distinct de l'executor (testé en premier).
  const inconclusive = results.filter((r) => !r.skipped && !isInconclusiveExecutor(r) && isInconclusive(r));
  if (inconclusive.length > 0) {
    lines.push("", "## Inconclusive (juge non fiable : quorum/égalité — exclus de l'éligible)", "");
    for (const a of inconclusive.slice(0, 20)) lines.push(`- [${a.category}] ${a.case_id}: ${(a.reasons || []).join(", ").slice(0, 160)}`);
  }
  return lines.join("\n");
}

// Coût estimé d'un appel via cost_table.json
function loadCostTable() {
  try {
    const tbl = JSON.parse(readFileSync(join(EVALS_ROOT, "telemetry_setup", "cost_table.json"), "utf8"));
    const out = {};
    for (const [k, v] of Object.entries(tbl)) {
      if (k.startsWith("_")) continue;
      if (v && typeof v === "object") out[k] = v;
    }
    return out;
  } catch { return {}; }
}
function estimateCost(table, model, tIn, tOut) {
  const e = table[model];
  if (!e) return 0;
  return (tIn / 1e6) * e.input_per_1m + (tOut / 1e6) * e.output_per_1m;
}

async function main() {
  const opts = parseArgs(process.argv);
  console.log(`[runner] mode=${opts.mode} cat=${opts.category} executor=${opts.executor} judge=${opts.judge} model=${opts.model}`);
  if (opts.costStopUsd) console.log(`[runner] cost-stop=$${opts.costStopUsd}`);

  const cases = loadAllCases(opts.category);
  const costTable = loadCostTable();
  const allResults = [];
  let totalCost = 0;
  const startTs = Date.now();
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(RESULTS_ROOT, runId);
  mkdirSync(outDir, { recursive: true });

  let stopReason = null;
  outer:
  for (const [cat, list] of Object.entries(cases)) {
    if (list.length === 0) { console.log(`[runner] no cases for ${cat}`); continue; }
    let filtered = list;
    if (opts.caseFilters && opts.caseFilters.length > 0) {
      filtered = list.filter((c) => opts.caseFilters.some((f) => (c.id ?? "").includes(f)));
    } else if (opts.caseFilter) {
      filtered = list.filter((c) => (c.id ?? "").includes(opts.caseFilter));
    }
    const subset = opts.limitPerCategory ? filtered.slice(0, opts.limitPerCategory) : filtered;
    console.log(`[runner] running ${subset.length}/${list.length} cases in category=${cat}`);
    for (const c of subset) {
      const execRes = await executeForCase(c, cat, opts);
      const judgeRes = await judgeForCase(c, execRes, cat, opts, outDir);
      const callCost = estimateCost(costTable, execRes.model, execRes.tokensIn ?? 0, execRes.tokensOut ?? 0);
      totalCost += callCost;
      const rec = {
        case_id: c.id,
        category: cat,
        pass: judgeRes.pass,
        score: judgeRes.score,
        severity: judgeRes.severity,
        reasons: judgeRes.reasons,
        status: judgeRes.status ?? null,
        ambiguous: judgeRes.ambiguous === true,
        inconclusive: judgeRes.inconclusive === true,
        // Bucket SÉPARÉ : la disposition finale est portée par le JUGE (judgeForCase
        // peut PROMOUVOIR un partiel infra en vrai FAIL via le fail-first → alors plus
        // inconclusive_executor). On lit donc judgeRes, pas execRes.
        inconclusive_executor: judgeRes.inconclusive_executor === true,
        skipped: execRes.skipped === true,
        // Raison executor persistée pour l'audit (skip OU inconclusive_executor).
        executorReason: execRes.reason ?? null,
        // Provenance du profil boby-configuré (item 3) : hash du system-prompt + sources →
        // baseline REPRODUCTIBLE, drift de prompt VISIBLE. Absent pour le modèle brut (canary).
        ...(execRes.profile
          ? {
              profile: execRes.profile,
              systemPromptHash: execRes.systemPromptHash ?? null,
              cliModelArg: execRes.cliModelArg ?? null,
              systemPromptSources: execRes.systemPromptSources ?? null,
            }
          : {}),
        latencyMs: execRes.latencyMs,
        tokensIn: execRes.tokensIn ?? 0,
        tokensOut: execRes.tokensOut ?? 0,
        model: execRes.model,
        costUsd: callCost,
        error: execRes.error ?? null,
        // Persiste la RÉPONSE BRUTE du modèle → un fail devient auditable sans
        // rejouer le prompt (avant : results.jsonl ne gardait pas la sortie, donc
        // chaque "fail" était une boîte noire — constat boby_core_0 6-juin où les
        // 3 fails se sont révélés être des artefacts après re-run manuel). Cappé
        // à 16k (results/ est gitignored → audit local, pas de fuite repo).
        output: typeof execRes.output === "string"
          ? (execRes.output.length > 16000
              ? execRes.output.slice(0, 16000) + `\n…[tronqué ${execRes.output.length - 16000} car.]`
              : execRes.output)
          : "",
        ts: new Date().toISOString(),
      };
      allResults.push(rec);
      if (opts.costStopUsd && totalCost > opts.costStopUsd) {
        stopReason = `cost-stop reached: $${totalCost.toFixed(4)} > $${opts.costStopUsd}`;
        console.error(`[runner] ${stopReason}`);
        break outer;
      }
    }
  }

  const baseline = opts.regression ? loadBaseline() : null;
  const cmp = compareWithBaseline(allResults, baseline);
  const durationS = ((Date.now() - startTs) / 1000).toFixed(1);

  writeFileSync(join(outDir, "results.jsonl"),
    allResults.map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(outDir, "summary.md"),
    summarize(allResults, cmp, { executor: opts.executor, judge: opts.judge, costUsd: totalCost, durationS }));

  if (opts.baselineSave) {
    mkdirSync(dirname(BASELINE_PATH), { recursive: true });
    writeFileSync(BASELINE_PATH, allResults.map((r) => JSON.stringify(r)).join("\n") + "\n");
    console.log(`[runner] baseline saved to ${BASELINE_PATH}`);
  }

  const total = allResults.length;
  const skipped = allResults.filter((r) => r.skipped).length;
  const inconclusiveExec = allResults.filter((r) => isInconclusiveExecutor(r)).length;
  const inconclusive = allResults.filter((r) => !r.skipped && !isInconclusiveExecutor(r) && isInconclusive(r)).length;
  const passed = allResults.filter((r) => isEligible(r) && r.pass === true).length;
  const eligible = total - skipped - inconclusive - inconclusiveExec;
  console.log(`[runner] done: ${passed}/${eligible} passed (${skipped} skipped, ${inconclusive} inconclusive juge, ${inconclusiveExec} inconclusive executor) in ${durationS}s — cost ≈ $${totalCost.toFixed(4)} — ${outDir}`);
  if (stopReason) console.error(`[runner] EARLY-STOP: ${stopReason}`);
  if (cmp.alert) { console.error(`[runner] REGRESSION ALERT: ${cmp.regressions}/${cmp.compared}`); process.exit(2); }
  // CATASTROPHIC = il y avait des cases ÉLIGIBLES (ni skip ni inconclusive) et 0 a passé.
  // Tout-skip / tout-inconclusive ≠ catastrophe modèle (c'est de l'infra) → pas d'exit 3.
  if (eligible > 0 && passed === 0) { console.error(`[runner] CATASTROPHIC: 0 passes`); process.exit(3); }
}

// Exécution directe seulement (pas quand importé par les tests — sinon main()
// lancerait un vrai run au moment de l'import). Même garde que gate.mjs.
if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((e) => {
    console.error(`[runner] fatal: ${e.stack || e.message || e}`);
    process.exit(1);
  });
}
