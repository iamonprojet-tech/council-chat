import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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

test("R23 : supprimer la discussion supprime ses projets confiés, dont celui qui attendait « C'est bon »", async () => {
  const { insertMission, getMission } = await import("./mission/store.ts");
  const conv = createConversation("Projet confié", "boby");
  const autre = createConversation("Autre", "boby");
  const now = new Date().toISOString();
  const mk = (id: string, conversationId: string) => ({ id, conversationId, request: "x", title: "t", state: "ready", step: 3, live: "", plan: null, builder: { id: "claude", name: "Claude" }, reviewer: null, turns: { used: 1, max: 4 }, calls: 1, estimate: "", findings: [], hasPreview: true, summary: null, question: null, error: null, startedAt: now, updatedAt: now, finishedAt: now }) as never;
  insertMission(mk("m-sup-1", conv.id)); insertMission(mk("m-sup-2", autre.id));
  setConversationArchived(conv.id, true);
  assert.equal(deleteConversationForever(conv.id), "deleted");
  assert.equal(getMission("m-sup-1"), null);
  assert.ok(getMission("m-sup-2"), "la mission d'une autre discussion reste");
});

test("X3 : un projet confié encore en cours empêche la suppression définitive ; rien n'est touché", async () => {
  const { insertMission, getMission } = await import("./mission/store.ts");
  const conv = createConversation("Projet en cours", "boby");
  const now = new Date().toISOString();
  const dir = join(dataRoot(), "conversation-projects", conv.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), "<h1>x</h1>");
  insertMission({ id: "m-run-1", conversationId: conv.id, request: "x", title: "t", state: "building", step: 2, live: "", plan: null, builder: { id: "claude", name: "Claude" }, reviewer: null, turns: { used: 1, max: 4 }, calls: 1, estimate: "", findings: [], hasPreview: false, summary: null, question: null, error: null, startedAt: now, updatedAt: now, finishedAt: null } as never);
  setConversationArchived(conv.id, true);
  assert.equal(deleteConversationForever(conv.id), "running");
  assert.ok(getConversation(conv.id) && existsSync(dir) && getMission("m-run-1"), "rien n'a bougé");
});

test("Y4 : si les projets confiés ne peuvent pas être supprimés, la discussion reste entière et l'erreur remonte", async () => {
  const { insertMission, getMission } = await import("./mission/store.ts");
  const { db } = await import("./db.ts");
  const conv = createConversation("Suppression refusée", "boby");
  const now = new Date().toISOString();
  const dir = join(dataRoot(), "conversation-projects", conv.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), "<h1>x</h1>");
  insertMission({ id: "m-del-1", conversationId: conv.id, request: "x", title: "t", state: "ready", step: 3, live: "", plan: null, builder: { id: "claude", name: "Claude" }, reviewer: null, turns: { used: 1, max: 4 }, calls: 1, estimate: "", findings: [], hasPreview: true, summary: null, question: null, error: null, startedAt: now, updatedAt: now, finishedAt: now } as never);
  setConversationArchived(conv.id, true);
  db.exec("CREATE TRIGGER y4_refus BEFORE DELETE ON missions_courtes BEGIN SELECT RAISE(ABORT, 'refus'); END");
  try {
    assert.throws(() => deleteConversationForever(conv.id), /refus/);
    assert.ok(getConversation(conv.id) && getMission("m-del-1") && existsSync(dir), "rien n'a été supprimé à moitié");
  } finally { db.exec("DROP TRIGGER y4_refus"); }
  assert.equal(deleteConversationForever(conv.id), "deleted");
});

test("AA4 : un dossier qui résiste après la suppression est journalisé ; la discussion est dite supprimée et les autres dossiers partent", { skip: process.getuid?.() === 0 && "root passe outre les droits des dossiers" }, (t) => {
  const conv = createConversation("Dossier verrouillé", "direct");
  const fichiers = join(dataRoot(), "conversation-files", conv.id);
  const projet = join(dataRoot(), "conversation-projects", conv.id);
  mkdirSync(join(fichiers, "sous-dossier"), { recursive: true });
  writeFileSync(join(fichiers, "sous-dossier", "a.txt"), "x");
  mkdirSync(projet, { recursive: true });
  writeFileSync(join(projet, "index.html"), "<h1>x</h1>");
  setConversationArchived(conv.id, true);
  const erreurs = t.mock.method(console, "error", () => {});
  chmodSync(fichiers, 0o500); // « sous-dossier » ne peut plus être retiré
  try {
    assert.equal(deleteConversationForever(conv.id), "deleted", "l'appelant écrit l'audit et répond « supprimée »");
  } finally { chmodSync(fichiers, 0o700); }
  assert.equal(getConversation(conv.id), null);
  assert.equal(existsSync(projet), false, "le dossier du projet part malgré l'échec du premier");
  assert.ok(erreurs.mock.calls.some((c) => /conversation\.delete\.dir/.test(String(c.arguments[0]))), "l'échec est journalisé");
  rmSync(fichiers, { recursive: true, force: true });
});
