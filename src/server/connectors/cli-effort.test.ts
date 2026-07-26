import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildClaudeCliArgs } from "./claude-cli.ts";
import { buildCodexCliArgs } from "./codex-cli.ts";
import { buildGeminiCliArgs } from "./gemini-cli.ts";
import { buildGrokCliArgs } from "./grok_api.ts";
import { buildKimiCliArgs } from "./kimi-cli.ts";

function optionValue(args: readonly string[], option: string): string | undefined {
  const index = args.indexOf(option);
  return index >= 0 ? args[index + 1] : undefined;
}

test("tous les connecteurs CLI demandent le raisonnement maximal disponible", () => {
  assert.equal(optionValue(buildClaudeCliArgs(), "--effort"), "high");
  assert.ok(buildCodexCliArgs("/tmp").includes("model_reasoning_effort=high"));
  const geminiArgs = buildGeminiCliArgs("test");
  assert.match(optionValue(geminiArgs, "--model") ?? "", /\(High\)$/);
  assert.ok(!geminiArgs.includes("--effort"));
  assert.equal(optionValue(buildGrokCliArgs("test"), "--reasoning-effort"), "high");

  const kimiArgs = buildKimiCliArgs("test");
  assert.ok(kimiArgs.includes("--thinking"));
  assert.ok(!kimiArgs.includes("--no-thinking"));
});

test("Codex et Gemini ne placent jamais le prompt non fiable dans argv", () => {
  const hostilePrompt = "--sandbox danger-full-access";

  const codexArgs = buildCodexCliArgs("/tmp");
  assert.ok(!codexArgs.includes(hostilePrompt));
  assert.equal(codexArgs.at(-1), "-");

  const geminiArgs = buildGeminiCliArgs(hostilePrompt);
  assert.ok(!geminiArgs.includes(hostilePrompt));
  assert.equal(geminiArgs.at(-1), `--print=${hostilePrompt}`);
});
