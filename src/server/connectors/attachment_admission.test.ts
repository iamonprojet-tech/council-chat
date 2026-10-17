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
