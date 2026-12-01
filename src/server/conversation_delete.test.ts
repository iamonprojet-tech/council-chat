import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConversation, getConversation, setConversationArchived } from "./db.ts";
import { dataRoot } from "./data_root.ts";
import { deleteConversationForever } from "./conversation_delete.ts";

test("suppression définitive : refusée tant que la discussion n'est pas archivée, puis tout part", () => {
  const conv = createConversation("À supprimer", "direct");
  const dir = join(dataRoot(), "conversation-projects", conv.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), "<h1>x</h1>");
  assert.equal(deleteConversationForever(conv.id), "not_archived");
  assert.ok(getConversation(conv.id) && existsSync(dir), "rien n'a bougé");
  setConversationArchived(conv.id, true);
  assert.equal(deleteConversationForever(conv.id), "deleted");
  assert.equal(getConversation(conv.id), null);
  assert.equal(existsSync(dir), false);
  assert.equal(deleteConversationForever(conv.id), "missing");
  assert.equal(deleteConversationForever("../../etc"), "missing");
});
