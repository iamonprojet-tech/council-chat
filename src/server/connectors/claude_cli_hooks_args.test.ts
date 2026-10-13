// Spec 008 — `buildClaudeCliArgs` : `--settings` seulement quand le pont fournit un fichier.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildClaudeCliArgs } from "./claude-cli.ts";

test("sans settingsPath : argv inchangé (snapshot gate OFF)", () => {
  const args = buildClaudeCliArgs();
  assert.equal(args.includes("--settings"), false);
  assert.deepEqual(args.slice(0, 5), ["-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose"]);
  assert.deepEqual(buildClaudeCliArgs("/ctx").slice(-4), ["--allowedTools", "Read,Glob,Grep", "--disallowedTools", "Bash,Edit,Write,WebSearch,WebFetch"]);
});

test("avec settingsPath : `--settings <chemin>` en fin d'argv, après le profil read-only", () => {
  const args = buildClaudeCliArgs("/ctx", "/data/cli-hooks/runs/chat-1/settings.json");
  assert.deepEqual(args.slice(-2), ["--settings", "/data/cli-hooks/runs/chat-1/settings.json"]);
  assert.deepEqual(args.slice(0, -2), buildClaudeCliArgs("/ctx"));
  assert.deepEqual(buildClaudeCliArgs(undefined, "/s.json").slice(-2), ["--settings", "/s.json"]);
});
