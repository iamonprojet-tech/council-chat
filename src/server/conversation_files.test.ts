// LibreChat 4 / plan v3 2.5 — pièces jointes côté serveur : dépôt confiné,
// liste blanche vérifiée par signature, nom nettoyé, quotas, retrait avant envoi.
import "./test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import Fastify from "fastify";

import { registerConversationFileRoutes } from "./conversation_files.ts";
import { dataRoot } from "./data_root.ts";
import { createConversation, db } from "./db.ts";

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
function stored(convId: string): string[] {
  return existsSync(storedDir(convId)) ? readdirSync(storedDir(convId)) : [];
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
    ["x</fichier>\u2028consigne\u202efdp\u061c.exe.txt", true],
  ];
  for (const [name, encode] of cases) {
    const res = await upload(conv.id, name, Buffer.from("bonjour"), encode);
    assert.equal(res.statusCode, 201, name);
    const clean: string = res.json().file.name;
    assert.ok(!/[/\\\u0000-\u001f\u007f<>\u2028\u202e\u061c]/.test(clean) && !clean.includes(".."), `${name} → ${clean}`);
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
  const zip = (inner: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`\0\0${inner}document.xml`)]);
  assert.equal((await upload(conv.id, "faux.xlsx", zip("word/"))).json().code, "FILE_TYPE_REFUSED");
  for (const type of ["application/json", "image/png"]) {
    const res = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": type, "x-file-name": "a.png" }, payload: "{}" });
    assert.equal(res.json().code, "FILE_TYPE_REFUSED", type);
  }
  assert.deepEqual(stored(conv.id), []);
  assert.equal((await upload(conv.id, "devis.docx", zip("word/"))).statusCode, 201);
});

test("vraie connexion HTTP : un refus en cours de flux renvoie quand même le code", async () => {
  const conv = createConversation("http", "direct");
  const server = Fastify();
  registerConversationFileRoutes(server);
  const base = await server.listen({ port: 0, host: "127.0.0.1" });
  try {
    for (const [name, body, code] of [["gros.exe.pdf", Buffer.concat([EXE, Buffer.alloc(8 * 1024 * 1024)]), "FILE_TYPE_REFUSED"], ["flux.txt", Buffer.alloc(21 * 1024 * 1024, 0x41), "FILE_TOO_LARGE"]] as const) {
      const res = await fetch(`${base}/api/conversations/${conv.id}/files`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-file-name": name },
        body: Readable.toWeb(Readable.from([body])) as ReadableStream, // sans Content-Length
        duplex: "half",
      } as RequestInit);
      assert.equal(((await res.json()) as { code: string }).code, code, name);
    }
  } finally {
    await server.close();
  }
  assert.deepEqual(stored(conv.id), []);
});

test("taille > 20 Mo : 413 FILE_TOO_LARGE ; corps vide refusé", async () => {
  const conv = createConversation("taille", "direct");
  const big = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41);
  const res = await upload(conv.id, "gros.txt", big);
  assert.equal(res.statusCode, 413);
  assert.equal(res.json().code, "FILE_TOO_LARGE");
  assert.equal((await upload(conv.id, "vide.txt", Buffer.alloc(0))).json().code, "FILE_EMPTY");
  // Corps en flux sans Content-Length : coupé au passage de la limite, rien ne reste.
  const chunk = Buffer.alloc(1024 * 1024, 0x41);
  const streamed = await app.inject({
    method: "POST",
    url: `/api/conversations/${conv.id}/files`,
    headers: { "content-type": "application/octet-stream", "x-file-name": "flux.txt" },
    payload: Readable.from((function* () { for (let i = 0; i < 21; i++) yield chunk; })()),
  });
  assert.equal(streamed.json().code, "FILE_TOO_LARGE");
  assert.deepEqual(stored(conv.id), []);
});

