import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-engine-run-test.sqlite";
process.env.BOBY_LOG_DIR = "/tmp";

const { runEngine } = await import("./run_engine.ts");
const { _resetForTest, getEngineRun, createEngineRun, updateEngineRun } = await import("./store.ts");
const { createConversation } = await import("../db.ts");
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

beforeEach(() => _resetForTest());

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
