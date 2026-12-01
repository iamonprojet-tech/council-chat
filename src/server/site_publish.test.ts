import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { createConversation, insertMessage } from "./db.ts";
import { registerConversationFileRoutes } from "./conversation_files.ts";
import { openAtelier } from "./atelier.ts";
import { saveProject } from "./conversation_project.ts";
import { PublishError, publishSite, registerSitePublishRoutes, siteSlug, type Gh } from "./site_publish.ts";

/** Faux `gh` : rien ne part sur Internet. Garde les appels, répond comme GitHub. */
function fakeGh(state: { repo?: boolean; pages?: boolean; files: Map<string, string>; login?: string }) {
  const calls: string[][] = [];
  const gh: Gh = async (args, input) => {
    calls.push(args);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const no = { code: 1, stdout: "", stderr: "HTTP 404" };
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    if (args.join(" ") === "api user -q .login") return state.login === "" ? no : ok(`${state.login ?? "Marie-Test"}\n`);
    if (args[0] === "repo" && args[1] === "create") { state.repo = true; return ok(); }
    if (path.endsWith("/pages")) { if (args.includes("POST")) { state.pages = true; return ok(); } return state.pages ? ok("https://x\n") : no; }
    if (path.includes("/contents/")) {
      if (args.includes("PUT")) { state.files.set(path, Buffer.from(JSON.parse(input ?? "{}").content, "base64").toString("utf8")); return ok(); }
      return state.files.has(path) ? ok("abc123\n") : no;
    }
    if (path) return state.repo ? ok(args.includes(".default_branch") ? "main\n" : "mes-sites-boby\n") : no;
    return no;
  };
  return { gh, calls };
}

test("nom d'adresse tiré du titre de la page", () => {
  assert.equal(siteSlug("<title>Pressing du Canal — Toulouse</title>"), "pressing-du-canal-toulou");
  assert.equal(siteSlug("<title>Kiné Rivière, cabinet de kinésithérapie à Nantes</title>"), "kine-riviere-cabinet-de");
  assert.equal(siteSlug("<title>Été à l'Île</title>"), "ete-a-l-ile");
  assert.equal(siteSlug("<h1>sans titre</h1>"), "site");
});

