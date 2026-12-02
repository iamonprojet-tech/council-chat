// Tests de l'API éditeur (workspace cloisonné). Couvre TOUS les endpoints + le cloisonnement
// durci après audit Codex : path-traversal, symlink-escape (feuille + ancêtre), allowlist
// d'extension / refus dotfiles, plafonds de taille, ai-edit (via connecteur mock).
//
// L'env est forcé AVANT l'import de routes.ts (qui lit BOBY_EDITOR_ROOT/CONNECTOR au chargement) :
//  - BOBY_EDITOR_ROOT  → workspace temp jetable (jamais data/ de prod)
//  - BOBY_EDITOR_CONNECTOR=mock → ai-edit n'invoque pas le CLI claude réel
//  - BOBY_DB_PATH      → DB temp (registry importe db.ts au chargement) — jamais la DB prod.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = mkdtempSync(join(tmpdir(), "boby-editor-ws-"));
const OUTSIDE = mkdtempSync(join(tmpdir(), "boby-editor-out-"));
process.env.BOBY_EDITOR_ROOT = ROOT;
process.env.BOBY_EDITOR_CONNECTOR = "mock";
process.env.BOBY_DB_PATH = join(tmpdir(), `boby-editor-test-${process.pid}.sqlite`);

const Fastify = (await import("fastify")).default;
const { registerEditorRoutes } = await import("./routes.ts");

let app: Awaited<ReturnType<typeof Fastify>>;

before(async () => {
  app = Fastify({ logger: false });
  registerEditorRoutes(app);
  await app.ready();
});

after(async () => {
  await app.close();
  for (const d of [ROOT, OUTSIDE]) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  try { rmSync(process.env.BOBY_DB_PATH!, { force: true }); } catch { /* ignore */ }
});

// --- tree ------------------------------------------------------------------
test("GET /tree renvoie l'arbo et crée le fichier de bienvenue", async () => {
  const res = await app.inject({ method: "GET", url: "/api/editor/tree" });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.root, "editor-workspace");
  assert.ok(Array.isArray(body.tree));
  assert.ok(body.tree.some((n: { name: string }) => n.name === "bienvenue.md"));
});

test("GET /tree ignore node_modules et les symlinks", async () => {
  mkdirSync(join(ROOT, "node_modules", "x"), { recursive: true });
  writeFileSync(join(ROOT, "node_modules", "x", "a.js"), "1");
  symlinkSync(OUTSIDE, join(ROOT, "link-out"), "dir"); // symlink-dir vers l'extérieur
  const res = await app.inject({ method: "GET", url: "/api/editor/tree" });
  const names = JSON.stringify(res.json().tree);
  assert.ok(!names.includes("node_modules"), "node_modules doit être masqué");
  assert.ok(!names.includes("link-out"), "un symlink ne doit jamais apparaître dans l'arbo");
});

// --- file GET --------------------------------------------------------------
test("GET /file lit un fichier texte du workspace", async () => {
  writeFileSync(join(ROOT, "hello.ts"), "export const x = 1;\n");
  const res = await app.inject({ method: "GET", url: "/api/editor/file?path=hello.ts" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().content, "export const x = 1;\n");
});

test("GET /file → 404 si absent, 400 si traversal, 400 si extension non autorisée", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/api/editor/file?path=nope.ts" })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/api/editor/file?path=" + encodeURIComponent("../../etc/passwd") })).statusCode, 400);
  writeFileSync(join(ROOT, "blob.bin"), "x");
  assert.equal((await app.inject({ method: "GET", url: "/api/editor/file?path=blob.bin" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/editor/file?path=.env" })).statusCode, 400);
});

test("GET /file → 400 sur un symlink-feuille pointant hors racine", async () => {
  const secret = join(OUTSIDE, "secret.ts");
  writeFileSync(secret, "TOP SECRET");
  symlinkSync(secret, join(ROOT, "leak.ts"), "file");
  const res = await app.inject({ method: "GET", url: "/api/editor/file?path=leak.ts" });
  assert.equal(res.statusCode, 400, "lire via un symlink hors racine doit être refusé");
});

// --- file POST -------------------------------------------------------------
test("POST /file crée un fichier (sous-dossier) et le relit", async () => {
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "sub/dir/new.ts", content: "const a = 2;" } });
  assert.equal(res.statusCode, 200);
  assert.ok(existsSync(join(ROOT, "sub", "dir", "new.ts")));
  const back = await app.inject({ method: "GET", url: "/api/editor/file?path=" + encodeURIComponent("sub/dir/new.ts") });
  assert.equal(back.json().content, "const a = 2;");
});

test("une modification exige le fichier lu, même après suppression ; sa recréation doit être explicite", async () => {
  const path = "supprime.md";
  writeFileSync(join(ROOT, path), "Première version longue");
  const original = (await app.inject({ method: "GET", url: "/api/editor/file?path=" + path })).json();
  rmSync(join(ROOT, path));
  const post = (body: { content: string; base_revision?: string }) =>
    app.inject({ method: "POST", url: "/api/editor/file", payload: { path, ...body } });
  assert.equal((await post({ content: "à garder", base_revision: original.base_revision })).statusCode, 409);
  assert.equal(existsSync(join(ROOT, path)), false);
  const restored = await post({ content: "Une nouvelle version longue" });
  assert.equal(restored.statusCode, 200);
  assert.equal((await post({ content: "Été", base_revision: restored.json().base_revision })).statusCode, 200);
  assert.equal(readFileSync(join(ROOT, path), "utf8"), "Été");
});

