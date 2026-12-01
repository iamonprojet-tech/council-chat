// Au redémarrage, rien ne reste « en cours » à vie ; à l'arrêt, les programmes des IA ne survivent pas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-boot-")), "t.sqlite");
const { db, createConversation, insertMessage, reconcileStreamingMessagesAtBoot } = await import("./db.ts");
const agentic = await import("./agentic/store.ts");
const { runCliStream, killAllCliTrees } = await import("./connectors/process.ts");

test("réponses en flux : marquées interrompues, texte reçu gardé, les autres inchangées", () => {
  const conv = createConversation("t", "direct");
  const base = { conversation_id: conv.id, role: "assistant", author_id: "claude", author_name: "Claude" } as const;
  const partiel = insertMessage({ ...base, content: "début de réponse", status: "streaming" });
  const vide = insertMessage({ ...base, status: "streaming" });
  const fini = insertMessage({ ...base, content: "fini", status: "done" });
  assert.equal(reconcileStreamingMessagesAtBoot(), 2);
  const lire = (id: string) => db.prepare("SELECT content, status, meta FROM messages WHERE id=?").get(id) as { content: string; status: string; meta: string };
  assert.equal(lire(partiel.id).status, "error");
  assert.match(lire(partiel.id).content, /^début de réponse\n\n⏹️ Réponse interrompue/u);
  assert.equal(JSON.parse(lire(partiel.id).meta).user_aborted, true);
  assert.match(lire(vide.id).content, /^⏹️ Réponse interrompue/u);
  assert.equal(lire(fini.id).status, "done");
  assert.equal(lire(fini.id).content, "fini");
  assert.equal(reconcileStreamingMessagesAtBoot(), 0);
});

test("tâches autonomes : « en cours » devient interrompu, une attente de validation est gardée", () => {
  const enCours = agentic.createRun({ user_id: "u", conversation_id: "c1", goal: "g", model: "m" });
  const enAttente = agentic.createRun({ user_id: "u", conversation_id: "c2", goal: "g", model: "m" });
  db.prepare("UPDATE agentic_runs SET status='needs_confirm' WHERE id=?").run(enAttente.id);
  assert.equal(agentic.reconcileRunningAgenticRunsAtBoot(), 1);
  assert.equal(agentic.getRun(enCours.id)!.status, "aborted");
  assert.match(agentic.getRun(enCours.id)!.error ?? "", /redémarrage/u);
  assert.equal(agentic.getRun(enAttente.id)!.status, "needs_confirm");
});

test("arrêt du serveur : le programme d'une IA et ses descendants sont tués", async () => {
  // Une CLI qui lance un petit-enfant puis attend ; on mesure que les deux disparaissent.
  const gen = runCliStream("/bin/sh", ["-c", "sleep 60 & echo $!; wait"]);
  const premier = await gen.next();
  const petitEnfant = Number(String(premier.value).trim());
  assert.ok(petitEnfant > 1);
  killAllCliTrees();
  await assert.rejects(async () => { for await (const _ of gen) { /* vide */ } });
  await new Promise((r) => setTimeout(r, 150));
  assert.throws(() => process.kill(petitEnfant, 0), /ESRCH/u);
});
