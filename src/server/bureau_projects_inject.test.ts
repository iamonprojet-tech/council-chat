// Le bureau par projet (décision D4) : les listes lues par le Bureau disent à quel
// projet appartient chaque travail, d'après ce qui est déjà en base (conversation
// du run, liens projet ↔ workflow, conversation de la proposition) ; sinon rien.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-bureau-projets-")), "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession, createConversation, createProject, insertMessage, linkProjectWorkflow } = await import("./db.ts");
const { createRun } = await import("./agentic/store.ts");
const { createWorkflow } = await import("./workflows/store.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;
before(async () => {
  app = (await buildApp({ port: 9973 })).app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});
after(async () => { await app.close(); });

const get = async (url: string): Promise<Record<string, unknown>[]> => {
  const res = await app.inject({ method: "GET", url, headers: { cookie } });
  assert.equal(res.statusCode, 200);
  const body = res.json() as Record<string, Record<string, unknown>[]>;
  return body.runs ?? body.workflows;
};

test("run agentique : projet de sa conversation, null hors projet ou conversation inconnue", async () => {
  const p = createProject("Devis Perrin", null);
  const inP = createRun({ user_id: "bibi", conversation_id: createConversation("c", "direct", p.id).id, goal: "g", model: "m" });
  const free = createRun({ user_id: "bibi", conversation_id: createConversation("c", "direct").id, goal: "g", model: "m" });
  const ghost = createRun({ user_id: "bibi", conversation_id: "agentic:absente", goal: "g", model: "m" });
  const runs = await get("/api/agentic/runs?status=running&limit=500");
  const of = (id: string) => runs.find((r) => r.id === id)?.project_id;
  assert.equal(of(inP.id), p.id);
  assert.equal(of(free.id), null);
  assert.equal(of(ghost.id), null);
});

test("workflow : projets liés et projet de la conversation de sa proposition, sans doublon", async () => {
  const a = createProject("Chantier A", null), b = createProject("Chantier B", null);
  const linked = createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [] });
  linkProjectWorkflow(a.id, linked.id);
  linkProjectWorkflow(b.id, linked.id);
  const msg = insertMessage({ conversation_id: createConversation("c", "direct", a.id).id, role: "assistant", author_id: "gemini", author_name: "Gemini" });
  const proposed = createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [], proposal_message_id: msg.id });
  linkProjectWorkflow(a.id, proposed.id);
  const free = createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [] });
  const wfs = await get("/api/workflows?limit=500");
  const of = (id: string) => (wfs.find((w) => w.id === id)?.project_ids as string[]).slice().sort();
  assert.deepEqual(of(linked.id), [a.id, b.id].sort());
  assert.deepEqual(of(proposed.id), [a.id]);
  assert.deepEqual(of(free.id), []);
});
