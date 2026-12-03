// Routes « Confier un projet » avec de fausses IA : création, suivi, arrêt réel, réponse, tour occupé.
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { ServerEvent } from "../protocol.ts";
import { clearCooldown, setCooldown } from "../connectors/registry.ts";
import { chosenModel } from "../connectors/turn_models.ts";
import { createConversation, db, insertMessage, listMessages } from "../db.ts";
import { _resetAllForTest, recordFailure } from "../health/circuit_breaker.ts";
import { RUNNING, getMission } from "./store.ts";
import type { MissionDeps } from "./types.ts";

const { registerMissionRoutes } = await import("./routes.ts");

const PAGE = Buffer.from("<!doctype html><html><body><h1>Salon</h1><a href=\"#contact\">Contact</a><section id=\"contact\"><form><button>Envoyer</button></form></section></body></html>");
const PLAN = JSON.stringify({ goal: "Site du salon", title: "Site du salon", choices: ["Style sobre"], criteria: ["La page affiche le nom du salon", "Le menu mène à la section Contact", "Le formulaire a un bouton « Envoyer »", "Les horaires sont affichés"] });

/** Fausses IA : construit une page ; `slow` fait attendre la construction jusqu'au Stop. */
function fakeDeps(opts: { slow?: boolean; atelier?: boolean } = {}): (conversationId: string) => MissionDeps {
  const projects = new Map<string, Map<string, Buffer>>();
  return (conversationId) => ({
    async buildTurn({ signal }) {
      if (opts.slow) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      if (signal.aborted) return { status: "aborted", text: "", projectChanged: false, files: 0, page: false, messageId: "m" };
      projects.set(conversationId, new Map([["index.html", PAGE]]));
      return { status: "done", text: "J'ai créé la page.", projectChanged: true, files: 1, page: true, messageId: "m" };
    },
    async askText({ prompt }) {
      if (/relis|relecture|verdict/i.test(prompt)) return { status: "done", text: JSON.stringify({ criteria: [], problems: [] }) };
      return { status: "done", text: PLAN };
    },
    readProject: (id) => projects.get(id) ?? new Map(),
    writeProject: (id, files) => { projects.set(id, new Map(files)); },
    participants: () => [{ id: "claude", name: "Claude", supportsAtelier: opts.atelier !== false }, { id: "codex", name: "Codex", supportsAtelier: opts.atelier !== false }],
    publish: () => {},
    now: () => new Date(),
  });
}

async function server(deps: (conversationId: string) => MissionDeps) {
  const events: ServerEvent[] = [];
  const controllers = new Map<string, AbortController>();
  const app = Fastify();
  registerMissionRoutes(app, { emit: (e) => events.push(e), controllers, deps });
  await app.ready();
  return { app, events, controllers };
}

const waitFor = async (check: () => Promise<boolean>, ms = 5_000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("délai dépassé");
};

test("une phrase suffit : la mission est créée tout de suite, puis livrée", async () => {
  const { app, controllers } = await server(fakeDeps());
  const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } });
  assert.equal(res.statusCode, 201);
  const { mission } = res.json() as { mission: { id: string; conversationId: string; state: string } };
  assert.ok(controllers.has(mission.conversationId), "le tour de la discussion est tenu");
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  assert.equal(controllers.has(mission.conversationId), false, "le tour est rendu à la fin");
  const list = (await app.inject({ url: "/api/missions" })).json() as { missions: Array<{ id: string }> };
  assert.ok(list.missions.some((m) => m.id === mission.id));
  const ok = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "ok" } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().mission.state, "done");
  await app.close();
});

test("Stop arrête vraiment le travail en moins de 5 s", async () => {
  const { app, controllers } = await server(fakeDeps({ slow: true }));
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } })).json() as { mission: { id: string; conversationId: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "building");
  const t0 = Date.now();
  const res = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/stop` });
  assert.ok(Date.now() - t0 < 5_000);
  assert.equal(res.json().mission.state, "stopped");
  assert.equal(controllers.has(mission.conversationId), false);
  await app.close();
});

test("un tour lâché garde la discussion occupée jusqu'à sa fin : pas de reprise en parallèle", async () => {
  const deps = fakeDeps({ slow: true });
  // La construction ignore Stop et n'a pas fini 2 s plus tard (plafond d'attente) : elle est « lâchée ».
  const lente = (id: string): MissionDeps => ({ ...deps(id), buildTurn: () => new Promise((ok) => setTimeout(() => ok({ status: "done", text: "", projectChanged: true, files: 1, page: true, messageId: "m" }), 3_000)) });
  const { app, controllers } = await server(lente);
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } })).json() as { mission: { id: string; conversationId: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "building");
  const stop = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/stop` });
  assert.equal(stop.json().mission.state, "stopped");
  assert.equal(controllers.has(mission.conversationId), true, "le tour écrit encore : la discussion reste occupée");
  const again = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "change", text: "continue" } });
  assert.equal(again.statusCode, 409);
  await waitFor(async () => !controllers.has(mission.conversationId));
  await app.close();
});

