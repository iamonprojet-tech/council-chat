import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_CATALOG, resolveModel } from "./model_catalog.ts";
import { buildClaudeCliArgs } from "./claude-cli.ts";
import { buildCodexCliArgs } from "./codex-cli.ts";
import { buildGeminiCliArgs } from "./gemini-cli.ts";
import { buildKimiCliArgs } from "./kimi-cli.ts";
import { buildOpencodeArgs } from "./opencode-cli.ts";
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
  assert.equal(after(buildOpencodeArgs("opencode/glm-5.3-flash-free"), "-m"), "opencode/glm-5.3-flash-free");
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

import { catalogFor, hasModel } from "./model_catalog.ts";
import { chosenModel, runWithTurnModels } from "./turn_models.ts";

test("les clés héritées (constructor, __proto__) ne sont jamais des IA du catalogue", () => {
  for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(hasModel(id, "opus"), false, id);
    assert.equal(catalogFor(id), undefined, id);
    assert.equal(resolveModel(id, "opus", "repli"), "repli", id);
  }
  assert.equal(hasModel("claude", "sonnet"), true);
});

test("le modèle par défaut annoncé suit la configuration du serveur", () => {
  assert.equal(catalogFor("claude", {})?.default, "opus");
  const c = catalogFor("claude", { CLAUDE_CLI_MODEL: "sonnet" });
  assert.deepEqual([c?.default, c?.options.some((o) => o.id === "opus")], ["sonnet", true]);
  const autre = catalogFor("codex", { CODEX_CLI_MODEL: "gpt-x" });
  assert.equal(autre?.options[0].id, "gpt-x");
});

test("le modèle choisi est lisible partout dans le tour (conseil du moteur compris)", async () => {
  await runWithTurnModels({ claude: "sonnet" }, async () => {
    await Promise.resolve();
    assert.equal(chosenModel("claude"), "sonnet");
    assert.equal(chosenModel("constructor"), undefined);
  });
  assert.equal(chosenModel("claude"), undefined);
});

test("un modèle réglé sur le serveur est aussi accepté à l'envoi", () => {
  const avant = process.env.CODEX_CLI_MODEL;
  process.env.CODEX_CLI_MODEL = "gpt-x";
  try {
    assert.equal(hasModel("codex", "gpt-x"), true);
    assert.equal(resolveModel("codex", "gpt-x", "autre"), "gpt-x");
  } finally {
    if (avant === undefined) delete process.env.CODEX_CLI_MODEL; else process.env.CODEX_CLI_MODEL = avant;
  }
});

test("catalogue du 30 novembre 2026 : les modèles récents sont proposés, et Grok se choisit", () => {
  for (const [ia, id] of [["claude", "fable"], ["codex", "gpt-6.2-astra"], ["codex", "gpt-6.2-sol"], ["gemini", "gemini-4-neon-low"], ["gemini", "gemini-4-carbon-high"], ["gemini", "gemini-4-hydrogen-medium"], ["grok_api", "grok-4.7"], ["grok_api", "grok-4.5"]]) {
    assert.equal(hasModel(ia, id), true, `${ia} ${id}`);
  }
  assert.equal(catalogFor("grok_api", {})?.default, "grok-4.7");
  assert.equal(resolveModel("grok_api", "grok-4.5", "grok-4.7"), "grok-4.5");
  assert.equal(resolveModel("grok_api", "--dangerous", "grok-4.7"), "grok-4.7"); // la liste reste fermée
  // Les modèles par défaut de Claude, Codex et Gemini ne changent pas : c'est un choix de coût, laissé à l'utilisateur.
  assert.deepEqual(["claude", "codex", "gemini"].map((ia) => catalogFor(ia, {})?.default), ["opus", "gpt-6-astra", "gemini-4-hydrogen-low"]);
});
