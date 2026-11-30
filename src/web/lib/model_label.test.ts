import assert from "node:assert/strict";
import { test } from "node:test";
import { modelLabel, replyModel } from "./model_label.ts";

test("nom lisible d'un modèle depuis son identifiant", () => {
  assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude-fable-5-2-20261101"), "Fable 5.2");
  assert.equal(modelLabel("gpt-6.2-sol"), "GPT 6.2 Sol");
  assert.equal(modelLabel("gemini-3.8-flash-low"), "Gemini 3.8 Flash Low");
  assert.equal(modelLabel("grok-4.7"), "Grok 4.7");
  assert.equal(modelLabel("opus"), "Opus");
  for (const bad of [null, undefined, 3, "", "a b", "x".repeat(80), "<b>"]) assert.equal(modelLabel(bad), null);
});

test("modèle d'une réponse : celui renvoyé, sinon celui envoyé, sinon rien", () => {
  assert.equal(replyModel({ provenance: { returnedModel: "claude-opus-5-5", sentModel: "opus" } }), "Opus 5.5");
  assert.equal(replyModel({ provenance: { returnedModel: null, sentModel: "gpt-6-astra" } }), "GPT 6 Astra");
  assert.equal(replyModel({ provenance: "x" }), null);
  assert.equal(replyModel(null), null);
});