test("refus clairs : demande vide, discussion occupée, aucune IA capable de construire, réponse incomprise", async () => {
  const { app, controllers } = await server(fakeDeps({ slow: true }));
  assert.equal((await app.inject({ method: "POST", url: "/api/missions", payload: { request: " " } })).statusCode, 400);
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Un petit logiciel de suivi de factures" } })).json() as { mission: { id: string; conversationId: string } };
  const busy = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Un autre site", conversationId: mission.conversationId } });
  assert.equal(busy.statusCode, 409);
  assert.match(busy.json().error, /travaille déjà/);
  assert.equal((await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "change", text: "" } })).statusCode, 400);
  controllers.get(mission.conversationId)?.abort();
  await app.close();

  const none = await server(fakeDeps({ atelier: false }));
  const res = await none.app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site" } });
  assert.equal(res.statusCode, 503);
  assert.doesNotMatch(res.json().error, /atelier|sandbox|réglage/i);
  await none.app.close();
});

const fil = (conversationId: string): number => listMessages(conversationId).filter((m) => m.role === "user").length;

test("réponse refusée : aucun message de l'utilisateur n'entre dans le fil", async () => {
  const { app, events } = await server(fakeDeps());
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } })).json() as { mission: { id: string; conversationId: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  assert.equal((await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "ok" } })).statusCode, 200);
  const avant = fil(mission.conversationId); const evAvant = events.filter((e) => e.type === "message.created").length;
  const res = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "change", text: "Change la couleur" } });
  assert.equal(res.statusCode, 409);
  assert.equal(fil(mission.conversationId), avant);
  assert.equal(events.filter((e) => e.type === "message.created").length, evAvant);
  await app.close();
});

test("discussion avec pièce jointe : aucun projet n'y est construit", async () => {
  const { app, controllers } = await server(fakeDeps());
  const conv = createConversation("avec pièce jointe", "boby");
  insertMessage({ conversation_id: conv.id, role: "user", author_id: "user", author_name: "Vous", content: "Lis ceci", status: "done", meta: { from_attachment: true } });
  const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site", conversationId: conv.id } });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /pièce jointe/);
  assert.equal(controllers.has(conv.id), false);
  await app.close();
});

