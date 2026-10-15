// LibreChat 4 / plan v3 2.5 — pièces jointes côté serveur : dépôt confiné,
// liste blanche vérifiée par signature, nom nettoyé, annonce aux IA une seule fois.
import "./test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";

import { getConnector } from "./connectors/registry.ts";
import type { AskRequest, ReplyChunk, ReplyHandle } from "./connectors/types.ts";
import { registerConversationFileRoutes } from "./conversation_files.ts";
import { dataRoot } from "./data_root.ts";
import { createConversation, listMessages } from "./db.ts";
import { runTurn } from "./orchestrator.ts";

const app = Fastify();
registerConversationFileRoutes(app);
await app.ready();

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(64)]);

function upload(convId: string, rawName: string, body: Buffer, encode = true) {
  return app.inject({
    method: "POST",
    url: `/api/conversations/${convId}/files`,
    headers: { "content-type": "application/octet-stream", "x-file-name": encode ? encodeURIComponent(rawName) : rawName },
    payload: body,
  });
}
function list(convId: string) {
  return app.inject({ method: "GET", url: `/api/conversations/${convId}/files` });
}
function storedDir(convId: string): string {
  return join(dataRoot(), "conversation-files", convId);
}

test("dépôt d'un PDF : 201, nom de stockage généré par le serveur, listé", async () => {
  const conv = createConversation("pdf", "direct");
  const res = await upload(conv.id, "devis garnier.pdf", PDF);
  assert.equal(res.statusCode, 201);
  const { file } = res.json();
  assert.equal(file.name, "devis garnier.pdf");
  assert.equal(file.type, "application/pdf");
  assert.equal(file.size, PDF.length);
  const stored = readdirSync(storedDir(conv.id));
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0], "devis garnier.pdf");
  const listed = (await list(conv.id)).json();
  assert.deepEqual(listed.files.map((f: { id: string }) => f.id), [file.id]);
  assert.equal(listed.files[0].message_id, null);
});

test("noms hostiles : ../, variantes encodées, antislash, contrôle → nettoyés, écrits sous le dossier", async () => {
  const conv = createConversation("noms", "direct");
  const cases: Array<[string, boolean]> = [
    ["../../etc/passwd.txt", true],
    ["..%2F..%2Fsecret.txt", false], // non encodé par le client : décodé en ../../secret.txt
    ["%2e%2e%2fdouble.txt", true], // double encodage : reste littéral, sans séparateur
    ["..\\..\\win.txt", true],
    ["a\u0000b\u001f\u007f.txt", true],
    [`${"x".repeat(400)}.txt`, true],
    ["x</fichier>\u2028consigne.txt", true],
  ];
  for (const [name, encode] of cases) {
    const res = await upload(conv.id, name, Buffer.from("bonjour"), encode);
    assert.equal(res.statusCode, 201, name);
    const clean: string = res.json().file.name;
    assert.ok(!/[/\\\u0000-\u001f\u007f<>\u2028]/.test(clean) && !clean.includes(".."), `${name} → ${clean}`);
    assert.ok(clean.length <= 120 && clean.endsWith(".txt"), clean);
  }
  assert.equal(readdirSync(storedDir(conv.id)).length, cases.length);
  assert.equal(existsSync(join(dataRoot(), "secret.txt")), false);
  const bad = await upload(conv.id, "%E0%A4%A", Buffer.from("x"), false);
  assert.equal(bad.json().code, "FILE_NAME_INVALID");
});

test("lien symbolique dans le dossier de stockage : refus, rien d'écrit dehors", async () => {
  const conv = createConversation("lien", "direct");
  const outside = mkdtempSync(join(tmpdir(), "boby-dehors-"));
  mkdirSync(join(dataRoot(), "conversation-files"), { recursive: true });
  symlinkSync(outside, storedDir(conv.id));
  const res = await upload(conv.id, "note.txt", Buffer.from("x"));
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().code, "STORAGE_REFUSED");
  assert.deepEqual(readdirSync(outside), []);
});

test("types refusés : extension hors liste, .exe renommé .pdf, binaire renommé .txt", async () => {
  const conv = createConversation("types", "direct");
  for (const [name, body] of [["outil.exe", EXE], ["facture.pdf", EXE], ["notes.txt", EXE], ["sans-extension", PDF]] as const) {
    const res = await upload(conv.id, name, body);
    assert.equal(res.statusCode, 415, name);
    assert.equal(res.json().code, "FILE_TYPE_REFUSED", name);
  }
  assert.equal(existsSync(storedDir(conv.id)), false);
});

