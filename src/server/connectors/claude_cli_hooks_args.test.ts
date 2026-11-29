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

test("tour de chat : shell et écriture interdits quelles que soient les règles personnelles", async () => {
  const { CHAT_DENIED_TOOLS } = await import("./claude-cli.ts");
  const args = buildClaudeCliArgs(undefined, undefined, "sonnet", true);
  assert.equal(args[args.indexOf("--disallowedTools") + 1], CHAT_DENIED_TOOLS);
  for (const tool of ["Bash", "Edit", "Write"]) assert.ok(CHAT_DENIED_TOOLS.split(",").includes(tool));
  // Avec un dossier de contexte, la liste lecture seule existante reste la seule.
  assert.equal(buildClaudeCliArgs("/ctx", undefined, "sonnet", true).filter((a) => a === "--disallowedTools").length, 1);
  // L'atelier (écriture confinée) ne passe pas par ce garde.
  assert.equal(buildClaudeCliArgs(undefined, undefined, "sonnet", false).includes("--disallowedTools"), false);
});
