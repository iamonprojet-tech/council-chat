import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import Fastify from "fastify";

const TMP = mkdtempSync(join(tmpdir(), "boby-usage-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const { getSevenDayUsage } = await import("./usage.ts");
const { registerUsageRoutes } = await import("../routes/usage.ts");
const { FALLBACK_RATE } = await import("../../web/lib/pricing.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  db.prepare("DELETE FROM messages").run();
  db.prepare("DELETE FROM conversations").run();
});

function conversation(id: string, archived: boolean): void {
  db.prepare(
    `INSERT INTO conversations
       (id, title, mode, context_path, project_id, created_at, updated_at, archived_at)
     VALUES (?, ?, 'direct', NULL, NULL, ?, ?, ?)`,
  ).run(
    id,
    id,
    "2026-09-01T00:00:00.000Z",
    "2026-09-02T00:00:00.000Z",
    archived ? "2026-09-02T01:00:00.000Z" : null,
  );
}

function message(input: {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  authorId: string;
  content: string;
  createdAt: string;
}): void {
  db.prepare(
    `INSERT INTO messages
       (id, conversation_id, role, author_id, author_name, tier, round,
        content, status, meta, thinking, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 0, ?, 'done', '{}', NULL, ?)`,
  ).run(
    input.id,
    input.conversationId,
    input.role,
    input.authorId,
    input.authorId,
    input.content,
    input.createdAt,
  );
}

test("source persistante : l'usage 7j inclut conversations active et archivée", () => {
  conversation("active", false);
  conversation("archivee", true);
  message({
    id: "active-u",
    conversationId: "active",
    role: "user",
    authorId: "user",
    content: "x".repeat(400),
    createdAt: "2026-09-02T00:00:00.000Z",
  });
  message({
    id: "active-a",
    conversationId: "active",
    role: "assistant",
    authorId: "codex",
    content: "x".repeat(800),
    createdAt: "2026-09-02T00:00:01.000Z",
  });
  message({
    id: "archivee-u",
    conversationId: "archivee",
    role: "user",
    authorId: "user",
    content: "x".repeat(400),
    createdAt: "2026-09-01T23:59:59.000Z",
  });
  message({
    id: "archivee-a",
    conversationId: "archivee",
    role: "assistant",
    authorId: "claude",
    content: "x".repeat(800),
    createdAt: "2026-09-01T23:59:59.500Z",
  });

  const usage = getSevenDayUsage(new Date("2026-09-02T12:00:00.000Z"));

  assert.equal(usage.basis, "persisted_messages_estimate_v1");
  assert.equal(usage.timezone, "UTC");
  assert.equal(usage.days.length, 7);
  assert.ok(usage.days[5]!.estimatedUsd > 0, "conversation archivée comptée");
  assert.ok(usage.days[6]!.estimatedUsd > 0, "conversation active comptée");
  assert.equal(
    usage.totalEstimatedUsd,
    usage.days.reduce((total, day) => total + day.estimatedUsd, 0),
    "aucun arrondi dans le contrat API",
  );
});

test("la fenêtre SQL ne charge pas un répondant ancien pour renchérir le prompt courant", () => {
  conversation("longue", false);
  message({
    id: "reponse-ancienne",
    conversationId: "longue",
    role: "assistant",
    authorId: "claude",
    content: "x".repeat(8_000),
    createdAt: "2026-08-01T00:00:00.000Z",
  });
  message({
    id: "prompt-du-jour",
    conversationId: "longue",
    role: "user",
    authorId: "user",
    content: "x".repeat(400),
    createdAt: "2026-09-02T10:00:00.000Z",
  });

  const usage = getSevenDayUsage(new Date("2026-09-02T12:00:00.000Z"));

  assert.equal(
    usage.days[6]!.estimatedUsd,
    100 * FALLBACK_RATE.input,
    "sans réponse au tour courant, seul le taux de repli est estimé",
  );
  assert.equal(
    usage.totalEstimatedUsd,
    usage.days[6]!.estimatedUsd,
    "la vieille sortie est hors résultat et hors calcul",
  );
});

test("la lecture 7j dispose d'un index temporel", () => {
  const index = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
  ).get("idx_messages_created_at") as { sql: string } | undefined;

  assert.match(index?.sql ?? "", /ON messages\s*\(created_at,\s*conversation_id\)/i);
});

