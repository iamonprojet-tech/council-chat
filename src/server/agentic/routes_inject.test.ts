// P1 v1 — Tests inject de la route /api/agentic/run (gating + validation).
// Network-free : flag OFF → 403, goal manquant → 400, pas de clé → 503.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-route-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
// B2 — le driver défaut est désormais le CLI/Max (jamais null). Pour tester
// déterministe la branche "driver indisponible → 503" SANS spawn le vrai CLI,
// on force le mode openrouter ET on retire la clé → resolveDriver() renvoie null.
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { setSetting, createAuthSession } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9971 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  cookie = `${SESSION_COOKIE}=${s.id}`;
});

after(async () => {
  await app.close();
});

function post(payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/api/agentic/run",
    headers: { cookie, "content-type": "application/json" },
    payload,
  });
}

describe("POST /api/agentic/run", () => {
  it("400 si goal manquant", async () => {
    const res = await post({});
    assert.equal(res.statusCode, 400);
  });

  it("403 si la boucle est désactivée (flag OFF, pas de test_mode)", async () => {
    setSetting("agentic.loop.enabled", "false");
    const res = await post({ goal: "fais un truc" });
    assert.equal(res.statusCode, 403);
    assert.match(res.json().error, /désactivée|test_mode/);
  });

  it("simulation locale sans clé OpenRouter", async () => {
    const res = await post({ goal: "fais un truc", test_mode: true });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().simulation, true);
    assert.equal(res.json().model, "simulation:local");
  });
});


it("503 sans moteur disponible lorsque la boucle est activée", async () => {
  setSetting("agentic.loop.enabled", "true");
  try { const res = await post({ goal: "doit refuser avant exécution" }); assert.equal(res.statusCode, 503); }
  finally { setSetting("agentic.loop.enabled", "false"); }
});

it("409 sur identité absente ou incohérente sans consommer la pause", async () => {
  const { createRun, updateRun, getRun, listEvents } = await import("./store.ts");
  for (const identity of [undefined, { version: 1, provider: "simulation", model: "simulation:local" }] as const) {
    const run = createRun({ user_id: "bibi", conversation_id: "fixture-legacy", goal: "reprendre", model: "legacy-model", driver_identity: identity, test_mode: true });
    updateRun(run.id, { status: "needs_confirm", confirm_id: "unconsumed-fixture", pending_tool_id: "fs.write", pending: { queue: [{ id: "one", name: "write", arguments: "{}" }], iteration: 1, total_tool_calls: 0 } });
    const before = getRun(run.id);
    assert.equal(before?.driver_identity === null, identity === undefined);
    const result = await app.inject({ method: "POST", url: `/api/agentic/runs/${run.id}/approve`, headers: { cookie }, payload: { decision: "approved" } });
    assert.equal(result.statusCode, 409, result.body);
    assert.match(result.json().error, /Identité du moteur/);
    assert.deepEqual(getRun(run.id), before);
    assert.deepEqual(listEvents(run.id), []);
  }
});


it("review26: unapproved resume destinations do not consume the pending confirmation", async () => {
  const { createRun, updateRun, getRun, listEvents } = await import("./store.ts");
  const { createPendingConfirm, getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "fixture-not-sent";
  try {
    const identities = [
      { version: 1, provider: "cli", model: "fixture", executable: "/unapproved/program" },
      { version: 1, provider: "openrouter", model: "fixture", endpoint: "https://unapproved.invalid/api/v1" },
    ] as const;
    for (const identity of identities) {
      const run = createRun({ user_id: "bibi", conversation_id: "fixture-authority", goal: "resume", model: "fixture", driver_identity: identity });
      const confirmation = createPendingConfirm({ user_id: "bibi", tool_id: "fs.write", args: {}, risk_level: "high", reason: "fixture", conversationId: run.conversation_id });
      updateRun(run.id, { status: "needs_confirm", confirm_id: confirmation.id, pending_tool_id: "fs.write", pending: { queue: [{ id: "one", name: "write", arguments: "{}" }], iteration: 1, total_tool_calls: 0 } });
      const before = getRun(run.id);
      const confirmationBefore = getPendingConfirm(confirmation.id);
      assert.equal(confirmationBefore?.status, "pending");
      const result = await app.inject({ method: "POST", url: `/api/agentic/runs/${run.id}/approve`, headers: { cookie }, payload: { decision: "approved" } });
      assert.equal(result.statusCode, 503, result.body);
      assert.deepEqual(getRun(run.id), before);
      assert.deepEqual(getPendingConfirm(confirmation.id), confirmationBefore);
      assert.deepEqual(listEvents(run.id), []);
    }
  } finally { if (previous === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = previous; }
});
