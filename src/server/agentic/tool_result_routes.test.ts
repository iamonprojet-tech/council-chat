import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-result-routes-"));
process.env.NODE_ENV = "test";
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_DB_PATH = join(scratch, "db.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(scratch, "keychain.json");
process.env.BOBY_LOG_DIR = join(scratch, "logs");
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");
const { createRun } = await import("./store.ts");
const { bindRunToolResults } = await import("./tool_result_store.ts");
const { app } = await buildApp({ port: 9984, labIsolated: true });
await app.ready();
after(() => app.close());
const session = createAuthSession(SESSION_TTL);
const cookie = `${SESSION_COOKIE}=${session.id}`;
const run = createRun({ user_id: "bibi", conversation_id: "agentic:routes", goal: "g", model: "fixture" });
const foreign = createRun({ user_id: "other", conversation_id: "agentic:other", goal: "g", model: "fixture" });
const access = bindRunToolResults(run.id, run.user_id, run.conversation_id);
const source = "debut " + "x".repeat(12000) + "PREUVE: 42";
const ref = access.save(source, { tool_id: "fixture.read", tool_call_id: "c1", iteration: 1 })!;
const url = `/api/agentic/runs/${run.id}/results`;

test("API réelle : session obligatoire, références puis passage consultables sans cache", async () => {
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 401);
  const list = await app.inject({ method: "GET", url, headers: { cookie } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers["cache-control"], "no-store");
  assert.deepEqual(list.json().results, [ref]);
  const response = await app.inject({ method: "GET", url: `${url}/${ref.result_id}?query=PREUVE&length=20`, headers: { cookie } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  const passage = response.json().data;
  assert.equal(passage.text, "xxxxPREUVE: 42");
  assert.equal(passage.text, source.slice(passage.start, passage.end));
  assert.equal(passage.start, 12002);
  assert.equal(passage.end, source.length);
  assert.equal(passage.next_offset, null);
  assert.equal(passage.found, true);
  assert.equal(passage.result_id, ref.result_id);
  assert.equal(passage.sha256, ref.sha256);
  const first = await app.inject({ method: "GET", url: `${url}/${ref.result_id}?offset=0`, headers: { cookie } });
  assert.equal(first.json().data.text.length, 1000);
  const defaults = await app.inject({ method: "GET", url: `${url}/${ref.result_id}`, headers: { cookie } });
  assert.equal(defaults.statusCode, 200);
});

test("API réelle : refus des autres runs, utilisateurs et arguments invalides", async () => {
  for (const suffix of ["", `/${ref.result_id}`]) {
    assert.equal((await app.inject({ method: "GET", url: `/api/agentic/runs/absent/results${suffix}`, headers: { cookie } })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/api/agentic/runs/${foreign.id}/results${suffix}`, headers: { cookie } })).statusCode, 403);
  }
  for (const query of ["offset=-1", "length=1001", "offset=abc", "length=1"]) {
    assert.equal((await app.inject({ method: "GET", url: `${url}/${ref.result_id}?${query}`, headers: { cookie } })).statusCode, 400);
  }
  const other = createRun({ user_id: "bibi", conversation_id: run.conversation_id, goal: "g", model: "fixture" });
  assert.equal((await app.inject({ method: "GET", url: `/api/agentic/runs/${other.id}/results/${ref.result_id}`, headers: { cookie } })).statusCode, 400);
});
