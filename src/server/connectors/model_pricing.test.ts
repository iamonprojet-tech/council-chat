import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_CATALOG } from "./model_catalog.ts";
import { ClaudeCliConnector, buildClaudeCliArgs } from "./claude-cli.ts";
import { estimateTurnCost } from "../../web/lib/turn_estimate.ts";
for (const model of ["claude-opus-5-5", "claude-sonnet-5-5"]) test(`catalogue → estimation → envoi CLI : ${model}`, async () => {
  assert.ok(MODEL_CATALOG.claude.options.some(o => o.id === model));
  const handle = await new ClaudeCliConnector().sendMessage({ prompt: "Bonjour", history: [], model });
  assert.equal(handle.sentModel, model);
  const args = buildClaudeCliArgs(undefined, undefined, handle.sentModel);
  assert.equal(args[args.indexOf("--model") + 1], model);
  assert.ok(estimateTurnCost({ mode: "direct", participantIds: ["claude"], models: { claude: model }, maxRounds: 1, promptChars: 10, historyChars: 0 }).usd! > 0);
});