test("première mise en ligne : dépôt créé, fichier envoyé, adresse publique activée ; ensuite simple mise à jour", async () => {
  const state: { files: Map<string, string>; pages?: boolean } = { files: new Map<string, string>() };
  const { gh, calls } = fakeGh(state);
  const first = await publishSite("<h1>v1</h1>", "pressing-du-canal", gh);
  assert.deepEqual(first, { url: "https://marie-test.github.io/mes-sites-boby/pressing-du-canal/", created: true });
  assert.equal(state.files.get("repos/Marie-Test/mes-sites-boby/contents/pressing-du-canal/index.html"), "<h1>v1</h1>");
  assert.ok(calls.some((c) => c[0] === "repo" && c[1] === "create" && c.includes("--public")));
  assert.equal(state.pages, true);
  const n = calls.length;
  const second = await publishSite("<h1>v2</h1>", "pressing-du-canal", gh);
  assert.equal(second.created, false);
  assert.equal([...state.files.values()][0], "<h1>v2</h1>");
  assert.ok(!calls.slice(n).some((c) => c[1] === "create" || c.includes("POST")), "ni dépôt ni adresse recréés");
  await assert.rejects(publishSite("x", "../ailleurs", gh), PublishError);
  await assert.rejects(publishSite("x", "site", fakeGh({ files: new Map(), login: "" }).gh), /GitHub n'est pas connecté/);
});

test("route : confirmation exigée, page livrée seulement, secret refusé, même adresse à la mise à jour", async () => {
  const state = { files: new Map<string, string>() };
  const { gh } = fakeGh(state);
  const app = Fastify();
  registerConversationFileRoutes(app);
  registerSitePublishRoutes(app, { gh });
  await app.ready();
  const conv = createConversation("site", "direct");
  const reply = () => insertMessage({ conversation_id: conv.id, role: "assistant", author_id: "claude", author_name: "Claude", tier: 1, round: 0, content: "livré", status: "streaming" });
  const deliver = async (html: string) => { const a = await openAtelier(conv.id); try { writeFileSync(join(a.path, "index.html"), html); return (await a.collect(reply().id)).find((f) => f.name === "index.html")!; } finally { a.release(); } };
  const page = await deliver("<!doctype html><title>Au Bon Pain</title><h1>Bonjour</h1>");
  const url = `/api/conversations/${conv.id}/files/${page.id}`;
  assert.equal((await app.inject({ method: "POST", url: `${url}/publish`, payload: {} })).statusCode, 400, "sans confirmation : rien");
  assert.equal(state.files.size, 0);
  assert.equal((await app.inject(`${url}/publication`)).json().url, null);
  const done = (await app.inject({ method: "POST", url: `${url}/publish`, payload: { confirm: true } })).json();
  assert.match(done.url, /^https:\/\/marie-test\.github\.io\/mes-sites-boby\/au-bon-pain-[a-z0-9]{1,4}\/$/);
  assert.equal((await app.inject(`${url}/publication`)).json().url, done.url);
  const v2 = await deliver("<!doctype html><title>Autre titre</title><h1>v2</h1>");
  const again = (await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files/${v2.id}/publish`, payload: { confirm: true } })).json();
  assert.equal(again.url, done.url, "la version suivante garde son adresse");
  assert.equal(again.created, false);
  const fakeKey = `sk-ant-api03-${"A".repeat(40)}`; // construit à l'exécution : rien de réel
  const leak = await deliver(`<!doctype html><title>Fuite</title><p>${fakeKey}</p>`);
  const refused = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files/${leak.id}/publish`, payload: { confirm: true } });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /mot de passe ou à une clé/);
  assert.equal((await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files/inconnu/publish`, payload: { confirm: true } })).statusCode, 404);
  // Projet de plusieurs fichiers : mis en ligne assemblé en une page, avec sa propre adresse, gardée ensuite.
  const base = `/api/conversations/${conv.id}/project`;
  assert.equal((await app.inject({ method: "POST", url: `${base}/publish`, payload: { confirm: true } })).statusCode, 404, "pas de projet : rien");
  const a = await openAtelier(conv.id);
  try {
    mkdirSync(join(a.path, "projet", "css"), { recursive: true });
    writeFileSync(join(a.path, "projet", "index.html"), '<!doctype html><title>Les Trois Notes</title><link rel="stylesheet" href="css/s.css"><h1>Musique</h1>');
    writeFileSync(join(a.path, "projet", "css", "s.css"), "h1{color:navy}");
    saveProject(conv.id, a.path);
  } finally { a.release(); }
  const info = (await app.inject(base)).json();
  assert.deepEqual(info.files.map((x: { path: string }) => x.path), ["css/s.css", "index.html"]);
  const shown = await app.inject(`${base}/preview`);
  assert.match(shown.body, /<style>h1\{color:navy\}<\/style>/);
  assert.match(String(shown.headers["content-security-policy"]), /^sandbox allow-scripts/);
  assert.equal((await app.inject(`${base}/download`)).rawPayload.subarray(0, 2).toString(), "PK");
  const online = (await app.inject({ method: "POST", url: `${base}/publish`, payload: { confirm: true } })).json();
  assert.match(online.url, /\/mes-sites-boby\/les-trois-notes-[a-z0-9]{1,4}\/$/);
  assert.ok([...state.files.values()].some((v) => v.includes("h1{color:navy}") && !v.includes("bobyPreview")), "envoyé assemblé, sans le code de l'aperçu");
  assert.equal((await app.inject(`${base}/publication`)).json().url, online.url);
});
