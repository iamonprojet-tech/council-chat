// « Rien ne se perd » : une demande refusée par le serveur doit se reconnaître (`refused`) pour que l'écran
// rende le brouillon, la limite de longueur est UNE valeur partagée, et le dossier d'un projet créé par
// Boby est accepté comme contexte dès la première demande (liste « Dossiers autorisés » vide).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "boby-demande-")));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projets");
process.env.NODE_ENV = "test";
mkdirSync(join(TMP, "projets", "site"), { recursive: true });
mkdirSync(join(TMP, "ailleurs"), { recursive: true });

const { buildApp, SESSION_COOKIE, SESSION_TTL, validateContextPath, parseSendCommand } = await import("./app.ts");
const { createAuthSession, createConversation } = await import("./db.ts");
const { MAX_MESSAGE_CHARS } = await import("./limits.ts");

test("le dossier d'un projet créé par Boby est un contexte valide sans « Dossiers autorisés »", () => {
  assert.equal(validateContextPath(join(TMP, "projets", "site")).ok, true);
  assert.equal(validateContextPath(join(TMP, "projets")).ok, false, "la racine entière n'est pas un projet");
  assert.equal(validateContextPath(join(TMP, "ailleurs")).ok, false, "un autre dossier reste soumis à la liste autorisée");
  // L'enveloppe de confinement, quand elle est déclarée, s'applique aussi aux projets de Boby.
  process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT = join(TMP, "ailleurs");
  try { assert.equal(validateContextPath(join(TMP, "projets", "site")).ok, false); }
  finally { delete process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT; }
});

test("la limite de longueur du serveur est la valeur partagée avec l'écran", () => {
  const base = { type: "send", conversationId: "c", mode: "direct", participantIds: ["mock"] };
  assert.equal(typeof parseSendCommand({ ...base, text: "a".repeat(MAX_MESSAGE_CHARS) }), "object");
  assert.match(String(parseSendCommand({ ...base, text: "a".repeat(MAX_MESSAGE_CHARS + 1) })), new RegExp(`max ${MAX_MESSAGE_CHARS}`));
});

test("un envoi refusé avant tout tour est marqué `refused` et relié à sa conversation", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object");
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}` } });
  const events: Array<{ type: string; refused?: boolean; conversationId?: string }> = [];
  ws.on("message", (raw: Buffer) => events.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); setTimeout(() => reject(new Error("upgrade")), 8000); });
  try {
    const conv = createConversation("trop long", "direct", null);
    ws.send(JSON.stringify({ type: "send", conversationId: conv.id, mode: "direct", text: "a".repeat(MAX_MESSAGE_CHARS + 1), participantIds: ["mock"] }));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !events.some((e) => e.type === "error")) await new Promise((r) => setTimeout(r, 25));
    const refus = events.find((e) => e.type === "error");
    assert.equal(refus?.refused, true);
    assert.equal(refus?.conversationId, conv.id);
  } finally { ws.close(); await app.close(); }
});