test("la fenêtre par défaut couvre sept jours et reste vide sans message", () => {
  const usage = getSevenDayUsage();
  assert.equal(usage.days.length, 7);
  assert.equal(usage.totalEstimatedUsd, 0);
});

test("route usage : contrat authentifié et refus 401 explicite", async () => {
  const denied = Fastify();
  registerUsageRoutes(denied, { isAuthed: () => false });
  const deniedResponse = await denied.inject({ method: "GET", url: "/api/usage/costs" });
  assert.equal(deniedResponse.statusCode, 401);
  assert.deepEqual(deniedResponse.json(), { error: "unauthorized" });
  await denied.close();

  const allowed = Fastify();
  registerUsageRoutes(allowed, {
    isAuthed: () => true,
    now: () => new Date("2026-09-02T12:00:00.000Z"),
  });
  const response = await allowed.inject({ method: "GET", url: "/api/usage/costs" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().days.length, 7);
  assert.equal(response.json().timezone, "UTC");
  await allowed.close();

  const systemClock = Fastify();
  registerUsageRoutes(systemClock, { isAuthed: () => true });
  const systemClockResponse = await systemClock.inject({ method: "GET", url: "/api/usage/costs" });
  assert.equal(systemClockResponse.statusCode, 200);
  assert.equal(systemClockResponse.json().days.length, 7);
  await systemClock.close();
});

test("route usage : expose le plafond quotidien serveur (getDailyBudgetUsd)", async () => {
  const app = Fastify();
  registerUsageRoutes(app, { isAuthed: () => true });
  const previous = process.env.BOBY_DAILY_BUDGET_USD;
  try {
    process.env.BOBY_DAILY_BUDGET_USD = "12.5";
    const response = await app.inject({ method: "GET", url: "/api/usage/costs" });
    assert.equal(response.json().dailyBudgetUsd, 12.5);
    delete process.env.BOBY_DAILY_BUDGET_USD;
    const fallback = await app.inject({ method: "GET", url: "/api/usage/costs" });
    assert.equal(fallback.json().dailyBudgetUsd, 5);
  } finally {
    if (previous === undefined) delete process.env.BOBY_DAILY_BUDGET_USD;
    else process.env.BOBY_DAILY_BUDGET_USD = previous;
    await app.close();
  }
});

test("route usage : la dépense des agents (périmètre du plafond) est jointe jour par jour", async () => {
  const { recordAgentCall } = await import("./budget.ts");
  db.prepare("DELETE FROM daily_agent_calls").run();
  recordAgentCall("claude", "pipeline", 5);
  const app = Fastify();
  registerUsageRoutes(app, { isAuthed: () => true });
  try {
    const body = (await app.inject({ method: "GET", url: "/api/usage/costs" })).json();
    assert.equal(body.agentCostsUsd.length, 7);
    assert.deepEqual(body.agentCostsUsd, [0, 0, 0, 0, 0, 0, 5]);
    // Les barres (messages de conversation) ne voient pas cet appel de job.
    assert.equal(body.days[6].estimatedUsd, 0);
  } finally {
    db.prepare("DELETE FROM daily_agent_calls").run();
    await app.close();
  }
});

test("route usage : POST /api/usage/budget fixe le plafond relu par GET, refuse le reste", async () => {
  const app = Fastify();
  registerUsageRoutes(app, { isAuthed: () => true });
  try {
    const bad = await app.inject({ method: "POST", url: "/api/usage/budget", payload: { dailyBudgetUsd: -2 } });
    assert.equal(bad.statusCode, 400);
    const ok = await app.inject({ method: "POST", url: "/api/usage/budget", payload: { dailyBudgetUsd: 7.5 } });
    assert.equal(ok.statusCode, 200);
    const read = await app.inject({ method: "GET", url: "/api/usage/costs" });
    assert.equal(read.json().dailyBudgetUsd, 7.5);
  } finally {
    const { db } = await import("../db.ts");
    db.prepare("UPDATE settings SET value = '' WHERE key = 'billing.daily_budget_usd'").run();
    await app.close();
  }
});
