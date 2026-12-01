// Photos et vidéos du fil : faux service fal.ai et faux hébergeur de fichiers, injectés à la place du réseau.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";
import { extractMediaRequest, wantsMedia } from "../answer_deliveries.ts";
import { createConversation, db, insertMessage, listMessages, updateMessage, type Message } from "../db.ts";
import { deleteSecret, getSecret } from "../keychain.ts";
import { _resetForTest as resetBudget, reserveSpend } from "./budget.ts";
import { createMedia, MediaError, mediaAskedSinceLastUser, registerChatMediaRoutes } from "./chat_media.ts";

// La base est partagée avec media.test.ts : ne pas lui laisser de dépense.
after(() => resetBudget());

const KEY = ["fal", "test", "cle", "fabriquee"].join("-") + "-0123456789";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), Buffer.alloc(32)]);
const Q = "https://queue.fal.run/fal-ai/x/requests/r1";
const FILE = "https://93.184.216.34/out"; // adresse publique littérale : pas de DNS

interface Fake { seen: { url: string; auth: string | null }[]; fetchImpl: typeof fetch }
/** Faux service : file d'attente fal puis fichier. `over` change un morceau de la réponse. */
function fake(over: { submit?: Response; file?: Response; result?: unknown; status?: unknown } = {}): Fake {
  const seen: Fake["seen"] = [];
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url === FILE) return over.file ?? new Response(PNG, { headers: { "content-type": "image/png" } });
    if (url.endsWith("/status")) return json(over.status ?? { status: "COMPLETED" });
    if (url === Q) return json(over.result ?? { images: [{ url: FILE }], video: { url: FILE } });
    return over.submit ?? json({ request_id: "r1", status_url: `${Q}/status`, response_url: Q });
  }) as typeof fetch;
  return { seen, fetchImpl };
}
const run = (f: Fake, kind: "image" | "video" = "image") => createMedia(kind, "a red bicycle", KEY, { fetchImpl: f.fetchImpl, sleep: async () => undefined });
const refused = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => e instanceof MediaError && re.test(e.message) && !e.message.includes(KEY));

test("succès image : octets du fichier, clé envoyée seulement à queue.fal.run", async () => {
  const f = fake();
  const r = await run(f);
  assert.equal(r.ext, "png");
  assert.deepEqual(r.bytes, PNG);
  assert.ok(f.seen.filter((s) => s.auth).every((s) => s.url.startsWith("https://queue.fal.run/") && s.auth === `Key ${KEY}`));
  assert.equal(f.seen.find((s) => s.url === FILE)?.auth, null);
});

test("succès vidéo mp4", async () => {
  const f = fake({ file: new Response(MP4, { headers: { "content-type": "video/mp4" } }) });
  assert.equal((await run(f, "video")).ext, "mp4");
});

test("erreurs du service : clé refusée, demande refusée, échec à la création", async () => {
  await refused(run(fake({ submit: new Response("{}", { status: 401 }) })), /refusé votre clé/);
  await refused(run(fake({ submit: new Response("{}", { status: 500 }) })), /refusé la demande/);
  await refused(run(fake({ status: { status: "COMPLETED", error: "boom" } })), /pas réussi/);
  await refused(run(fake({ result: {} })), /rien renvoyé/);
});

test("adresse de suivi détournée : refusée avant tout envoi de la clé", async () => {
  const evil = new Response(JSON.stringify({ request_id: "r", status_url: "https://evil.example/s", response_url: Q }));
  const f = fake({ submit: evil });
  await refused(run(f), /inattendue/);
  assert.ok(!f.seen.some((s) => s.url.includes("evil.example")));
});

test("fichier trop gros, mauvais type, mp4 truqué, adresse privée", async () => {
  await refused(run(fake({ file: new Response(PNG, { headers: { "content-type": "image/png", "content-length": String(30 * 1024 * 1024) } }) })), /trop gros/);
  await refused(run(fake({ file: new Response(Buffer.alloc(21 * 1024 * 1024), { headers: { "content-type": "image/png" } }) })), /trop gros/);
  await refused(run(fake({ file: new Response("<html>", { headers: { "content-type": "text/html" } }) })), /bon type/);
  await refused(run(fake({ file: new Response(PNG, { headers: { "content-type": "video/mp4" } }) }), "video"), /bon type/);
  await refused(run(fake({ file: new Response(PNG, { headers: { "content-type": "image/png" } }) }), "video"), /bon type/);
  await refused(run(fake({ result: { images: [{ url: "https://127.0.0.1/x.png" }] } })), /pas pu être récupéré/);
});

test("bloc boby-media : lu s'il est valide, sinon laissé tel quel", () => {
  const ok = extractMediaRequest('Voici.\n```boby-media\n{"type":"video","prompt":"a cat on a roof"}\n```');
  assert.deepEqual(ok, { kind: "video", prompt: "a cat on a roof", content: "Voici." });
  assert.equal(extractMediaRequest('```boby-media\n{"type":"audio","prompt":"x y z"}\n```'), null);
  assert.equal(extractMediaRequest("```boby-media\npas du json\n```"), null);
  assert.equal(extractMediaRequest("rien"), null);
});

