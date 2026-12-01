import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import Fastify from "fastify";
import { createConversation, insertMessage, db } from "./db.ts";
import { registerConversationFileRoutes } from "./conversation_files.ts";
import { openAtelier } from "./atelier.ts";

const app = Fastify();
registerConversationFileRoutes(app);
await app.ready();
function reply(id: string) {
  return insertMessage({ conversation_id: id, role: "assistant", author_id: "claude", author_name: "Claude", tier: 1, round: 0, content: "livré", status: "streaming" });
}
test("atelier : pièces jointes copiées, changements livrés et téléchargés, originaux conservés", async () => {
  const conv = createConversation("atelier", "direct");
  const uploaded = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": "application/octet-stream", "x-file-name": "devis.pdf" }, payload: "%PDF-1.7 ancien" });
  const file = uploaded.json().file;
  db.prepare("UPDATE conversation_files SET message_id = ? WHERE id = ?").run(reply(conv.id).id, file.id);
  const atelier = await openAtelier(conv.id);
  try {
    const input = join(atelier.path, "pieces", `${file.id}-devis.pdf`);
    assert.equal(readFileSync(input, "utf8"), "%PDF-1.7 ancien");
    writeFileSync(input, "%PDF-1.7 nouveau 250 EUR 8 rue Test");
    writeFileSync(join(atelier.path, "calcul.csv"), "prix,quantité\n250,2\n");
    writeFileSync(join(atelier.path, "script.py"), "print(500)");
    writeFileSync(join(atelier.path, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>');
    writeFileSync(join(atelier.path, "index.html"), "<!doctype html><title>Site</title><h1>Pressing</h1><script>document.title='ok'</script>");
    const msg = reply(conv.id);
    const delivered = await atelier.collect(msg.id);
    assert.equal(delivered.length, 4);
    // Une image livrée se montre dans le fil avec son vrai type ; un document n'a pas de route d'affichage.
    const logo = delivered.find((f) => f.name === "logo.svg")!;
    const shown = await app.inject(`/api/conversations/${conv.id}/files/${logo.id}/inline`);
    assert.equal(shown.statusCode, 200);
    assert.match(String(shown.headers["content-type"]), /^image\/svg\+xml/);
    assert.equal((await app.inject(`/api/conversations/${conv.id}/files/${delivered.find((f) => f.name.endsWith("csv"))!.id}/inline`)).statusCode, 404);
    // Une page web livrée s'affiche dans un bac à sable sans origine ni réseau ; le téléchargement reste une pièce jointe.
    const page = delivered.find((f) => f.name === "index.html")!;
    const preview = await app.inject(`/api/conversations/${conv.id}/files/${page.id}/preview`);
    assert.equal(preview.statusCode, 200);
    assert.match(String(preview.headers["content-type"]), /^text\/html/);
    // Mémoire provisoire posée sans toucher au doctype (sinon le navigateur passe en mode de compatibilité).
    assert.match(preview.body, /^<!doctype html><script>\(function\(\)\{var seed=\{\}/);
    assert.ok(preview.body.endsWith("<h1>Pressing</h1><script>document.title='ok'</script>"));
    assert.match(String(preview.headers["content-security-policy"]), /^sandbox allow-scripts allow-forms allow-modals; default-src 'none'/);
    assert.doesNotMatch(String(preview.headers["content-security-policy"]), /allow-same-origin/);
    assert.match(String(preview.headers["content-security-policy"]), /form-action 'none'/);
    assert.match(String((await app.inject(`/api/conversations/${conv.id}/files/${page.id}`)).headers["content-disposition"]), /^attachment/);
    // Ni un autre type, ni une page jointe par l'utilisateur n'a d'aperçu.
    assert.equal((await app.inject(`/api/conversations/${conv.id}/files/${file.id}/preview`)).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": "application/octet-stream", "x-file-name": "page.html" }, payload: "<h1>x</h1>" })).statusCode >= 400, true);
    const list = (await app.inject(`/api/conversations/${conv.id}/files`)).json().files;
    assert.equal(list.filter((f: any) => f.message_id === msg.id).length, 4);
    for (const f of delivered) {
      const download = await app.inject(`/api/conversations/${conv.id}/files/${f.id}`);
      assert.equal(download.statusCode, 200);
      assert.ok(download.body.includes(f.name.endsWith("pdf") ? "250 EUR 8 rue Test" : f.name.endsWith("html") ? "<h1>Pressing</h1>" : f.name.endsWith("svg") ? "<svg" : "250,2"));
    }
    assert.equal((await app.inject(`/api/conversations/${conv.id}/files/${file.id}`)).body, "%PDF-1.7 ancien");
  } finally { atelier.release(); }
  const next = await openAtelier(conv.id);
  try { assert.equal((await next.collect(reply(conv.id).id)).length, 0); } finally { next.release(); }
});
test("atelier : lien symbolique et faux PDF refusés sans livraison", async () => {
  const conv = createConversation("refus", "direct");
  const atelier = await openAtelier(conv.id);
  try {
    symlinkSync("/etc/passwd", join(atelier.path, "fuite.txt"));
    await assert.rejects(atelier.collect(reply(conv.id).id), /lien|refusé/);
  } finally { atelier.release(); }
  const recovered = await openAtelier(conv.id);
  try { assert.equal((await recovered.collect(reply(conv.id).id)).length, 0); } finally { recovered.release(); }
  const other = createConversation("signature", "direct");
  const bad = await openAtelier(other.id);
  try {
    writeFileSync(join(bad.path, "faux.pdf"), "MZpasunpdf");
    await assert.rejects(bad.collect(reply(other.id).id), /Type refusé/);
    assert.equal((await app.inject(`/api/conversations/${other.id}/files`)).json().files.length, 0);
  } finally { bad.release(); }
});
test("atelier : conversations inconnues et message étranger refusés", async () => {
  await assert.rejects(openAtelier("../echappement"));
  const conv = createConversation("A", "direct");
  const other = createConversation("B", "direct");
  const atelier = await openAtelier(conv.id);
  try {
    writeFileSync(join(atelier.path, "rapport.txt"), "bonjour");
    await assert.rejects(atelier.collect(reply(other.id).id), /message/);
  } finally { atelier.release(); }
});
test("atelier : deux tours sont sérialisés par discussion", async () => {
  const conv = createConversation("séquence", "direct");
  const first = await openAtelier(conv.id);
  let entered = false;
  const waiting = openAtelier(conv.id).then((a) => { entered = true; return a; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(entered, false);
  first.release();
  (await waiting).release();
});


test("atelier : nom multioctet accepté, copie bornée et nom livré conservé", async () => {
  const name = "é".repeat(110) + ".txt";
  const conv = createConversation("unicode", "direct");
  const uploaded = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name) }, payload: "original" });
  assert.equal(uploaded.statusCode, 201);
  const file = uploaded.json().file;
  db.prepare("UPDATE conversation_files SET message_id = ? WHERE id = ?").run(reply(conv.id).id, file.id);
  const { atelierInputs } = await import("./conversation_files.ts");
  const input = atelierInputs(conv.id)[0];
  assert.ok(Buffer.byteLength(input.name) <= 255);
  const atelier = await openAtelier(conv.id);
  try {
    writeFileSync(join(atelier.path, "pieces", input.name), "modifié");
    const delivered = await atelier.collect(reply(conv.id).id);
    assert.equal(delivered[0].name, name);
  } finally { atelier.release(); }
});

test("atelier : BOBY_ATELIER_ROOT place l'atelier hors du dépôt, refusé dans le dépôt", async () => {
  const conv = createConversation("atelier racine", "direct");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-atelier-root-")));
  try {
    process.env.BOBY_ATELIER_ROOT = root;
    const atelier = await openAtelier(conv.id);
    try { assert.ok(atelier.path.startsWith(join(root, "ateliers") + sep)); } finally { atelier.release(); }
    process.env.BOBY_ATELIER_ROOT = process.cwd();
    await assert.rejects(openAtelier(conv.id), /hors du dépôt/);
  } finally { delete process.env.BOBY_ATELIER_ROOT; rmSync(root, { recursive: true, force: true }); }
});

test("atelier : le juge peut livrer une synthèse", async () => {
  const conv = createConversation("atelier juge", "direct");
  const atelier = await openAtelier(conv.id);
  try {
    writeFileSync(join(atelier.path, "synthese.md"), "# Synthèse\n");
    const judge = insertMessage({ conversation_id: conv.id, role: "judge", author_id: "claude", author_name: "Claude", tier: 1, round: 0, content: "synthèse", status: "streaming" });
    assert.equal((await atelier.collect(judge.id)).length, 1);
  } finally { atelier.release(); }
});
