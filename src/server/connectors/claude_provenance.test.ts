import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeProvenance } from "./claude_provenance.ts";

test("identité fournisseur distincte de l'alias et estimation SDK distincte de la facture", () => {
  assert.deepEqual(claudeProvenance({ type: "assistant", message: { model: "claude-sonnet-4-5-20250929" } }), { returnedModel: "claude-sonnet-4-5-20250929", source: "claude-cli" });
  assert.deepEqual(claudeProvenance({ type: "result", usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 0 }, total_cost_usd: 0.002 }), {
    source: "claude-cli", providerEstimatedUsd: 0.002,
    usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 0 },
  });
});

test("champs absents ou invalides restent inconnus, sans coercition ni alias de remplacement", () => {
  for (const value of [null, [], "str", { type: "system", model: "opus" }, { type: "assistant", message: { model: "x".repeat(201) } }]) assert.deepEqual(claudeProvenance(value), {});
  assert.deepEqual(claudeProvenance({ type: "result", total_cost_usd: -2, usage: { input_tokens: "10", output_tokens: Infinity } }), { source: "claude-cli", providerEstimatedUsd: null, usage: null });
});
