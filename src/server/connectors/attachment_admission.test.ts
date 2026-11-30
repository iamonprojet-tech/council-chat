import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readsAttachmentSafely } from "../conversation_files.ts";
import { CodexCliConnector } from "./codex-cli.ts";

test("la capacité atelier ne vaut pas capacité sans outils", () => {
  assert.equal(readsAttachmentSafely(new CodexCliConnector()), false);
  assert.equal(readsAttachmentSafely({ id: "claude", kind: "cli", supportsAtelier: true }), true);
});
test("Codex refuse noTools hors atelier avant tout lancement", async () => {
  await assert.rejects(new CodexCliConnector().sendMessage({ prompt: "pièce jointe", history: [], noTools: true }), /sans outils/);
});

test("Grok lit une pièce jointe sans outils : liste blanche, passerelles interdites, pas de web", async () => {
  const { GrokApiConnector, buildGrokCliArgs } = await import("./grok_api.ts");
  assert.equal(readsAttachmentSafely(new GrokApiConnector()), true);
  const args = buildGrokCliArgs("/tmp/prompt.txt", true);
  assert.equal(args[args.indexOf("--tools") + 1], "todo_write");
  assert.equal(args[args.indexOf("--disallowed-tools") + 1], "search_tool,use_tool");
  assert.ok(args.includes("--disable-web-search") && args.includes("--no-subagents"));
  // Tour ordinaire : rien ne change.
  assert.ok(!buildGrokCliArgs("/tmp/prompt.txt").includes("--tools"));
});
