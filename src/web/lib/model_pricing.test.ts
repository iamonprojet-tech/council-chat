import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateTurnCost } from "./turn_estimate.ts";
const input = { mode: "direct" as const, participantIds: ["claude"], maxRounds: 1, promptChars: 400, historyChars: 0 };
test("deux modèles exacts à tarifs officiels donnent deux estimations distinctes", () => {
  const opus = estimateTurnCost({ ...input, models: { claude: "claude-opus-5-5" } });
  const sonnet = estimateTurnCost({ ...input, models: { claude: "claude-sonnet-5-5" } });
  assert.equal(opus.usd, 100 * 4 / 1e6 + 700 * 20 / 1e6);
  assert.equal(sonnet.usd, opus.usd! / 2);
});
test("alias, tarif absent et mélange partiel restent inconnus", () => {
  for (const models of [{}, { claude: "opus" }, { claude: "futur" }] as Record<string, string>[]) assert.equal(estimateTurnCost({ ...input, models }).usd, null);
  assert.equal(estimateTurnCost({ ...input, participantIds: ["claude", "codex"], models: { claude: "claude-sonnet-5-5" } }).usd, null);
});

test("le libellé et la conversion gardent la distinction abonnement et repère API", async () => {
  const { routeCost } = await import("./discuter_v2.ts");
  assert.equal(routeCost(input), "abonnement/API · coût inconnu");
  assert.match(routeCost({ ...input, models: { claude: "claude-opus-5-5" } }, () => "montant converti")!, /repère API ≈ montant converti · abonnement/);
});

test("un mode dont le pilote, juge ou appels ne sont pas résolus ne publie pas de total", () => {
  for (const mode of ["boby", "boss", "projet", "debate", "agentique"] as const) {
    assert.equal(estimateTurnCost({ ...input, mode, models: { claude: "claude-opus-5-5" } }).usd, null);
  }
});
