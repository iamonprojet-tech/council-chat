import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-engine-run-test.sqlite";
process.env.BOBY_LOG_DIR = "/tmp";

const { runEngine } = await import("./run_engine.ts");
const { getEngineContinuityMode, resolveEngineContinuityPolicy } = await import("../continuity/policy.ts");
const { _resetForTest, getEngineRun, createEngineRun, updateEngineRun } = await import("./store.ts");
const { createConversation, db, setSetting } = await import("../db.ts");
import type { ServerEvent } from "../protocol.ts";
import type { EngineWorkspace } from "./workspace_context.ts";

const mockDriver = {
  model: "mock-opus",
  complete: async () => ({ content: "travail terminé.", thinking: "", tool_calls: [], finish_reason: "stop" }),
};
const ws: EngineWorkspace = {
  projectId: "proj-x",
  slug: "proj-x",
  repoPath: "/tmp/none-engine",
  targetRepoPath: "/tmp/none-engine-target",
  baseRef: "0000000000000000000000000000000000000000",
  created: true,
};

beforeEach(() => {
  _resetForTest();
  delete process.env.BOBY_CONTINUITY_MODE;
  delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
  delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
  db.prepare("DELETE FROM settings WHERE key=?").run("engine.continuity_guard.enabled");
});

test("engine continuity mode est strictement off par défaut ou pour une valeur inconnue", () => {
  setSetting("engine.continuity_guard.enabled", "true");
  assert.equal(getEngineContinuityMode(), "off", "l'ancien toggle DB ne peut plus activer le guard");
  process.env.BOBY_CONTINUITY_MODE = "ENFORCE";
  assert.equal(getEngineContinuityMode(), "off");
  process.env.BOBY_CONTINUITY_MODE = "enforce ";
  assert.equal(getEngineContinuityMode(), "off");
  for (const mode of ["off", "shadow", "enforce", "canary"] as const) {
    process.env.BOBY_CONTINUITY_MODE = mode;
    assert.equal(getEngineContinuityMode(), mode);
  }
});

test("runEngine P1 : exécute la boucle, persiste done + project_id", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "crée un fichier",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => ws,
  });
  assert.equal(run.status, "done");
  assert.equal(run.project_id, "proj-x");
  assert.ok(run.agentic_run_id, "agentic_run_id lié");
  assert.ok(events.some((e) => e.type === "message.created"));
  assert.ok(events.some((e) => e.type === "engine.phase" && e.phase === "execute" && e.status === "started"));
  assert.ok(events.some((e) => e.type === "message.done" && e.status === "done"));
  // Fix review #1/#3 : pas de patch (testMode) → phase 'execute', PAS 'deliver'.
  assert.equal(run.phase, "execute");
  const start = db.prepare(
    `SELECT payload_json FROM audit_events
     WHERE kind='engine.start' AND json_extract(payload_json, '$.run_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(run.id) as { payload_json: string };
  const startPayload = JSON.parse(start.payload_json) as Record<string, unknown>;
  assert.equal("continuity_mode" in startPayload, false);
  assert.equal("continuity_guard" in startPayload, false);
});

test("runEngine testMode SANS workspaceProvider → workspace factice (pas de git réel)", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "crée un truc",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    // PAS de workspaceProvider → doit utiliser le stub testMode (pas ensureEngineWorkspace).
  });
  assert.equal(run.status, "done");
  assert.equal(run.project_id, "test-mode");
});

test("runEngine : driver indisponible → error propre (pas de throw)", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: undefined, // resolveDriver() en test → dépend de l'env ; on force null-ish
    workspaceProvider: async () => ws,
  });
  // Selon l'env (clé OpenRouter présente ou pas), resolveDriver peut renvoyer un
  // driver CLI ; on vérifie juste que le run ne throw pas et termine (done|error).
  assert.ok(["done", "error"].includes(run.status));
  assert.ok(events.some((e) => e.type === "message.done"));
});

test("runEngine : garde anti-conflit sur projet ciblé", async () => {
  const conv = createConversation("t", "projet", null);
  // Un run déjà actif sur le projet P.
  const other = createEngineRun({ conversation_id: "c", goal: "g", project_id: "P" });
  updateEngineRun(other.id, { status: "executing" });
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "P",
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => ws,
  });
  assert.equal(run.status, "aborted");
  assert.match(run.error ?? "", /concurrent/);
});

test("runEngine : workspaceProvider qui throw → error capturé", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      throw new Error("workspace boom");
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /workspace boom/);
});

test("runEngine : enforce ne s'applique pas à une mission sans Contract actif", async () => {
  process.env.BOBY_CONTINUITY_MODE = "enforce";
  const conv = createConversation("t", "projet", null);
  let workspaceCalls = 0;
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "project-preprovisioned",
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      workspaceCalls++;
      return ws;
    },
  });
  assert.equal(resolveEngineContinuityPolicy({ missionId: run.id }).enforce, false);
  assert.equal(run.status, "done");
  assert.equal(workspaceCalls, 1, "le chemin moteur existant reste autoritaire hors mission approuvée");
});

test("runEngine : shadow sans Contract actif reste sur le chemin legacy", async () => {
  process.env.BOBY_CONTINUITY_MODE = "shadow";
  const conv = createConversation("t", "projet", null);
  let workspaceCalls = 0;
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "project-shadow",
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      workspaceCalls++;
      return ws;
    },
  });
  assert.equal(run.status, "done", "la décision simulée ne peut pas interrompre la mission");
  assert.equal(workspaceCalls, 1);
  const shadowEvents = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind LIKE 'continuity.shadow.%'
       AND json_extract(payload_json, '$.mission_id')=?`,
  ).get(run.id) as { n: number };
  assert.equal(shadowEvents.n, 0, "hors Contract actif, le guard simulé est non applicable");
  const continuityRows = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_checkpoints WHERE mission_id=?)
       + (SELECT COUNT(*) FROM continuity_action_receipts WHERE mission_id=?) AS n`,
  ).get(run.id, run.id) as { n: number };
  assert.equal(continuityRows.n, 0, "shadow ne crée ni checkpoint ni autorisation d'écriture");
});
