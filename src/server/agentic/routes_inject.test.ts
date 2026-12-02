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

it("429 sans lancer la tâche quand le plafond du jour est déjà atteint", async () => {
  const { setDailyBudgetUsd, recordAgentCall } = await import("../billing/budget.ts");
  setSetting("agentic.loop.enabled", "true");
  setDailyBudgetUsd(0.01);
  recordAgentCall("claude", "chat", 0.02);
  try {
    const res = await post({ goal: "écris bonjour" });
    assert.equal(res.statusCode, 429);
    assert.match(res.json().error, /Budget quotidien/);
  } finally { setSetting("agentic.loop.enabled", "false"); setDailyBudgetUsd(1000); }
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

describe("accord lié à l'action vue (POST /api/agentic/runs/:id/approve)", () => {
  async function paused(args: Record<string, unknown> = { path: "a.txt" }) {
    const { createRun, updateRun } = await import("./store.ts");
    const { createPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const run = createRun({ user_id: "bibi", conversation_id: `fixture-accord-${Math.random()}`, goal: "écrire", model: "simulation:local", driver_identity: { version: 1, provider: "simulation", model: "simulation:local" } });
    const confirmation = createPendingConfirm({ user_id: "bibi", tool_id: "fixture.write", args, risk_level: "high", reason: "fixture", server: "fixture", conversationId: run.conversation_id });
    updateRun(run.id, { status: "needs_confirm", confirm_id: confirmation.id, pending_tool_id: "fixture.write", pending: { queue: [{ id: "one", name: "fixture__write", arguments: JSON.stringify(args) }], iteration: 1, total_tool_calls: 0 } });
    const shown = (await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } })).json().run;
    return { run, confirmation, shown };
  }
  const approve = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/api/agentic/runs/${id}/approve`, headers: { cookie }, payload });
  const attempts = async (id: string) => {
    const { listEvents } = await import("./store.ts");
    return listEvents(id).filter((e) => e.fn_name === "fixture__write").length;
  };

  it("expose la même empreinte dans le run et dans /api/tools/pending", async () => {
    const { confirmation, shown } = await paused();
    assert.match(shown.action_sha256, /^[0-9a-f]{64}$/);
    // L'action liée à l'empreinte est exposée pour être montrée avant l'accord.
    assert.deepEqual(shown.pending_action, { tool_id: "fixture.write", args_json: '{"path":"a.txt"}', server: "fixture" });
    const list = (await app.inject({ method: "GET", url: "/api/tools/pending", headers: { cookie } })).json().pending;
    assert.equal(list.find((p: { id: string }) => p.id === confirmation.id).action_sha256, shown.action_sha256);
    // Expirée entre la sélection et la lecture : listée, mais sans empreinte (rien à décider).
    const { db } = await import("../db.ts");
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", confirmation.id);
    const after = (await app.inject({ method: "GET", url: "/api/tools/pending", headers: { cookie } })).json().pending;
    const row = after.find((p: { id: string }) => p.id === confirmation.id);
    assert.equal(row.status, "expired");
    assert.equal(row.action_sha256, null);
    const expired = (await app.inject({ method: "GET", url: `/api/agentic/runs/${shown.id}`, headers: { cookie } })).json().run;
    assert.equal(expired.action_sha256, null);
    assert.equal(expired.pending_action, null);
  });

  it("refuse (409) une approbation sans la confirmation et l'empreinte affichées, sans rien consommer", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun } = await import("./store.ts");
    const { run, confirmation, shown } = await paused();
    for (const [payload, code] of [
      [{ decision: "approved" }, "CONFIRM_STALE"],
      [{ decision: "approved", confirm_id: "autre", action_sha256: shown.action_sha256 }, "CONFIRM_STALE"],
      [{ decision: "approved", confirm_id: confirmation.id, action_sha256: "0".repeat(64) }, "ACTION_CHANGED"],
      [{ decision: "denied", confirm_id: confirmation.id, action_sha256: "0".repeat(64) }, "ACTION_CHANGED"],
    ] as const) {
      const res = await approve(run.id, payload);
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().code, code);
    }
    assert.equal(getPendingConfirm(confirmation.id)?.status, "pending");
    assert.equal(getRun(run.id)?.status, "needs_confirm");
    assert.equal(await attempts(run.id), 0);
  });

  it("refuse (409) une confirmation expirée, avec un message clair", async () => {
    const { db } = await import("../db.ts");
    const { run, confirmation, shown } = await paused();
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", confirmation.id);
    const res = await approve(run.id, { decision: "approved", confirm_id: confirmation.id, action_sha256: shown.action_sha256 });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_CLOSED");
    assert.match(res.json().error, /expired/);
    assert.equal(await attempts(run.id), 0);
  });

  it("deux accords simultanés : un seul reprend le run et tente l'outil", async () => {
    const { run, confirmation, shown } = await paused();
    const body = { decision: "approved", confirm_id: confirmation.id, action_sha256: shown.action_sha256 };
    const [a, b] = await Promise.all([approve(run.id, body), approve(run.id, body)]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 400], `${a.body} ${b.body}`);
    assert.equal((a.statusCode === 400 ? a : b).json().code, "RUN_NOT_PAUSED");
    assert.equal(await attempts(run.id), 1);
    const again = await approve(run.id, body);
    assert.notEqual(again.statusCode, 200);
    assert.equal(await attempts(run.id), 1);
  });

  it("un refus sans liaison sur une confirmation expirée : 409, rien de repris", async () => {
    const { db } = await import("../db.ts");
    const { getRun } = await import("./store.ts");
    const { run, confirmation } = await paused();
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", confirmation.id);
    const res = await approve(run.id, { decision: "denied" });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_CLOSED");
    assert.equal(getRun(run.id)?.status, "needs_confirm");
  });

  it("la reprise ne se prend qu'une fois, et seulement pour la confirmation attendue", async () => {
    const { claimPausedRun, getRun } = await import("./store.ts");
    const { run, confirmation } = await paused();
    assert.equal(claimPausedRun(run.id, "autre"), false);
    assert.equal(claimPausedRun(run.id, confirmation.id), true);
    assert.equal(claimPausedRun(run.id, confirmation.id), false);
    assert.equal(getRun(run.id)?.status, "running");
  });

  it("un refus sans liaison reste accepté (anciens clients) et reprend le run", async () => {
    const { run } = await paused();
    const res = await approve(run.id, { decision: "denied" });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().decision, "denied");
    assert.equal(await attempts(run.id), 1);
  });

  // S.2 — refus lié (nouveaux écrans) : `strict: true` exige la confirmation et l'empreinte vues.
  it("refus strict depuis un vieil onglet : A vue, remplacée par B, refus portant A → 409, B intacte", async () => {
    const { createPendingConfirm, getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun, updateRun } = await import("./store.ts");
    const { run, confirmation: a, shown } = await paused();
    const b = createPendingConfirm({ user_id: "bibi", tool_id: "fixture.write", args: { path: "b.txt" }, risk_level: "high", reason: "fixture", server: "fixture", conversationId: run.conversation_id });
    updateRun(run.id, { confirm_id: b.id });
    const res = await approve(run.id, { decision: "denied", strict: true, confirm_id: a.id, action_sha256: shown.action_sha256 });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_STALE");
    assert.equal(getPendingConfirm(b.id)?.status, "pending");
    assert.equal(getRun(run.id)?.confirm_id, b.id);
    assert.equal(getRun(run.id)?.status, "needs_confirm");
    assert.equal(await attempts(run.id), 0);
  });

  it("refus strict sans la confirmation ou sans l'empreinte → 409, rien consommé", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun } = await import("./store.ts");
    const { run, confirmation, shown } = await paused();
    for (const [payload, code] of [
      [{ decision: "denied", strict: true }, "CONFIRM_STALE"],
      [{ decision: "denied", strict: true, action_sha256: shown.action_sha256 }, "CONFIRM_STALE"],
      [{ decision: "denied", strict: true, confirm_id: confirmation.id }, "ACTION_CHANGED"],
      [{ decision: "denied", strict: "true" }, "INVALID_STRICT"],
    ] as const) {
      const res = await approve(run.id, payload);
      assert.equal(res.statusCode, code === "INVALID_STRICT" ? 400 : 409, res.body);
      assert.equal(res.json().code, code);
    }
    assert.equal(getPendingConfirm(confirmation.id)?.status, "pending");
    assert.equal(getRun(run.id)?.status, "needs_confirm");
  });

  it("refus strict d'un autre utilisateur → 403, rien consommé", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { run, confirmation, shown } = await paused();
    const res = await app.inject({ method: "POST", url: `/api/agentic/runs/${run.id}/approve`, headers: { cookie, "x-boby-user": "intrus" }, payload: { decision: "denied", strict: true, confirm_id: confirmation.id, action_sha256: shown.action_sha256 } });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(getPendingConfirm(confirmation.id)?.status, "pending");
  });

  it("dossier historique incomplet : détail indisponible, refus du run lié à son identifiant", async () => {
    const { db } = await import("../db.ts");
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { run, confirmation } = await paused({ note: "carnet-bleu" });
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run("{}", confirmation.id);
    const detail = await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } });
    assert.equal(detail.json().run.action_sha256, null);
    assert.equal(detail.json().run.pending_action, null);
    const refusal = await approve(run.id, { decision: "denied", confirm_id: confirmation.id });
    assert.equal(refusal.statusCode, 200, refusal.body);
    assert.equal(getPendingConfirm(confirmation.id)?.status, "denied");
  });

  it("refus strict correct → appliqué", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { run, confirmation, shown } = await paused();
    const res = await approve(run.id, { decision: "denied", strict: true, confirm_id: confirmation.id, action_sha256: shown.action_sha256 });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().decision, "denied");
    assert.equal(getPendingConfirm(confirmation.id)?.status, "denied");
  });

  it("plan v3 : l'effet approuvé est parti → réponse sans « Annuler », avec son heure", async () => {
    const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
    const { getAdapter, setServerStateForConv } = await import("../mcp/gateway/gateway.ts");
    const { createRun, updateRun } = await import("./store.ts");
    const { createPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    upsertEntry({ tool_id: "tavily.search", server_id: "tavily", description: "recherche", capabilities: ["external_read"], install_status: "ready" });
    const args = { query: "météo" };
    const run = createRun({ user_id: "bibi", conversation_id: `fixture-effet-${Math.random()}`, goal: "chercher", model: "simulation:local", driver_identity: { version: 1, provider: "simulation", model: "simulation:local" } });
    setServerStateForConv(run.conversation_id, "tavily", { enabled: true, grantedScopes: ["web:read"] });
    const confirmation = createPendingConfirm({ user_id: "bibi", tool_id: "tavily.search", args, risk_level: "high", reason: "fixture", server: "tavily", conversationId: run.conversation_id });
    updateRun(run.id, { status: "needs_confirm", confirm_id: confirmation.id, pending_tool_id: "tavily.search", pending: { queue: [{ id: "one", name: "tavily__search", arguments: JSON.stringify(args) }], iteration: 1, total_tool_calls: 0 } });
    const shown = (await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } })).json().run;
    const adapter = getAdapter("tavily")!;
    const { call, isConnected } = adapter;
    let calls = 0;
    adapter.isConnected = () => true;
    adapter.call = async () => { calls += 1; return { ok: true, data: { results: [] } }; };
    try {
      const res = await approve(run.id, { decision: "approved", confirm_id: confirmation.id, action_sha256: shown.action_sha256 });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(calls, 1);
      assert.equal(res.json().cancellable, false);
      assert.match(res.json().effect_started_at, /^\d{4}-\d{2}-\d{2}T/);
    } finally {
      adapter.call = call;
      adapter.isConnected = isConnected;
    }
  });

  it("plan v3 : accord sans effet parti et run de nouveau en pause → « Annuler » possible", async () => {
    const { run, confirmation, shown } = await paused();
    const { getRun } = await import("./store.ts");
    const res = await approve(run.id, { decision: "approved", confirm_id: confirmation.id, action_sha256: shown.action_sha256 });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().effect_started_at, null, "outil hors registre : rien n'est parti");
    assert.equal(res.json().cancellable, getRun(run.id)?.status === "needs_confirm");
  });

  it("POST /api/tools/confirm ne décide pas la confirmation d'un run agentique", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { run, confirmation } = await paused();
    const res = await app.inject({ method: "POST", url: "/api/tools/confirm", headers: { cookie }, payload: { confirm_id: confirmation.id, decision: "approved" } });
    assert.equal(res.statusCode, 409, res.body);
    assert.match(res.json().error, new RegExp(`/api/agentic/runs/${run.id}/approve`));
    assert.equal(getPendingConfirm(confirmation.id)?.status, "pending");
  });

  // S.1 — une confirmation expirée se réémet à l'identique, sans jamais reprendre seule.
  const reissue = (id: string, payload: Record<string, unknown>, user = "bibi") =>
    app.inject({ method: "POST", url: `/api/agentic/runs/${id}/reissue-confirm`, headers: { cookie, "x-boby-user": user }, payload });
  const expire = async (confirmId: string) => {
    const { db } = await import("../db.ts");
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", confirmId);
  };

  it("S.1 : expirée → réémise sous un nouvel identifiant ; l'ancienne reste refusée ; rien ne part avant l'accord", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun } = await import("./store.ts");
    const { run, confirmation, shown } = await paused();
    assert.equal(shown.confirm_reissue_available, false);
    await expire(confirmation.id);
    const expired = (await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } })).json().run;
    assert.equal(expired.confirm_reissue_available, true);

    const { addLiveEmit } = await import("../live.ts");
    const events: unknown[] = [];
    const unplug = addLiveEmit((e) => { events.push(e); });
    const res = await reissue(run.id, { confirm_id: confirmation.id });
    unplug();
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(events, [{ type: "agentic.run", runId: run.id, status: "needs_confirm" }, { type: "to_validate.changed" }]);
    const body = res.json();
    assert.equal(body.previous_confirm_id, confirmation.id);
    assert.notEqual(body.run.confirm_id, confirmation.id);
    // Même action, même empreinte : seule la question est reposée.
    assert.equal(body.run.action_sha256, shown.action_sha256);
    assert.deepEqual(body.run.pending_action, shown.pending_action);
    assert.equal(body.run.confirm_reissue_available, false);
    assert.equal(body.run.status, "needs_confirm");
    assert.equal(getPendingConfirm(confirmation.id)?.status, "expired");
    assert.equal(getPendingConfirm(body.run.confirm_id)?.status, "pending");
    assert.equal(getRun(run.id)?.status, "needs_confirm");
    assert.equal(await attempts(run.id), 0);

    // L'ancien identifiant ne décide plus rien, ni ne se réémet une seconde fois.
    const old = await approve(run.id, { decision: "approved", confirm_id: confirmation.id, action_sha256: shown.action_sha256 });
    assert.equal(old.statusCode, 409, old.body);
    assert.equal(old.json().code, "CONFIRM_STALE");
    const twice = await reissue(run.id, { confirm_id: confirmation.id });
    assert.equal(twice.statusCode, 409, twice.body);
    assert.equal(twice.json().code, "CONFIRM_STALE");
    assert.equal(getPendingConfirm(body.run.confirm_id)?.status, "pending");
    assert.equal(await attempts(run.id), 0);

    // Seul l'accord explicite sur la nouvelle confirmation reprend le run.
    const ok = await approve(run.id, { decision: "approved", confirm_id: body.run.confirm_id, action_sha256: body.run.action_sha256 });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(await attempts(run.id), 1);
  });

  it("S.1 : réémettre une confirmation encore valable est refusé (409), sans effet", async () => {
    const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun } = await import("./store.ts");
    const { run, confirmation } = await paused();
    const before = getRun(run.id);
    const res = await reissue(run.id, { confirm_id: confirmation.id });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_NOT_EXPIRED");
    assert.equal(getPendingConfirm(confirmation.id)?.status, "pending");
    assert.deepEqual(getRun(run.id), before);
  });

  it("S.1 : propriétaire, état et décision déjà prise, comme les routes existantes", async () => {
    const { decideConfirm } = await import("../mcp/gateway/human_confirm.ts");
    const { getRun, updateRun } = await import("./store.ts");
    assert.equal((await reissue("inconnu", { confirm_id: "x" })).statusCode, 404);
    const { run, confirmation } = await paused();
    await expire(confirmation.id);
    const other = await reissue(run.id, { confirm_id: confirmation.id }, "autre");
    assert.equal(other.statusCode, 403, other.body);
    const stale = await reissue(run.id, {});
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "CONFIRM_STALE");
    assert.equal(getRun(run.id)?.confirm_id, confirmation.id);

    const closed = await paused();
    assert.equal(decideConfirm(closed.confirmation.id, "bibi", "denied").ok, true);
    const res = await reissue(closed.run.id, { confirm_id: closed.confirmation.id });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_CLOSED");

    const done = await paused();
    updateRun(done.run.id, { status: "done", confirm_id: null, pending: null, pending_tool_id: null });
    const notPaused = await reissue(done.run.id, { confirm_id: done.confirmation.id });
    assert.equal(notPaused.statusCode, 400);
    assert.equal(notPaused.json().code, "RUN_NOT_PAUSED");
  });

  it("S.1 : une confirmation altérée en base n'est pas réémise", async () => {
    const { db } = await import("../db.ts");
    const { run, confirmation } = await paused();
    await expire(confirmation.id);
    const row = db.prepare("SELECT args_json FROM tools_pending_confirm WHERE id=?").get(confirmation.id) as { args_json: string };
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run(row.args_json.replace("a.txt", "b.txt"), confirmation.id);
    // Vouée à l'échec : pas annoncée à renouveler.
    const shownAltered = (await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } })).json().run;
    assert.equal(shownAltered.confirm_reissue_available, false);
    const res = await reissue(run.id, { confirm_id: confirmation.id });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, "CONFIRM_INVALID");

    // Outil substitué dans la confirmation ET dans le run : l'outil est signé, refusé aussi.
    const { updateRun } = await import("./store.ts");
    const swapped = await paused();
    await expire(swapped.confirmation.id);
    db.prepare("UPDATE tools_pending_confirm SET tool_id=? WHERE id=?").run("fixture.delete", swapped.confirmation.id);
    updateRun(swapped.run.id, { pending_tool_id: "fixture.delete" });
    const sub = await reissue(swapped.run.id, { confirm_id: swapped.confirmation.id });
    assert.equal(sub.statusCode, 409, sub.body);
    assert.equal(sub.json().code, "CONFIRM_INVALID");
  });
});
