// Telemetry middleware boby — PR71.5 glue.
//
// Branche le logging des appels IA dans Fastify via node:sqlite (DatabaseSync),
// le module natif Node 22+. Pas de dépendance externe (sqlite3 / better-sqlite3).
//
// Usage (depuis src/server/app.ts) :
//   import { registerTelemetry } from "../../evals/telemetry_setup/middleware.ts";
//   await app.register(registerTelemetry, {
//     dbPath: process.env.BOBY_TELEMETRY_DB ?? "data/telemetry.db",
//     costTablePath: "evals/telemetry_setup/cost_table.json",
//     schemaPath: "evals/telemetry_setup/schema.sql",
//   });
//
// L'orchestrateur publie ses métriques via request.aiMetadata = {model, mode, projectId, tokensIn, tokensOut, evalScore, requestHash, error}
// onResponse capture latency + insert. try/catch + insert.run garantissent
// que la requête métier n'est JAMAIS bloquée par un échec telemetry.

import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface AiMetadata {
  model?: string;
  mode?: string;
  projectId?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  evalScore?: number | null;
  requestHash?: string | null;
  error?: string | null;
}

export interface TelemetryOpts {
  dbPath?: string;
  costTablePath: string;
  schemaPath: string;
}

interface CostTableEntry { input_per_1m: number; output_per_1m: number }
interface CostTable { [model: string]: CostTableEntry | string }

declare module "fastify" {
  interface FastifyRequest {
    startTime?: number;
    aiMetadata?: AiMetadata;
  }
}

function readCostTable(path: string): CostTable {
  try {
    const raw = JSON.parse(readFileSync(resolve(path), "utf8")) as Record<string, unknown>;
    const out: CostTable = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith("_")) continue; // skip _comment etc.
      if (v && typeof v === "object" && "input_per_1m" in v && "output_per_1m" in v) {
        out[k] = v as CostTableEntry;
      }
    }
    return out;
  } catch (err) {
    console.error(`[telemetry] could not load cost table at ${path}: ${(err as Error).message}`);
    return {};
  }
}

function computeCost(table: CostTable, model: string | undefined, tokensIn: number, tokensOut: number): number {
  if (!model) return 0;
  const entry = table[model];
  if (!entry || typeof entry === "string") return 0;
  return (tokensIn / 1_000_000) * entry.input_per_1m + (tokensOut / 1_000_000) * entry.output_per_1m;
}

const telemetryPlugin: FastifyPluginAsync<TelemetryOpts> = async (fastify, opts) => {
  const dbPath = resolve(opts.dbPath ?? "data/telemetry.db");
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  // Schema bootstrap (idempotent — schema.sql utilise CREATE INDEX sans IF NOT EXISTS,
  // donc on l'enveloppe défensivement).
  try {
    const schema = readFileSync(resolve(opts.schemaPath), "utf8")
      .replace(/CREATE TABLE\s+telemetry_events/i, "CREATE TABLE IF NOT EXISTS telemetry_events")
      .replace(/CREATE INDEX\s+(idx_telemetry_\w+)/gi, "CREATE INDEX IF NOT EXISTS $1");
    db.exec(schema);
  } catch (err) {
    fastify.log.error({ err }, "[telemetry] schema bootstrap failed");
  }

  const costTable = readCostTable(opts.costTablePath);

  const insert = db.prepare(
    "INSERT INTO telemetry_events (ts, model, mode, project_id, tokens_in, tokens_out, latency_ms, cost_usd, eval_score, request_hash, error) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );

  fastify.addHook("onRequest", async (request: FastifyRequest) => {
    request.startTime = Date.now();
  });

  fastify.addHook("onResponse", async (request: FastifyRequest) => {
    const meta = request.aiMetadata;
    if (!meta) return;
    try {
      const tokensIn = meta.tokensIn ?? 0;
      const tokensOut = meta.tokensOut ?? 0;
      const latencyMs = request.startTime ? Date.now() - request.startTime : 0;
      const cost = computeCost(costTable, meta.model, tokensIn, tokensOut);
      insert.run(
        new Date().toISOString(),
        meta.model ?? null,
        meta.mode ?? null,
        meta.projectId ?? null,
        tokensIn,
        tokensOut,
        latencyMs,
        cost,
        meta.evalScore ?? null,
        meta.requestHash ?? null,
        meta.error ?? null
      );
    } catch (err) {
      fastify.log.error({ err }, "[telemetry] insert failed (non-fatal)");
    }
  });

  fastify.decorate("telemetryDb", db);
  fastify.addHook("onClose", async () => {
    try { db.close(); } catch { /* ignore */ }
  });
};

export const registerTelemetry = fp(telemetryPlugin, { name: "boby-telemetry" });
export default registerTelemetry;
