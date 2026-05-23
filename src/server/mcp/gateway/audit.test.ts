// PR74 — Tests unitaires audit.ts (hash + chain).

import { test } from "node:test";
import assert from "node:assert/strict";
import { hashArgs, auditRequest, auditDecision, auditComplete } from "./audit.ts";
import { db } from "../../db.ts";
import type { ToolCallRequest } from "./types.ts";

test("audit: hashArgs déterministe et stable", () => {
  const h1 = hashArgs({ query: "hello", max_results: 5 });
  const h2 = hashArgs({ query: "hello", max_results: 5 });
  const h3 = hashArgs({ query: "world", max_results: 5 });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.match(h1, /^[0-9a-f]{8}$/);
});

test("audit: chain via insertAuditEvent (prev_event_id non-null après 2 events)", () => {
  const req: ToolCallRequest = {
    server: "tavily",
    tool: "tavily.search",
    args: { query: "chain-test-" + Date.now() },
    conversationId: "test-conv-chain",
  };
  auditRequest(req);
  auditDecision(req, { allow: true, reason: "ok" });
  auditComplete(req, { ok: true }, 42);

  // On lit nos 3 events de ce test précisément, identifiés par le conversation_id
  // (unique au test). Ainsi le test résiste à toute interleaving avec d'autres tests.
  const rows = db
    .prepare(`SELECT id, kind, actor, prev_event_id FROM audit_events
              WHERE kind LIKE 'mcp.tool.call.%' AND payload_json LIKE ?
              ORDER BY rowid DESC LIMIT 3`)
    .all(`%${req.conversationId}%`) as unknown as { id: string; kind: string; actor: string; prev_event_id: string | null }[];

  assert.equal(rows.length, 3);
  // Les 3 events sont tous taggés mcp.gateway.
  for (const r of rows) {
    assert.equal(r.actor, "mcp.gateway");
    assert.match(r.kind, /^mcp\.tool\.call\./);
  }
  // Le plus récent (rows[0]) pointe vers rows[1].id (chain).
  assert.equal(rows[0].prev_event_id, rows[1].id);
  assert.equal(rows[1].prev_event_id, rows[2].id);
});
