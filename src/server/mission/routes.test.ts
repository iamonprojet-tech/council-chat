// Routes « Confier un projet » avec de fausses IA : création, suivi, arrêt réel, réponse, tour occupé.
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { ServerEvent } from "../protocol.ts";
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
