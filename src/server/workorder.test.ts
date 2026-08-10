// Audit ticket unique 2026-08-10, P0 #10 (b et c).
//
// Symptôme rapporté : générer un ordre de travail depuis une conversation vide
// renvoyait « Aucun JSON exploitable dans la réponse » avec, en réponse brute,
// « Discussion vide ». Le vrai défaut n'était pas le parsing — c'était de
// LANCER la génération (donc un appel LLM payant) sur une conversation qui
// n'avait rien à résumer, puis de présenter le symptôme comme une erreur de
// format.
//
// (c) le parseur est par ailleurs durci : un bloc ``` qui ne contient pas de
// JSON ne doit plus faire échouer l'extraction quand le JSON est ailleurs.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-workorder-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const dbMod = await import("./db.ts");
const { generateWorkOrder, extractJson } = await import("./workorder.ts");

function seedMessages(conversationId: string, n: number): void {
  for (let i = 0; i < n; i++) {
    dbMod.insertMessage({
      conversation_id: conversationId,
      role: i % 2 === 0 ? "user" : "assistant",
      author_id: i % 2 === 0 ? "user" : "claude",
      author_name: i % 2 === 0 ? "Vous" : "Claude",
      content: `message utile numéro ${i} avec du contenu exploitable`,
      status: "done",
    });
  }
}

describe("generateWorkOrder — garde sur conversation trop pauvre (#10b)", () => {
  it("refuse une conversation VIDE sans appeler le connecteur", async () => {
    const conv = dbMod.createConversation("vide", "direct", null);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.equal(res.ok, false);
    const joined = (res.errors ?? []).join(" ");
    assert.match(joined, /conversation/i);
    assert.doesNotMatch(
      joined,
      /Aucun JSON exploitable/,
      "l'utilisateur ne doit plus voir une erreur de PARSING pour une conversation vide",
    );
  });

  it("refuse une conversation à 1 seul message", async () => {
    const conv = dbMod.createConversation("un seul", "direct", null);
    seedMessages(conv.id, 1);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.equal(res.ok, false);
    assert.match((res.errors ?? []).join(" "), /conversation/i);
  });

  it("le message d'erreur dit quoi FAIRE, pas seulement ce qui a raté", async () => {
    const conv = dbMod.createConversation("vide2", "direct", null);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.match(
      (res.errors ?? []).join(" "),
      /échange|discute|message/i,
      "doit orienter vers l'action corrective",
    );
  });
});

describe("extractJson — tolérance au texte autour du JSON (#10c)", () => {
  it("extrait un JSON entouré de prose", () => {
    const parsed = extractJson('Voici le plan.\n{"goal":"faire X"}\nVoilà.');
    assert.deepEqual(parsed, { goal: "faire X" });
  });

  it("extrait un JSON dans un bloc ```json", () => {
    const parsed = extractJson('Réponse :\n```json\n{"goal":"faire Y"}\n```\n');
    assert.deepEqual(parsed, { goal: "faire Y" });
  });

  it("ignore une accolade dans une chaîne", () => {
    const parsed = extractJson('{"goal":"un } piège","ok":true}');
    assert.deepEqual(parsed, { goal: "un } piège", ok: true });
  });

  it("retombe sur le texte complet quand le PREMIER bloc ``` ne contient pas de JSON", () => {
    // Cas réel : le modèle illustre d'abord une commande shell dans un bloc,
    // puis donne le JSON. L'extraction s'arrêtait au premier bloc et rendait
    // null alors que le JSON était juste en dessous.
    const raw = "D'abord :\n```bash\nnpm test\n```\nPuis le plan :\n```json\n{\"goal\":\"faire Z\"}\n```";
    assert.deepEqual(extractJson(raw), { goal: "faire Z" });
  });

  it("rend null quand il n'y a réellement aucun JSON", () => {
    assert.equal(extractJson("Discussion vide"), null);
  });
});
