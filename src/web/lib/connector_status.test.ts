import assert from "node:assert/strict";
import { test } from "node:test";
import { connectorStatus } from "./connector_status.ts";
import type { ConnectorInfo } from "./types.ts";

const base = (health: ConnectorInfo["health"], enabled = true): ConnectorInfo => ({
  id: "x", displayName: "X", tier: 1, kind: "cli", experimental: false, requiresManualLogin: false,
  supportsGroupDebate: true, supportsStreaming: false, enabled, health,
});
const h = (o: Partial<NonNullable<ConnectorInfo["health"]>>) => ({ ok: false, detail: "d", available: true, authenticated: null, inference_tested: false, failed: false, ...o });

test("« Disponible, inférence non testée » n'est plus affiché comme un état sain", () => {
  const s = connectorStatus(base(h({})));
  assert.equal(s.label, "Pas encore vérifiée");
  assert.equal(s.tone, "idle");
});
test("une IA qui a répondu est « Répond »", () => {
  assert.equal(connectorStatus(base(h({ ok: true, inference_tested: true, authenticated: true, tested_at: "2026-10-16T10:05:00Z" }))).label, "Répond");
});
test("non connectée : action de reconnexion", () => {
  const s = connectorStatus(base(h({ authenticated: false, failed: true, needsLogin: true })));
  assert.deepEqual([s.label, s.needsLogin, s.tone], ["Non connectée", true, "bad"]);
});
test("ne répond pas : la raison en clair prime sur le détail technique", () => {
  const s = connectorStatus(base(h({ failed: true, inference_tested: true, reason: "X n'a pas répondu à temps." })));
  assert.deepEqual([s.label, s.hint], ["Ne répond pas", "X n'a pas répondu à temps."]);
});
test("échec avant tout test (CLI absent) : indisponible", () => {
  assert.equal(connectorStatus(base(h({ ok: false, available: false, failed: true }))).label, "Indisponible");
});
test("désactivée et jamais testée", () => {
  assert.equal(connectorStatus(base(null, false)).label, "Désactivée");
  assert.equal(connectorStatus(base(null)).label, "Pas encore vérifiée");
});
