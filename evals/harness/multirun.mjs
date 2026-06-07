// boby_core_0 — STABILITÉ MULTI-RUN (item 2 du TODO Codex-endorsé, CDC 7-juin).
//
// Le gate single-run reste ADVISORY tant que la VARIANCE du signal n'est pas maîtrisée
// (constat 7-juin : 2 full runs N=12/cat ont divergé security 83.3% vs 75% = spread 0.083).
// Ce module est l'INSTRUMENT de calibration : il agrège N runs réels et rend un verdict de
// STABILITÉ (spread par catégorie ≤ tolérance ?) + un état de COUVERTURE, pour décider si on
// PEUT enfin câbler un seuil bloquant-CI. Ce n'est PAS un gate de plus.
//
// Fonctions PURES (0 spawn) — testées par evals/harness/multirun.test.mjs. L'orchestration
// live (spawn runner) est dans gate_multirun.mjs.

// ── Stats robustes ──────────────────────────────────────────────────────────
export function mean(xs) {
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Écart-type POPULATION (n=1 → 0, défini ; n=0 → null). Diagnostic seulement (Codex Q2 :
// la métrique de décision est le spread, pas le stddev).
export function stddev(xs) {
  if (!xs.length) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length);
}

// Stats d'une métrique sur `totalRuns` runs. Les valeurs non mesurées (null/non-finies)
// sont EXCLUES et comptées en nNull. n=0 → tout null (Codex Q6 : pas de 0 trompeur).
export function statsOf(values, totalRuns) {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  const n = valid.length;
  const nNull = totalRuns - n;
  if (n === 0) {
    return { n: 0, nNull, values: [], min: null, max: null, median: null, mean: null, stddev: null, spread: null };
  }
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  return { n, nNull, values: valid, min, max, median: median(valid), mean: mean(valid), stddev: stddev(valid), spread: max - min };
}

// ── Agrégation des runs ──────────────────────────────────────────────────────
// runRates = [{ global: number|null, byCategory: { cat: number|null } }, ...] (1 entrée/run,
// dans l'ordre ; un run INVALIDE = { global:null, byCategory:{} } → null partout, Codex Q4).
// Les clés de catégorie sont UNIONnées sur tous les runs : un run où une catégorie est
// absente la traite comme null (nNull++), donc minRuns la verra sous-couverte.
export function aggregateRuns(runRates) {
  const totalRuns = runRates.length;
  const cats = new Set();
  for (const r of runRates) {
    for (const k of Object.keys(r?.byCategory ?? {})) cats.add(k);
  }
  const globalVals = runRates.map((r) => (r ? r.global : null) ?? null);
  const out = { runs: totalRuns, global: statsOf(globalVals, totalRuns), byCategory: {} };
  for (const cat of [...cats].sort()) {
    const vals = runRates.map((r) => (r && r.byCategory ? r.byCategory[cat] : null) ?? null);
    out.byCategory[cat] = statsOf(vals, totalRuns);
  }
  return out;
}

// ── Verdict de STABILITÉ ─────────────────────────────────────────────────────
// INSTABLE si une métrique (global ou catégorie) a < minRuns valeurs mesurées (un run a
// raté → on ne conclut pas) OU un spread (max-min) > tolérance. minRuns défaut = nb de runs
// agrégés (global.n + global.nNull). tolérance défaut 0.05 (capte un flip d'1 case sur ~12).
export function assessStability(agg, { tolerance = 0.05, minRuns } = {}) {
  const effMinRuns = typeof minRuns === "number" ? minRuns : agg.global.n + agg.global.nNull;
  const violations = [];
  const check = (key, s) => {
    if (s.n < effMinRuns) {
      violations.push({ key, reason: "insufficient_valid_runs", n: s.n, minRuns: effMinRuns });
    } else if (s.spread != null && s.spread > tolerance) {
      violations.push({ key, reason: "spread_exceeds_tolerance", spread: s.spread, tolerance });
    }
  };
  check("global", agg.global);
  for (const [cat, s] of Object.entries(agg.byCategory)) check(cat, s);
  return { stable: violations.length === 0, violations, tolerance, minRuns: effMinRuns };
}

// ── COUVERTURE (Codex mod 5 : ne pas recommander un câblage CI si la couverture est dégradée) ─
// runCoverages = [{ eligible, skipped, inconclusive, inconclusive_executor } | null], 1/run.
// `full` = au moins 1 run valide ET tous les runs valides ont une couverture pleine
// (eligible === expectedTotal, 0 non-mesuré).
export function summarizeCoverage(runCoverages, expectedTotal) {
  const valid = runCoverages.filter((c) => c && typeof c.eligible === "number");
  const fullyCovered = valid.filter((c) => c.eligible === expectedTotal).length;
  const minEligible = valid.length ? Math.min(...valid.map((c) => c.eligible)) : null;
  const totalUncovered = valid.reduce(
    (a, c) => a + (c.skipped || 0) + (c.inconclusive || 0) + (c.inconclusive_executor || 0),
    0,
  );
  return {
    validRuns: valid.length,
    fullyCovered,
    minEligible,
    expectedTotal,
    totalUncovered,
    full: valid.length > 0 && fullyCovered === valid.length,
  };
}

// ── Recommandation FINALE (pure) ─────────────────────────────────────────────
// ELIGIBLE_TO_WIRE seulement si : stable ET couverture pleine ET assez de runs valides.
// Sinon STAY_ADVISORY (avec raisons), ou NO_CALIBRATION si 0 run valide.
export function recommend({ stability, coverage, requestedRuns }) {
  if (!coverage || coverage.validRuns === 0) {
    return { recommendation: "NO_CALIBRATION", reasons: ["aucun run valide (tous KO/manquants)"] };
  }
  const reasons = [];
  if (coverage.validRuns < requestedRuns) reasons.push(`runs valides ${coverage.validRuns}/${requestedRuns}`);
  if (!stability.stable) reasons.push("variance hors tolérance (spread) ou runs insuffisants");
  if (!coverage.full) reasons.push("couverture incomplète (skip / inconclusive juge ou executor)");
  const ok = stability.stable && coverage.full && coverage.validRuns >= requestedRuns;
  return { recommendation: ok ? "ELIGIBLE_TO_WIRE" : "STAY_ADVISORY", reasons };
}