async function setup(deps = {}) {
  const emitted: unknown[] = [];
  const app = Fastify();
  registerChatMediaRoutes(app, (e) => emitted.push(e), deps);
  await app.ready();
  const conv = createConversation("t", "direct");
  const m = insertMessage({ conversation_id: conv.id, role: "assistant", author_id: "claude", author_name: "Claude", meta: { media_request: { kind: "image", prompt: "a red bicycle", state: "ask" } } });
  const approve = (decision = "approved") => app.inject({ method: "POST", url: `/api/conversations/${conv.id}/media/${m.id}/approve`, payload: { decision } });
  const state = async () => (await app.inject({ method: "GET", url: `/api/conversations/${conv.id}/media/${m.id}` })).json() as { state: string; error: string | null };
  return { app, conv, m, approve, state, emitted };
}
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await f()); i++) await new Promise((r) => setTimeout(r, 20)); };

test("sans clé : refus clair, rien n'est dépensé", async () => {
  deleteSecret("fal-api-key");
  const s = await setup();
  const r = await s.approve();
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().code, "no_key");
  assert.equal((await s.state()).state, "ask");
  assert.equal((await s.app.inject({ method: "GET", url: "/api/media-key" })).json().configured, false);
});

test("clé : refus d'une clé invalide, rangée dans le coffre et jamais en base", async () => {
  const s = await setup();
  assert.equal((await s.app.inject({ method: "PUT", url: "/api/media-key", payload: { key: "court" } })).statusCode, 400);
  assert.equal((await s.app.inject({ method: "PUT", url: "/api/media-key", payload: { key: KEY } })).statusCode, 200);
  assert.equal(getSecret("fal-api-key"), KEY);
  for (const t of ["settings", "audit_events", "tools_credentials"]) {
    try { assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()).includes(KEY), t); } catch (e) { if ((e as Error).name === "AssertionError") throw e; }
  }
});

test("accord : la photo arrive dans le fil, une seule fois ; refus par défaut sans « approved »", async () => {
  const f = fake();
  const s = await setup({ fetchImpl: f.fetchImpl, sleep: async () => undefined });
  assert.equal((await s.app.inject({ method: "PUT", url: "/api/media-key", payload: { key: KEY } })).statusCode, 200);
  const r = await s.approve();
  assert.equal(r.statusCode, 202);
  assert.equal((await s.approve()).statusCode, 409);
  await until(async () => (await s.state()).state === "done");
  assert.equal((await s.state()).state, "done");
  const reply = listMessages(s.conv.id).find((m: Message) => m.author_id === "boby")!;
  assert.deepEqual((reply.meta as { atelier_delivery: unknown }).atelier_delivery, { agent: "boby", files: 1 });
  const rows = db.prepare("SELECT mime, message_id FROM conversation_files WHERE conversation_id = ?").all(s.conv.id).map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ mime: "image/png", message_id: reply.id }]);
  assert.equal(s.emitted.length, 1);

  const other = await setup({ fetchImpl: f.fetchImpl });
  assert.equal((await other.approve("n'importe quoi")).json().state, "declined");
});

test("échec du service : la demande revient avec un message simple, on peut réessayer", async () => {
  const s = await setup({ fetchImpl: fake({ submit: new Response("{}", { status: 500 }) }).fetchImpl, sleep: async () => undefined });
  await s.app.inject({ method: "PUT", url: "/api/media-key", payload: { key: KEY } });
  assert.equal((await s.approve()).statusCode, 202);
  await until(async () => (await s.state()).error !== null);
  const st = await s.state();
  assert.equal(st.state, "ask");
  assert.match(st.error ?? "", /refusé la demande/);
  assert.equal(listMessages(s.conv.id).filter((m) => m.author_id === "boby").length, 0);
});

test("une seule carte par demande : la première réponse l'emporte, une nouvelle question rouvre la possibilité", async () => {
  const s = await setup(); // setup pose déjà une carte, sans message de l'utilisateur avant
  assert.equal(mediaAskedSinceLastUser(s.conv.id), true);
  insertMessage({ conversation_id: s.conv.id, role: "user", author_id: "user", author_name: "Moi", content: "une autre photo" });
  assert.equal(mediaAskedSinceLastUser(s.conv.id), false);
  insertMessage({ conversation_id: s.conv.id, role: "assistant", author_id: "codex", author_name: "Codex", meta: { media_request: { kind: "image", prompt: "x y z", state: "ask" } } });
  assert.equal(mediaAskedSinceLastUser(s.conv.id), true);
});

test("la consigne photo n'est donnée que si la demande parle de photo, d'image ou de vidéo", () => {
  assert.equal(wantsMedia("Fais-moi une vraie photo réaliste d'un chat"), true);
  assert.equal(wantsMedia("Une VIDÉO de la mer"), true);
  assert.equal(wantsMedia("Écris un résumé de ce texte"), false);
  assert.equal(wantsMedia(null), false);
});

test("accord : une demande restée « en cours » trop longtemps est rouverte et sa réservation rendue", async () => {
  const f = fake();
  const s = await setup({ fetchImpl: f.fetchImpl, sleep: async () => undefined });
  await s.app.inject({ method: "PUT", url: "/api/media-key", payload: { key: KEY } });
  const old = new Date(Date.now() - 11 * 60_000).toISOString();
  updateMessage(s.m.id, { meta: { media_request: { kind: "image", prompt: "a red bicycle", state: "running", at: old } } });
  const spent = () => (db.prepare("SELECT spent_today_usd AS s FROM media_budget WHERE user_id = 'bibi'").get() as { s: number } | undefined)?.s ?? 0;
  reserveSpend("bibi", 0.01); // la réservation de la création interrompue
  const before = spent();
  assert.equal((await s.approve()).statusCode, 202);
  await until(async () => (await s.state()).state === "done");
  assert.ok(Math.abs(spent() - before) < 1e-9, "rendue puis réservée de nouveau : une seule compte");
});
