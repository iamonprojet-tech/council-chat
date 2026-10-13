import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectorInfo } from "./types.ts";
import { systemHealth } from "./system_health.ts";

function connector(
  id: string,
  enabled: boolean,
  request_ready: boolean | undefined,
  health: ConnectorInfo["health"],
): ConnectorInfo {
  return {
    id,
    displayName: id,
    tier: 1,
    kind: "cli",
    experimental: false,
    requiresManualLogin: false,
    supportsGroupDebate: true,
    supportsStreaming: true,
    enabled,
    request_ready,
    health,
  };
}

// Préflight réussi, pas de sonde payante depuis 15 min : c'est l'état normal
// d'une IA qui peut répondre au chat (registry.ts, preflightHealth).
const pretNonTeste = {
  ok: false,
  available: true,
  authenticated: null,
  inference_tested: false,
  failed: false,
  detail: "Disponible, inférence non testée.",
};
const absent = {
  ok: false,
  available: false,
  authenticated: null,
  inference_tested: false,
  failed: true,
  detail: "CLI introuvable.",
};

test("une IA prête à répondre compte comme prête, même sans sonde récente", () => {
  // Défaut reproduit : l'ancien calcul (health.ok) affichait 0/2 et 0 %
  // alors que Claude répondait dans le chat.
  const r = systemHealth([
    connector("claude", true, true, pretNonTeste),
    connector("kimi", true, false, absent),
  ], 1_000);
  assert.deepEqual(r, { ready: 1, total: 2, ratio: 0.5 });
});

test("les IA coupées par l'utilisateur ne comptent pas dans le total", () => {
  const r = systemHealth([
    connector("claude", true, true, pretNonTeste),
    connector("grok_api", false, false, null),
  ], 1_000);
  assert.deepEqual(r, { ready: 1, total: 1, ratio: 1 });
});

test("une IA en cooldown n'est pas prête", () => {
  const r = systemHealth([
    connector("claude", true, true, { ...pretNonTeste, cooldownUntil: 5_000 }),
  ], 1_000);
  assert.deepEqual(r, { ready: 0, total: 1, ratio: 0 });
});

test("aucune IA activée : 0 sur 0, ratio nul", () => {
  assert.deepEqual(systemHealth([], 1_000), { ready: 0, total: 0, ratio: 0 });
});