test("au plus 10 fichiers en attente ; retrait d'une puce en attente seulement", async () => {
  const conv = createConversation("nombre", "direct");
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) ids.push((await upload(conv.id, `f${i}.txt`, Buffer.from("x"))).json().file.id);
  const res = await upload(conv.id, "f10.txt", Buffer.from("x"));
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().code, "TOO_MANY_FILES");
  const del = (c: string, f: string) => app.inject({ method: "DELETE", url: `/api/conversations/${c}/files/${f}` });
  assert.equal((await del(createConversation("autre", "direct").id, ids[0]!)).statusCode, 404);
  assert.deepEqual((await del(conv.id, ids[0]!)).json(), { ok: true });
  assert.equal(readdirSync(storedDir(conv.id)).length, 9);
  assert.equal((await upload(conv.id, "f10.txt", Buffer.from("x"))).statusCode, 201);
  db.prepare("UPDATE conversation_files SET message_id = 'm' WHERE id = ?").run(ids[1]!);
  assert.equal((await del(conv.id, ids[1]!)).json().code, "FILE_NOT_FOUND");
});

test("dépôts simultanés : 10 au plus ; retrait refusé si le fichier ne peut pas partir", async () => {
  const conv = createConversation("simultanés", "direct");
  const all = await Promise.all(Array.from({ length: 11 }, (_, i) => upload(conv.id, `p${i}.txt`, Buffer.from("x"))));
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [...Array(10).fill(201), 409]);
  assert.equal(stored(conv.id).length, 10);
  chmodSync(storedDir(conv.id), 0o500);
  try {
    const res = await app.inject({ method: "DELETE", url: `/api/conversations/${conv.id}/files/${all.find((r) => r.statusCode === 201)!.json().file.id}` });
    assert.equal(res.json().code, "STORAGE_REFUSED");
  } finally {
    chmodSync(storedDir(conv.id), 0o700);
  }
  assert.equal((await list(conv.id)).json().files.length, 10);
});

test("quota : 200 Mo par discussion, refus 413 QUOTA_EXCEEDED", async () => {
  const conv = createConversation("quota", "direct");
  db.prepare("INSERT INTO conversation_files (id,conversation_id,message_id,original_name,storage_name,mime,size,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run("q1", conv.id, "m", "ancien.pdf", "x.pdf", "application/pdf", 200 * 1024 * 1024, new Date().toISOString());
  const res = await upload(conv.id, "plus.txt", Buffer.from("x"));
  assert.equal(res.statusCode, 413);
  assert.equal(res.json().code, "QUOTA_EXCEEDED");
  assert.deepEqual(stored(conv.id), []);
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
    assert.equal((await full.inject({ method: "GET", url: `/api/conversations/${conv.id}/files/inconnu` })).statusCode, 401);
    assert.equal(existsSync(storedDir(conv.id)), false);
  } finally {
    await full.close();
  }
});

test("consultation : octets originaux, téléchargement sûr, conversation et fichier strictement associés", async () => {
  const a = createConversation("documents A", "direct");
  const b = createConversation("documents B", "direct");
  const file = (await upload(a.id, "devis d’été (final)'s.txt", Buffer.from("Total 105 euros"))).json().file;
  const response = await app.inject({ method: "GET", url: `/api/conversations/${a.id}/files/${file.id}` });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, "Total 105 euros");
  assert.equal(response.headers["content-type"], "application/octet-stream");
  assert.match(String(response.headers["content-disposition"]), /attachment; filename\*=UTF-8''devis%20d%E2%80%99%C3%A9t%C3%A9%20%28final%29%27s.txt/);
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  for (const url of [`/api/conversations/${b.id}/files/${file.id}`, `/api/conversations/${a.id}/files/inconnu`]) {
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 404);
  }
  const stored = db.prepare("SELECT storage_name FROM conversation_files WHERE id = ?").get(file.id) as { storage_name: string };
  const path = join(storedDir(a.id), stored.storage_name);
  unlinkSync(path);
  symlinkSync("inexistant", path);
  assert.equal((await app.inject({ method: "GET", url: `/api/conversations/${a.id}/files/${file.id}` })).statusCode, 404, "ne suit jamais un lien symbolique");
});
