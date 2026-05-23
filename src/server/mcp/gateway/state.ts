// PR74 — Persistance d'état MCP par conversation.
//
// Stocke dans SQLite (table mcp_conv_state) :
//   - quels serveurs sont activés pour quelle conv
//   - quels scopes ont été accordés
//
// Schéma idempotent au boot. Pas de migration externe nécessaire.

import { db } from "../../db.ts";
import type { McpServerId } from "./types.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_conv_state (
    conversation_id TEXT NOT NULL,
    server          TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 0,
    granted_scopes  TEXT NOT NULL DEFAULT '[]',
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (conversation_id, server)
  );
`);

interface ConvStateRow {
  conversation_id: string;
  server: string;
  enabled: number;
  granted_scopes: string;
  updated_at: string;
}

export interface ConvServerState {
  enabled: boolean;
  grantedScopes: string[];
}

export function getConvServerState(conversationId: string, server: McpServerId): ConvServerState {
  const row = db
    .prepare("SELECT * FROM mcp_conv_state WHERE conversation_id = ? AND server = ?")
    .get(conversationId, server) as unknown as ConvStateRow | undefined;
  if (!row) return { enabled: false, grantedScopes: [] };
  let scopes: string[] = [];
  try { scopes = JSON.parse(row.granted_scopes) as string[]; } catch { /* keep [] */ }
  return { enabled: row.enabled === 1, grantedScopes: scopes };
}

export function setConvServerState(
  conversationId: string,
  server: McpServerId,
  state: { enabled?: boolean; grantedScopes?: string[] },
): void {
  const current = getConvServerState(conversationId, server);
  const next = {
    enabled: state.enabled ?? current.enabled,
    grantedScopes: state.grantedScopes ?? current.grantedScopes,
  };
  db.prepare(
    `INSERT INTO mcp_conv_state (conversation_id, server, enabled, granted_scopes, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id, server) DO UPDATE SET
       enabled = excluded.enabled,
       granted_scopes = excluded.granted_scopes,
       updated_at = excluded.updated_at`,
  ).run(
    conversationId,
    server,
    next.enabled ? 1 : 0,
    JSON.stringify(next.grantedScopes),
    new Date().toISOString(),
  );
}

export function listConvServerStates(conversationId: string): Record<string, ConvServerState> {
  const rows = db
    .prepare("SELECT * FROM mcp_conv_state WHERE conversation_id = ?")
    .all(conversationId) as unknown as ConvStateRow[];
  const out: Record<string, ConvServerState> = {};
  for (const r of rows) {
    let scopes: string[] = [];
    try { scopes = JSON.parse(r.granted_scopes) as string[]; } catch { /* keep [] */ }
    out[r.server] = { enabled: r.enabled === 1, grantedScopes: scopes };
  }
  return out;
}