test("POST /file : « Nouveau » sur un fichier existant est refusé (409) et le contenu reste intact", async () => {
  writeFileSync(join(ROOT, "precieux.md"), "à garder\n");
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "precieux.md", content: "" } });
  assert.equal(res.statusCode, 409);
  assert.equal(readFileSync(join(ROOT, "precieux.md"), "utf8"), "à garder\n");
});

test("POST /file : deux fenêtres, la sauvegarde périmée est refusée (409), la bonne passe", async () => {
  writeFileSync(join(ROOT, "duo.md"), "base\n");
  const url = "/api/editor/file?path=duo.md";
  const a = (await app.inject({ method: "GET", url })).json();
  const b = (await app.inject({ method: "GET", url })).json();
  const post = (content: string, base_revision: string) => app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "duo.md", content, base_revision } });
  const saved = await post("base\nligne de B\n", b.base_revision);
  assert.equal(saved.statusCode, 200);
  assert.equal((await post("base\nligne de A\n", a.base_revision)).statusCode, 409);
  assert.equal(readFileSync(join(ROOT, "duo.md"), "utf8"), "base\nligne de B\n");
  // Après relecture, A repart de la version actuelle ; et la réponse de B donne déjà la suite.
  assert.equal((await post("suite\n", saved.json().base_revision)).statusCode, 200);
});

test("POST /file refuse la traversée et n'écrit RIEN hors racine", async () => {
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "../escape.ts", content: "pwned" } });
  assert.equal(res.statusCode, 400);
  assert.ok(!existsSync(join(OUTSIDE, "escape.ts")));
  assert.ok(!existsSync(join(ROOT, "..", "escape.ts")));
});

test("POST /file refuse l'écriture via un dossier-symlink (ancêtre) vers l'extérieur", async () => {
  symlinkSync(OUTSIDE, join(ROOT, "evil"), "dir");
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "evil/inside.ts", content: "x" } });
  assert.equal(res.statusCode, 400, "écrire via un ancêtre symlinké doit être refusé");
  assert.ok(!existsSync(join(OUTSIDE, "inside.ts")), "aucune écriture ne doit atteindre l'extérieur");
});

test("POST /file refuse la création en profondeur sous un ancêtre symlinké (remontée lexicale)", async () => {
  // Le dossier intermédiaire n'existe pas : safePath remonte jusqu'à l'ancêtre existant,
  // qui est le symlink vers l'extérieur → refus, sans rien créer dehors.
  symlinkSync(OUTSIDE, join(ROOT, "evil-deep"), "dir");
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "evil-deep/sub/deep.ts", content: "x" } });
  assert.equal(res.statusCode, 400, "un ancêtre symlinké doit être refusé même en profondeur");
  assert.ok(!existsSync(join(OUTSIDE, "sub")), "aucun dossier ne doit être créé hors racine");
});

test("POST /file refuse un dangling-symlink en feuille (pas d'écriture hors racine)", async () => {
  const ghost = join(OUTSIDE, "ghost.ts"); // n'existe PAS → le symlink est cassé
  symlinkSync(ghost, join(ROOT, "dangling.ts"), "file");
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "dangling.ts", content: "pwned" } });
  assert.equal(res.statusCode, 400, "un symlink cassé ne doit jamais servir de cible d'écriture");
  assert.ok(!existsSync(ghost), "writeFileSync ne doit pas avoir suivi le lien hors racine");
});

test("POST /file refuse un chemin 'fichier-en-tant-que-dossier' (400 net, pas 500 ENOTDIR)", async () => {
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "leaf.ts", content: "x" } })).statusCode, 200);
  const res = await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "leaf.ts/child.ts", content: "y" } });
  assert.equal(res.statusCode, 400, "écrire SOUS un fichier doit donner 400, pas 500");
  assert.ok(!res.payload.includes(ROOT), "la réponse d'erreur ne doit pas fuiter le chemin absolu");
});

test("POST /file refuse les dotfiles et le contenu trop gros", async () => {
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: ".env", content: "K=v" } })).statusCode, 400);
  const big = "a".repeat(1_000_001);
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "big.ts", content: big } })).statusCode, 413);
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/file", payload: { path: "x.ts" } })).statusCode, 400); // content manquant
});

// --- ai-edit ---------------------------------------------------------------
test("POST /ai-edit renvoie une proposition (connecteur mock) sans rien sauver", async () => {
  const res = await app.inject({ method: "POST", url: "/api/editor/ai-edit", payload: { path: "hello.ts", content: "const x = 1;", instruction: "ajoute un commentaire" } });
  assert.equal(res.statusCode, 200);
  assert.equal(typeof res.json().edited, "string");
  assert.ok(res.json().edited.length > 0);
});

test("POST /ai-edit valide l'instruction (400 vide, 413 trop longue)", async () => {
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/ai-edit", payload: { path: "a.ts", content: "x", instruction: "  " } })).statusCode, 400);
  const long = "z".repeat(8001);
  assert.equal((await app.inject({ method: "POST", url: "/api/editor/ai-edit", payload: { path: "a.ts", content: "x", instruction: long } })).statusCode, 413);
});
