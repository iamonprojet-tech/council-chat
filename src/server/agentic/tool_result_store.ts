import { createHash, randomUUID } from "node:crypto";
import { db } from "../db.ts";
import { getRun } from "./store.ts";

export const RESULT_LIMIT_BYTES = 256 * 1024;
export const RUN_RESULT_LIMIT_BYTES = 1024 * 1024;
export const GLOBAL_RESULT_LIMIT_BYTES = 16 * 1024 * 1024;
export const RESULT_TTL_MS = 60 * 60 * 1000;
export const RESULT_READ_LIMIT = 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS agentic_tool_results (
    result_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agentic_runs(id) ON DELETE CASCADE,
    tool_call_id TEXT NOT NULL,
    tool_id TEXT NOT NULL,
    iteration INTEGER NOT NULL,
    content TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    char_size INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agentic_tool_results_run ON agentic_tool_results(run_id);
  CREATE INDEX IF NOT EXISTS idx_agentic_tool_results_expiry ON agentic_tool_results(expires_at);
`);

export interface ToolResultReference {
  result_id: string;
  tool_call_id: string;
  tool_id: string;
  iteration: number;
  sha256: string;
  byte_size: number;
  char_size: number;
  expires_at: number;
}

export type ResultPassage =
  | { ok: false; error: string }
  | { ok: true; data: ToolResultReference & {
    found: boolean; start: number; end: number; next_offset: number | null; text: string;
  } };

export interface RunToolResults {
  readonly user_id: string;
  readonly conversation_id: string;
  save(text: string, source: { tool_call_id: string; tool_id: string; iteration: number }): ToolResultReference | null;
  read(args: Record<string, unknown>): ResultPassage;
  list(): ToolResultReference[];
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Capacités liées à un run serveur ; le modèle ne choisit jamais son propriétaire. */
export function bindRunToolResults(
  runId: string,
  userId: string,
  conversationId: string,
  now: () => number = Date.now,
): RunToolResults {
  const run = getRun(runId);
  if (!run || run.user_id !== userId || run.conversation_id !== conversationId) {
    throw new Error("Accès aux résultats du run refusé");
  }
  return {
    user_id: userId,
    conversation_id: conversationId,
    save(text, source) {
      const byteSize = Buffer.byteLength(text, "utf8");
      if (byteSize > RESULT_LIMIT_BYTES || text.length === 0
        || source.tool_call_id.length > 200 || source.tool_id.length > 200
        || !Number.isSafeInteger(source.iteration) || source.iteration < 1) return null;
      const instant = now();
      db.prepare("DELETE FROM agentic_tool_results WHERE expires_at <= ?").run(instant);
      const ref: ToolResultReference = {
        result_id: randomUUID(), ...source, sha256: digest(text),
        byte_size: byteSize, char_size: text.length, expires_at: instant + RESULT_TTL_MS,
      };
      // INSERT ... SELECT : contrôle des deux quotas et insertion dans la même instruction atomique.
      const saved = db.prepare(`INSERT INTO agentic_tool_results
        (result_id, run_id, tool_call_id, tool_id, iteration, content, sha256, byte_size, char_size, expires_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM agentic_runs WHERE id = ?)
        AND (SELECT COALESCE(SUM(byte_size), 0) FROM agentic_tool_results WHERE run_id = ?) + ? <= ?
        AND (SELECT COALESCE(SUM(byte_size), 0) FROM agentic_tool_results) + ? <= ?`)
        .run(ref.result_id, runId, ref.tool_call_id, ref.tool_id, ref.iteration, text,
          ref.sha256, ref.byte_size, ref.char_size, ref.expires_at,
          runId, runId, byteSize, RUN_RESULT_LIMIT_BYTES, byteSize, GLOBAL_RESULT_LIMIT_BYTES);
      return saved.changes === 1 ? ref : null;
    },
    read(args) {
      const offset = args.offset === undefined ? 0 : args.offset;
      const length = args.length === undefined ? RESULT_READ_LIMIT : args.length;
      const query = args.query === undefined ? "" : args.query;
      if (typeof args.result_id !== "string" || !/^[a-f0-9-]{36}$/.test(args.result_id)
        || !Number.isSafeInteger(offset) || (offset as number) < 0
        || !Number.isSafeInteger(length) || (length as number) < 2 || (length as number) > RESULT_READ_LIMIT
        || typeof query !== "string" || query.length > 160 || Buffer.from(query, "utf8").toString("utf8") !== query
        || Object.keys(args).some((key) => !["result_id", "offset", "length", "query"].includes(key))) {
        return { ok: false, error: "Arguments de lecture invalides" };
      }
      if (query.length > (length as number)) return { ok: false, error: "Passage trop court pour la recherche" };
      const row = db.prepare(`SELECT result_id, tool_call_id, tool_id, iteration,
        sha256, byte_size, char_size, expires_at, content FROM agentic_tool_results
        WHERE result_id = ? AND run_id = ? AND expires_at > ?`)
        .get(args.result_id, runId, now()) as (ToolResultReference & { content: string }) | undefined;
      if (!row) return { ok: false, error: "Résultat indisponible ou expiré pour ce run" };
      const { content, ...ref } = row;
      if (digest(content) !== ref.sha256 || content.length !== ref.char_size
        || Buffer.byteLength(content, "utf8") !== ref.byte_size) {
        return { ok: false, error: "Intégrité du résultat invalide" };
      }
      if ((offset as number) > content.length) return { ok: false, error: "Position hors du résultat" };
      const match = query ? content.indexOf(query, offset as number) : offset as number;
      if (match === -1) return { ok: true, data: { ...ref, found: false, start: offset as number,
        end: offset as number, next_offset: null, text: "" } };
      // Garder le contexte précédant la recherche (une négation peut en changer le sens).
      // Réserver toute la correspondance même lorsque la longueur demandée est petite.
      const leadingContext = query ? Math.min(160, Math.floor(((length as number) - query.length) / 3)) : 0;
      let start = Math.max(0, match - leadingContext);
      // Ne pas commencer sur la seconde unité d'un caractère Unicode.
      if (start > 0 && content.charCodeAt(start) >= 0xDC00 && content.charCodeAt(start) <= 0xDFFF
        && content.charCodeAt(start - 1) >= 0xD800 && content.charCodeAt(start - 1) <= 0xDBFF) start--;
      let end = Math.min(content.length, start + (length as number));
      if (end < content.length && content.charCodeAt(end - 1) >= 0xD800 && content.charCodeAt(end - 1) <= 0xDBFF
        && content.charCodeAt(end) >= 0xDC00 && content.charCodeAt(end) <= 0xDFFF) end--;
      return { ok: true, data: { ...ref, found: true, start, end,
        next_offset: end < content.length ? end : null, text: content.slice(start, end) } };
    },
    list() {
      return db.prepare(`SELECT result_id, tool_call_id, tool_id, iteration,
        sha256, byte_size, char_size, expires_at FROM agentic_tool_results
        WHERE run_id = ? AND expires_at > ? ORDER BY rowid`).all(runId, now()) as unknown as ToolResultReference[];
    },
  };
}
