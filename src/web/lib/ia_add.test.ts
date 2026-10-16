import { strict as assert } from "node:assert";
import { test } from "node:test";
import { rowAction, testOutcome } from "./ia_add.ts";
import type { ConnectorInfo } from "./types.ts";

const base: ConnectorInfo = { id: "gemini", displayName: "Gemini (Antigravity)", tier: 1, kind: "cli", experimental: false, requiresManualLogin: true, supportsGroupDebate: true, supportsStreaming: true, enabled: true, health: null };
const withHealth = (h: Partial<NonNullable<ConnectorInfo["health"]>>): ConnectorInfo => ({ ...base, health: { ok: false, detail: "", available: true, authenticated: null, inference_tested: false, failed: false, ...h } });

test("résultat du test en clair : répond, non connectée avec l'action, ne répond pas avec la cause", () => {
  assert.equal(testOutcome(withHealth({ ok: true, inference_tested: true, tested_at: "2026-10-16T12:02:00.000Z" })).ok, true);
  assert.match(testOutcome(withHealth({ ok: true, inference_tested: true, detail: "" })).text, /^Gemini \(Antigravity\) : Répond/);
  const out = testOutcome(withHealth({ ok: false, needsLogin: true, authenticated: false, failed: true, detail: "", reason: "Gemini n'est pas connecté : lancez `agy`" }));
  assert.equal(out.ok, false);
  assert.match(out.text, /Non connectée — Gemini n'est pas connecté : lancez `agy`/);
  assert.match(testOutcome(withHealth({ ok: false, failed: true, inference_tested: true, detail: "", reason: "délai dépassé" })).text, /Ne répond pas — délai dépassé/);
});

test("le bouton d'une IA qui répond reconfigure, les autres ajoutent", () => {
  assert.equal(rowAction(undefined), "Ajouter");
  assert.equal(rowAction(base), "Ajouter");
  assert.equal(rowAction(withHealth({ ok: true, inference_tested: true, detail: "" })), "Reconfigurer");
});