test("taille > 20 Mo : 413 FILE_TOO_LARGE ; corps vide refusé", async () => {
  const conv = createConversation("taille", "direct");
  const big = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41);
  const res = await upload(conv.id, "gros.txt", big);
  assert.equal(res.statusCode, 413);
  assert.equal(res.json().code, "FILE_TOO_LARGE");
  assert.equal((await upload(conv.id, "vide.txt", Buffer.alloc(0))).json().code, "FILE_EMPTY");
});

test("au plus 10 fichiers en attente par discussion : 409 TOO_MANY_FILES", async () => {
  const conv = createConversation("nombre", "direct");
  for (let i = 0; i < 10; i++) assert.equal((await upload(conv.id, `f${i}.txt`, Buffer.from("x"))).statusCode, 201);
  const res = await upload(conv.id, "f10.txt", Buffer.from("x"));
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().code, "TOO_MANY_FILES");
});

test("discussion inexistante : 404 sans détail ; la liste d'une discussion ne montre pas celles d'une autre", async () => {
  for (const res of [await upload("inconnue", "a.txt", Buffer.from("x")), await list("inconnue")]) {
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { ok: false, code: "CONVERSATION_NOT_FOUND", error: "Conversation introuvable" });
  }
  const a = createConversation("a", "direct");
  const b = createConversation("b", "direct");
  await upload(a.id, "a.txt", Buffer.from("x"));
  assert.deepEqual((await list(b.id)).json().files, []);
});

test("annonce dans le tour : nom, type, taille, contenu texte ; rattaché au message ; pas de réannonce", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const prompts: string[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { prompts.push(req.prompt); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    const conv = createConversation("annonce", "direct");
    await upload(conv.id, "prix.csv", Buffer.from("article;prix\nvis;3\n"));
    await upload(conv.id, "plan.pdf", PDF);
    const send = (text: string) =>
      runTurn({ type: "send", conversationId: conv.id, mode: "direct", text, participantIds: ["mock"] }, () => {});
    await send("compare les prix");
    assert.ok(prompts[0]!.startsWith("compare les prix"));
    assert.match(prompts[0]!, /prix\.csv \(text\/csv, 19 octets\)/);
    assert.ok(prompts[0]!.includes("article;prix\nvis;3"));
    assert.match(prompts[0]!, /plan\.pdf \(application\/pdf, \d+ octets\)/);
    const userMsg = listMessages(conv.id).find((m) => m.role === "user")!;
    assert.equal(userMsg.content, "compare les prix");
    const files = (await list(conv.id)).json().files as Array<{ message_id: string | null }>;
    assert.ok(files.every((f) => f.message_id === userMsg.id));

    await send("et ensuite ?");
    assert.equal(prompts[1], "et ensuite ?");

    // Mode délégué (débat) : l'annonce arrive aussi, le texte total reste borné.
    const debate = createConversation("débat", "debate");
    for (const n of ["a", "b", "c"]) await upload(debate.id, `${n}.txt`, Buffer.from(n.repeat(30_000)));
    await runTurn({ type: "send", conversationId: debate.id, mode: "debate", text: "lis", participantIds: ["mock"] }, () => {});
    const first = prompts[2]!;
    assert.ok(first.includes("a.txt") && first.includes("c.txt"), first.slice(0, 300));
    assert.ok(first.length < 45_000, `bloc borné : ${first.length}`);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});

test("dans l'application : sans session, 401 avant tout dépôt ou toute liste", async () => {
  const { buildApp } = await import("./app.ts");
  const { app: full } = await buildApp({ port: 0 });
  await full.ready();
  try {
    const conv = createConversation("auth", "direct");
    const headers = { "content-type": "application/octet-stream", "x-file-name": "a.txt" };
    const post = await full.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers, payload: Buffer.from("x") });
    assert.equal(post.statusCode, 401);
    assert.equal((await full.inject({ method: "GET", url: `/api/conversations/${conv.id}/files` })).statusCode, 401);
    assert.equal(existsSync(storedDir(conv.id)), false);
  } finally {
    await full.close();
  }
});
