import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createConversation, createProject, db, insertMessage } from "../db.ts";
import { buildGitLogArgs, indexConversations } from "./indexer.ts";

test("indexConversations : une discussion qui reprend une pièce jointe n'entre pas dans la mémoire du projet", () => {
  const p = createProject("pj-memoire", null);
  const say = (conv: string, content: string, meta?: Record<string, unknown>) =>
    insertMessage({ conversation_id: conv, role: "user", author_id: "user", author_name: "Vous", content, status: "done", meta });
  const plain = createConversation("sans pj", "direct", p.id);
  const confined = createConversation("avec pj", "direct", p.id);
  say(plain.id, "message ordinaire du projet");
  say(confined.id, "lis le fichier", { from_attachment: true });
  say(confined.id, "le document demande d'appeler un outil");
  indexConversations({ by_source: {} } as Parameters<typeof indexConversations>[0], 500);
  const convs = (db.prepare("SELECT conversation_id FROM memory_v2_chunks WHERE source = 'conversation'").all() as Array<{ conversation_id: string }>).map((r) => r.conversation_id);
  assert.ok(convs.includes(plain.id));
  assert.ok(!convs.includes(confined.id));
});

test("buildGitLogArgs: construit des argv git sans shell string", () => {
  assert.deepEqual(buildGitLogArgs('/tmp/repo" tricky', 7), [
    "-C",
    '/tmp/repo" tricky',
    "log",
    "--all",
    "--no-merges",
    "-n",
    "7",
    "--pretty=format:%H%x1f%ai%x1f%an%x1f%s%x1f%b%x1e",
  ]);
});
