// Drift monitor boby — PR71.5 glue.
//
// Compare le score d'éval moyen sur les 30 derniers jours vs les 7 derniers jours,
// alerte si Δ > 10%. Une commande `snapshot` figerait l'état hebdomadaire dans une
// table dédiée (à implémenter quand on aura accumulé assez d'historique).
//
// Usage :
//   node --experimental-strip-types evals/telemetry_setup/drift_monitor.ts          # check drift
//   node --experimental-strip-types evals/telemetry_setup/drift_monitor.ts snapshot # weekly snapshot (mock)

import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

const DB_PATH = resolve(process.env.BOBY_TELEMETRY_DB ?? "data/telemetry.db");

function getAvgScore(db: DatabaseSync, days: number): number {
  const row = db
    .prepare(
      "SELECT AVG(eval_score) as avg FROM telemetry_events WHERE ts > datetime('now', ?) AND eval_score IS NOT NULL"
    )
    .get(`-${days} days`) as { avg: number | null } | undefined;
  return row?.avg ?? 0;
}

function getSampleSize(db: DatabaseSync, days: number): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) as n FROM telemetry_events WHERE ts > datetime('now', ?) AND eval_score IS NOT NULL"
    )
    .get(`-${days} days`) as { n: number } | undefined;
  return row?.n ?? 0;
}

function monitorDrift(db: DatabaseSync): number {
  console.log("--- Drift Monitoring Report ---");
  const baseline = getAvgScore(db, 30);
  const recent = getAvgScore(db, 7);
  const nBaseline = getSampleSize(db, 30);
  const nRecent = getSampleSize(db, 7);

  console.log(`Baseline (30d): ${baseline.toFixed(4)} (n=${nBaseline})`);
  console.log(`Recent (7d):    ${recent.toFixed(4)} (n=${nRecent})`);

  if (nBaseline < 20 || nRecent < 5) {
    console.log("Status: insufficient data (need ≥20 over 30d AND ≥5 over 7d)");
    return 0;
  }
  if (baseline <= 0) {
    console.log("Status: baseline empty");
    return 0;
  }

  const diff = Math.abs(recent - baseline) / baseline;
  console.log(`Drift: ${(diff * 100).toFixed(2)}%`);

  if (diff > 0.10) {
    console.error("ALERT: model drift exceeded 10% threshold!");
    return 2;
  }
  console.log("Status: STABLE");
  return 0;
}

function weeklySnapshot(db: DatabaseSync): void {
  console.log("Taking weekly snapshot of baseline votes...");
  // En attendant une table snapshots dédiée, on log la moyenne par domaine
  // sur les 7 derniers jours, lisible dans les logs du cron.
  const rows = db
    .prepare(
      `SELECT mode as domain, COUNT(*) as n, AVG(eval_score) as avg
       FROM telemetry_events
       WHERE ts > datetime('now', '-7 days') AND eval_score IS NOT NULL
       GROUP BY mode`
    )
    .all() as { domain: string; n: number; avg: number }[];

  if (rows.length === 0) {
    console.log("No eval_score data in last 7 days. Run --mode=full --baseline-save first.");
    return;
  }
  for (const r of rows) {
    console.log(`Domain [${r.domain ?? "n/a"}]: n=${r.n} avg=${(r.avg ?? 0).toFixed(4)}`);
  }
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });
try {
  if (process.argv[2] === "snapshot") {
    weeklySnapshot(db);
    process.exit(0);
  }
  const code = monitorDrift(db);
  process.exit(code);
} finally {
  db.close();
}
