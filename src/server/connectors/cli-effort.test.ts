import { strict as assert } from "node:assert";
import { access, readFile, stat } from "node:fs/promises";
import { test } from "node:test";

import { buildClaudeCliArgs } from "./claude-cli.ts";
import { buildCodexCliArgs } from "./codex-cli.ts";
import { buildGeminiCliArgs } from "./gemini-cli.ts";
import {
  buildGrokCliArgs,
  createGrokPromptFile,
  removeGrokPromptFile,
} from "./grok_api.ts";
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
  assert.equal(optionValue(buildGrokCliArgs("/tmp/prompt.txt"), "--reasoning-effort"), "high");

  const kimiArgs = buildKimiCliArgs();
  assert.ok(kimiArgs.includes("--thinking"));
  assert.ok(!kimiArgs.includes("--no-thinking"));
});

test("aucun connecteur ne laisse un prompt non fiable devenir une option CLI", () => {
  const hostilePrompt = "--sandbox danger-full-access";

  const codexArgs = buildCodexCliArgs("/tmp");
  assert.ok(!codexArgs.includes(hostilePrompt));
  assert.equal(codexArgs.at(-1), "-");

  const geminiArgs = buildGeminiCliArgs(hostilePrompt);
  assert.ok(!geminiArgs.includes(hostilePrompt));
  assert.equal(geminiArgs.at(-1), `--print=${hostilePrompt}`);

  const kimiArgs = buildKimiCliArgs();
  assert.ok(!kimiArgs.includes(hostilePrompt));
  assert.equal(optionValue(kimiArgs, "--input-format"), "text");

  const grokArgs = buildGrokCliArgs("/tmp/prompt.txt");
  assert.ok(!grokArgs.includes(hostilePrompt));
  assert.equal(optionValue(grokArgs, "--prompt-file"), "/tmp/prompt.txt");
});

test("Grok reçoit le prompt dans un fichier temporaire privé puis supprimé", async () => {
  const prompt = "secret de test\n--reasoning-effort low";
  const promptPath = await createGrokPromptFile(prompt);
  try {
    assert.equal(await readFile(promptPath, "utf8"), prompt);
    assert.equal((await stat(promptPath)).mode & 0o777, 0o600);
    assert.equal(optionValue(buildGrokCliArgs(promptPath), "--prompt-file"), promptPath);
  } finally {
    await removeGrokPromptFile(promptPath);
  }
  await assert.rejects(access(promptPath));
});
