// Telemetry CLI boby — PR71.5 glue.
//
// Usage : node --experimental-strip-types evals/telemetry_setup/cli.ts {weekly|per-ia|per-mode}
//   ou via `npm run boby telemetry <cmd>` une fois cablé dans package.json.

import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

const DB_PATH = resolve(process.env.BOBY_TELEMETRY_DB ?? "data/telemetry.db");
const db = new DatabaseSync(DB_PATH, { readOnly: true });

interface Row { [k: string]: unknown }

type SQLValue = null | number | bigint | string | Uint8Array;
function query(sql: string, params: SQLValue[] = []): Row[] {
  const stmt = db.prepare(sql);
  return stmt.all(...params) as Row[];
}

function printTable(title: string, headers: string[], rows: (string | number)[][]): void {
  console.log(`### ${title}\n`);
  console.log(`| ${headers.join(" | ")} |`);
  console.log(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  console.log("");
}

function fmt(n: unknown, digits = 4): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "N/A";
  return n.toFixed(digits);
}

function weekly(): void {
  const rows = query(`
    SELECT strftime('%Y-W%W', ts) as week,
           COUNT(*) as calls,
           SUM(COALESCE(tokens_in,0) + COALESCE(tokens_out,0)) as total_tokens,
           SUM(COALESCE(cost_usd,0)) as total_cost
    FROM telemetry_events
    GROUP BY week
    ORDER BY week DESC
    LIMIT 8
  `);
  printTable(
    "Weekly summary (last 8 weeks)",
    ["Week", "Calls", "Tokens", "Cost USD"],
    rows.map((r) => [String(r.week), Number(r.calls), Number(r.total_tokens), fmt(r.total_cost)])
  );
}

function perIA(): void {
  const rows = query(`
    SELECT model,
           COUNT(*) as calls,
           AVG(latency_ms) as avg_latency,
           SUM(COALESCE(cost_usd,0)) as total_cost
    FROM telemetry_events
    WHERE model IS NOT NULL
    GROUP BY model
    ORDER BY total_cost DESC
  `);
  printTable(
    "Per-IA usage",
    ["Model", "Calls", "Avg Latency (ms)", "Total Cost USD"],
    rows.map((r) => [String(r.model), Number(r.calls), fmt(r.avg_latency, 0), fmt(r.total_cost)])
  );
}

function perMode(): void {
  const rows = query(`
    SELECT mode,
           COUNT(*) as calls,
           AVG(eval_score) as avg_score,
           AVG(latency_ms) as avg_latency
    FROM telemetry_events
    WHERE mode IS NOT NULL
    GROUP BY mode
    ORDER BY mode
  `);
  printTable(
    "Per-mode performance",
    ["Mode", "Calls", "Avg Eval Score", "Avg Latency (ms)"],
    rows.map((r) => [String(r.mode), Number(r.calls), fmt(r.avg_score, 2), fmt(r.avg_latency, 0)])
  );
}

const cmd = process.argv[2];
try {
  if (cmd === "weekly") weekly();
  else if (cmd === "per-ia") perIA();
  else if (cmd === "per-mode") perMode();
  else {
    console.log("Usage: node evals/telemetry_setup/cli.ts [weekly|per-ia|per-mode]");
    process.exit(1);
  }
} finally {
  db.close();
}
