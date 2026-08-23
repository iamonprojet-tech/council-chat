// Audit ticket unique 2026-08-10, P0 #9.
//
// Le mode était écrit à la CRÉATION de la conversation puis jamais réaligné :
// une conversation créée en « direct » puis menée en débat restait libellée
// DIRECT dans la sidebar, et un item « AGENTIQUE » ouvrait une conversation
// Projet. Le libellé lu depuis `conversations.mode` mentait donc sur le
// contenu réel.
//
// Contrat vérifié ici : lancer un tour dans un mode donné réaligne le mode
// persisté ET annonce le changement sur le canal temps réel, pour que la
// sidebar se corrige sans rechargement.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-orchestrator-mode-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const dbMod = await import("../../src/server/db.ts");
const orchMod = await import("../../src/server/orchestrator.ts");
type ServerEvent = import("../../src/server/protocol.ts").ServerEvent;

/**
 * On lance le tour SANS participant résoluble : le tour s'arrête aussitôt,
 * ce qui isole exactement le comportement testé (réalignement du mode) sans
 * dépendre d'un connecteur réseau. C'est aussi le contrat voulu — le libellé
 * doit refléter le mode choisi par Bibi même si le tour échoue derrière.
 */
async function runTurnInMode(
  conversationId: string,
  mode: string,
  expectedProjectId?: string | null,
): Promise<ServerEvent[]> {
  const events: ServerEvent[] = [];
  await orchMod.runTurn(
    {
      type: "send",
      conversationId,
      mode: mode as never,
      text: "peu importe",
      participantIds: ["connecteur-inexistant"],
      expectedProjectId,
    },
    (e) => events.push(e),
  );
  return events;
}

test("un tour en débat réaligne le mode persisté d'une conversation créée en direct", async () => {
  const conv = dbMod.createConversation("Conseil 13:42", "direct", null);
  assert.equal(dbMod.getConversation(conv.id)?.mode, "direct");

  await runTurnInMode(conv.id, "debate");

  assert.equal(
    dbMod.getConversation(conv.id)?.mode,
    "debate",
    "le mode persisté doit suivre le mode réellement utilisé",
  );
});

test("le réalignement du mode est annoncé en temps réel (sidebar sans rechargement)", async () => {
  const conv = dbMod.createConversation("Conseil 14:05", "direct", null);

  const events = await runTurnInMode(conv.id, "agentique");

  const changed = events.find((e) => e.type === "conversation.mode_changed");
  assert.ok(changed, "un événement conversation.mode_changed doit être émis");
  assert.equal(changed.conversationId, conv.id);
  assert.equal(changed.mode, "agentique");
});

test("un tour dans le mode DÉJÀ persisté n'émet aucun changement", async () => {
  const conv = dbMod.createConversation("Débat en cours", "debate", null);

  const events = await runTurnInMode(conv.id, "debate");

  assert.equal(
    events.filter((e) => e.type === "conversation.mode_changed").length,
    0,
    "pas d'événement inutile quand le mode n'a pas bougé",
  );
  assert.equal(dbMod.getConversation(conv.id)?.mode, "debate");
});

test("mode Projet sans liaison explicite → refus avant participant et sans message", async () => {
  const project = dbMod.createProject(
    "Projet historique",
    null,
    "#fff",
    "projet-historique-binding",
    join(temp, "projet-historique-binding", "repo"),
  );
  const conv = dbMod.createConversation("Projet", "direct", project.id);

  const events = await runTurnInMode(conv.id, "projet");

  assert.ok(events.some((event) => event.type === "error" && /Cible Projet/.test(event.message)));
  assert.equal(dbMod.listMessages(conv.id).length, 0);
  assert.equal(dbMod.getConversation(conv.id)?.mode, "direct");
});

test("mode Projet avec liaison identique → franchit le gate de cible", async () => {
  const project = dbMod.createProject(
    "Projet confirmé",
    null,
    "#fff",
    "projet-confirme-binding",
    join(temp, "projet-confirme-binding", "repo"),
  );
  const conv = dbMod.createConversation("Projet", "direct", project.id);

  const events = await runTurnInMode(conv.id, "projet", project.id);

  assert.equal(events.some((event) => event.type === "error" && /Cible Projet/.test(event.message)), false);
  assert.ok(events.some((event) => event.type === "error" && /Aucun participant/.test(event.message)));
  assert.equal(dbMod.getConversation(conv.id)?.mode, "projet");
});

test("mode Projet avec cible null explicitement confirmée → auto-création autorisée", async () => {
  const conv = dbMod.createConversation("Nouveau projet", "direct", null);

  const events = await runTurnInMode(conv.id, "projet", null);

  assert.equal(events.some((event) => event.type === "error" && /Cible Projet/.test(event.message)), false);
  assert.ok(events.some((event) => event.type === "error" && /Aucun participant/.test(event.message)));
  assert.equal(dbMod.getConversation(conv.id)?.mode, "projet");
});