test("les modèles choisis dans l'interface arrivent jusqu'aux appels d'IA", async () => {
  const vus: Array<string | undefined> = [];
  const base = fakeDeps();
  const { app } = await server((id) => ({ ...base(id), async askText(input) { vus.push(chosenModel("claude")); return base(id).askText(input); } }));
  // Un choix périmé (modèle retiré depuis) est ignoré : il ne bloque pas le projet.
  const perime = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site", models: { claude: "n-importe-quoi" } } });
  assert.equal(perime.statusCode, 201);
  await waitFor(async () => (await app.inject({ url: `/api/missions/${perime.json().mission.id}` })).json().mission.state === "ready");
  vus.length = 0;
  const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon", models: { claude: "claude-sonnet-5-5", codex: "modele-retire" } } });
  const { mission } = res.json() as { mission: { id: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  assert.ok(vus.length > 0 && vus.every((m) => m === "claude-sonnet-5-5"), JSON.stringify(vus));
  await app.close();
});

test("écriture finale impossible : la promesse échoue sans rien planter, la mission n'est plus « en cours », Stop répond", async () => {
  let appels = 0;
  const base = fakeDeps({ slow: true });
  // Après le démarrage, l'horloge échoue : l'état final ne peut pas être écrit (comme une base verrouillée).
  const { app, controllers } = await server((id) => ({ ...base(id), now: () => { if (++appels > 1) throw new Error("base verrouillée"); return new Date(); } }));
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon" } })).json() as { mission: { id: string; conversationId: string } };
  const stop = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/stop` });
  assert.equal(stop.statusCode, 200);
  await waitFor(async () => !controllers.has(mission.conversationId));
  assert.equal(["planning", "building", "reviewing", "fixing"].includes(getMission(mission.id)!.state), false);
  await app.close();
});

test("M6 : « C'est bon » reste permis après une pièce jointe, un changement non", async () => {
  const { app } = await server(fakeDeps());
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } })).json() as { mission: { id: string; conversationId: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  insertMessage({ conversation_id: mission.conversationId, role: "user", author_id: "user", author_name: "Vous", content: "Lis ceci", status: "done", meta: { from_attachment: true } });
  const change = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "change", text: "Change la couleur" } });
  assert.equal(change.statusCode, 409);
  const ok = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "ok" } });
  assert.equal(ok.statusCode, 200);
  assert.equal(getMission(mission.id)?.state, "done");
  await app.close();
});

test("M8 : IA seulement en pause : le message dit d'attendre, pas de la connecter", async () => {
  const { app } = await server(() => ({ ...fakeDeps()("x"), participants: () => [] }));
  const payload = { request: "Fais-moi un site" };
  assert.match((await app.inject({ method: "POST", url: "/api/missions", payload })).json().error, /Ouvrez l'un des deux/);
  setCooldown("claude", Date.now() + 60_000);
  try {
    const res = await app.inject({ method: "POST", url: "/api/missions", payload });
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /en pause.*Réessayez/);
    assert.doesNotMatch(res.json().error, /Ouvrez/);
  } finally { clearCooldown("claude"); }
  await app.close();
});

test("F3 : disjoncteur ouvert : le message ne parle pas de limite d'utilisation", async () => {
  const { app } = await server(() => ({ ...fakeDeps()("x"), participants: () => [] }));
  _resetAllForTest();
  for (let i = 0; i < 3; i++) recordFailure("claude", new Error("panne"));
  try {
    const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site" } });
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /indisponible.*Réessayez/);
    assert.doesNotMatch(res.json().error, /limite d'utilisation/);
  } finally { _resetAllForTest(); }
  await app.close();
});

test("F4 : « continue » avec le constructeur en pause est refusé tout de suite, sans rien lancer", async () => {
  let pause = false;
  const { app, controllers } = await server((id) => { const d = fakeDeps()(id); return { ...d, participants: () => (pause ? [] : d.participants()) }; });
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site" } })).json() as { mission: { id: string; conversationId: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  pause = true;
  setCooldown("claude", Date.now() + 60_000);
  let res;
  try { res = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "change", text: "continue" } }); } finally { clearCooldown("claude"); }
  assert.equal(res.statusCode, 503);
  assert.match(res.json().error, /Réessayez/);
  assert.equal(controllers.has(mission.conversationId), false);
  assert.equal(getMission(mission.id)?.state, "ready");
  await app.close();
});

test("G3 : projet déjà validé avec le constructeur en pause : le refus « déjà validé » passe d'abord ; IA déconnectée : on dit de la reconnecter", async () => {
  let pause = false;
  const { app } = await server((id) => { const d = fakeDeps()(id); return { ...d, participants: () => (pause ? [] : d.participants()) }; });
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site" } })).json() as { mission: { id: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  const url = `/api/missions/${mission.id}/answer`;
  pause = true;
  // Déconnectée (ni en pause ni coupée) : il faut la reconnecter, pas attendre.
  const hs = await app.inject({ method: "POST", url, payload: { kind: "change", text: "Mets le titre en rouge" } });
  assert.equal(hs.statusCode, 503);
  assert.match(hs.json().error, /Reconnectez/);
  assert.doesNotMatch(hs.json().error, /Réessayez dans quelques minutes/);
  pause = false;
  assert.equal((await app.inject({ method: "POST", url, payload: { kind: "ok" } })).statusCode, 200);
  pause = true;
  setCooldown("claude", Date.now() + 60_000);
  try {
    const res = await app.inject({ method: "POST", url, payload: { kind: "change", text: "Mets le titre en rouge" } });
    assert.equal(res.statusCode, 409);
    assert.match(res.json().error, /déjà validé/);
  } finally { clearCooldown("claude"); }
  await app.close();
});

test("R25 : refus tardif (la pause tombe entre deux appels) : 503, et aucune discussion vide n'est laissée", async () => {
  const base = fakeDeps();
  let appels = 0;
  const { app, controllers } = await server((id) => ({ ...base(id), participants: () => (appels++ === 0 ? [{ id: "claude", name: "Claude", supportsAtelier: true }] : []) }));
  const compte = (): number => (db.prepare("SELECT COUNT(*) AS n FROM conversations").get() as { n: number }).n;
  const avant = compte();
  const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } });
  assert.equal(res.statusCode, 503);
  assert.equal(compte(), avant);
  assert.equal(controllers.size, 0);
  await app.close();
});

test("message de l'utilisateur impossible à écrire après le démarrage : le travail est arrêté, le tour rendu", async () => {
  // Comme une base verrouillée au mauvais moment : seule l'écriture de ce message échoue.
  db.exec("CREATE TEMP TRIGGER IF NOT EXISTS ecriture_refusee BEFORE INSERT ON messages WHEN NEW.content LIKE '%ÉCRITURE-REFUSÉE%' BEGIN SELECT RAISE(ABORT, 'base verrouillée'); END");
  try {
    const { app, controllers } = await server(fakeDeps({ slow: true }));
    const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Un site ÉCRITURE-REFUSÉE pour mon salon" } });
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(res.json().error, /base|sql|trigger/i);
    await waitFor(async () => controllers.size === 0);
    const [ligne] = db.prepare("SELECT data FROM missions_courtes WHERE json_extract(data, '$.request') LIKE '%ÉCRITURE-REFUSÉE%'").all() as Array<{ data: string }>;
    assert.equal(["planning", "building", "reviewing", "fixing"].includes((JSON.parse(ligne!.data) as { state: string }).state), false, "le travail ne continue pas en silence");
    await app.close();
  } finally { db.exec("DROP TRIGGER IF EXISTS ecriture_refusee"); }
});

test("X5 : une panne interne n'est jamais recopiée au client : 500 et phrase générique, sur les deux routes", async () => {
  const base = fakeDeps();
  const panne = "SQLITE_BUSY: database is locked";
  let casse = false; let fin = false;
  const { app } = await server((id) => ({ ...base(id), now: () => { if (casse || fin) throw new Error(panne); return new Date(); } }));
  casse = true;
  const res = await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon de coiffure" } });
  assert.equal(res.statusCode, 500);
  assert.doesNotMatch(res.body, /SQLITE|locked/i);
  casse = false;
  const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon" } })).json() as { mission: { id: string } };
  await waitFor(async () => (await app.inject({ url: `/api/missions/${mission.id}` })).json().mission.state === "ready");
  fin = true; // « C'est bon » : la base tombe en panne pendant l'écriture
  const rep = await app.inject({ method: "POST", url: `/api/missions/${mission.id}/answer`, payload: { kind: "ok" } });
  assert.equal(rep.statusCode, 500);
  assert.doesNotMatch(rep.body, /SQLITE|locked/i);
  await app.close();
});

test("Z6 : une mission plus ancienne de la discussion sait qu'elle a été remplacée ; la plus récente non", async () => {
  const { app } = await server(fakeDeps());
  const lire = async (id: string) => (await app.inject({ url: `/api/missions/${id}` })).json().mission as { id: string; state: string; conversationId: string; remplaceePar?: string };
  const un = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon" } })).json().mission as { id: string; conversationId: string };
  await waitFor(async () => (await lire(un.id)).state === "ready");
  assert.equal((await lire(un.id)).remplaceePar, undefined, "seule, elle n'est remplacée par rien");
  await app.inject({ method: "POST", url: `/api/missions/${un.id}/answer`, payload: { kind: "ok" } });
  const deux = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un second site", conversationId: un.conversationId } })).json().mission as { id: string };
  assert.equal((await lire(un.id)).remplaceePar, deux.id);
  assert.equal((await lire(deux.id)).remplaceePar, undefined);
  await waitFor(async () => (await lire(deux.id)).state === "ready");
  await app.close();
});

test("AA2 : la base refuse l'état final : la discussion reste tenue et l'écriture est réessayée avant de la libérer", async () => {
  const prepare = db.prepare.bind(db); let panne = true; let refus = 0;
  (db as { prepare: unknown }).prepare = (sql: string) => {
    const st = prepare(sql);
    if (!/^UPDATE missions_courtes/.test(sql)) return st;
    return new Proxy(st, { get: (t, k) => (k === "run" ? (...a: unknown[]) => { if (panne && !RUNNING.includes(a[0] as never)) { refus++; throw new Error("base verrouillée"); } return (t.run as (...x: unknown[]) => unknown)(...a); } : (t as never)[k]) });
  };
  try {
    const { app, controllers } = await server(fakeDeps());
    const { mission } = (await app.inject({ method: "POST", url: "/api/missions", payload: { request: "Fais-moi un site pour mon salon" } })).json() as { mission: { id: string; conversationId: string } };
    await waitFor(async () => refus >= 4); // les quatre essais de l'état final ont été refusés
    assert.equal(controllers.has(mission.conversationId), true, "la discussion n'est pas rendue avec une mission « en cours » en base");
    assert.ok(RUNNING.includes(getMission(mission.id)!.state));
    panne = false;
    await waitFor(async () => !controllers.has(mission.conversationId));
    const fin = getMission(mission.id)!;
    assert.equal(fin.state, "ready", "l'état final réel est écrit dès que la base répond");
    assert.equal(fin.error, null, "l'échec de secours, essayé entre-temps en mémoire, ne reste pas");
    await app.close();
  } finally { (db as { prepare: unknown }).prepare = prepare; }
});
