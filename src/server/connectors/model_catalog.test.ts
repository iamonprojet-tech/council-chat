import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_CATALOG, resolveModel } from "./model_catalog.ts";
import { buildClaudeCliArgs } from "./claude-cli.ts";
import { buildCodexCliArgs } from "./codex-cli.ts";
import { buildGeminiCliArgs } from "./gemini-cli.ts";
import { buildKimiCliArgs } from "./kimi-cli.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";

const after = (args: string[], flag: string): string => args[args.indexOf(flag) + 1];

test("un modèle hors catalogue n'est jamais transmis ; un modèle du catalogue l'est", () => {
  assert.equal(resolveModel("claude", "--dangerous", "opus"), "opus");
  assert.equal(resolveModel("claude", "sonnet", "opus"), "sonnet");
  assert.equal(resolveModel("grok_api", "x", "grok-4.6"), "grok-4.6");
});

test("le modèle choisi arrive dans la commande lancée de chaque IA", () => {
  assert.equal(after(buildClaudeCliArgs(undefined, undefined, "sonnet"), "--model"), "sonnet");
  assert.ok(buildCodexCliArgs("/tmp", "gpt-6-luna").includes("model=gpt-6-luna"));
  assert.equal(after(buildGeminiCliArgs("p", "gemini-4-argon-low"), "--model"), "gemini-4-argon-low");
  assert.equal(after(buildKimiCliArgs("/tmp", "kimi-code/k3-256k"), "-m"), "kimi-code/k3-256k");
});

test("Claude annonce le vrai modèle de l'alias (opus = claude-opus-5-5) et celui choisi", async () => {
  const c = new ClaudeCliConnector();
  const h = await c.sendMessage({ prompt: "x", history: [], model: "sonnet" });
  assert.match((h.internal as { prompt: string }).prompt, /claude-sonnet-5-5/);
  const d = await c.sendMessage({ prompt: "x", history: [] });
  assert.match((d.internal as { prompt: string }).prompt, /claude-opus-5-5/);
});

test("chaque modèle par défaut figure dans sa propre liste", () => {
  for (const [id, e] of Object.entries(MODEL_CATALOG)) {
    assert.ok(e.options.some((o) => o.id === e.default), id);
    assert.ok(e.options.some((o) => o.id === e.recommended), id);
  }
});
