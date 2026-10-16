import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { createConversation, createProject } from "../db.ts";
import { createEngineRun } from "../engine/store.ts";
import { addLiveEmit } from "../live.ts";
import { createRun, updateRun } from "./store.ts";
import { registerAgenticRoutes } from "./routes.ts";
import type { ServerEvent } from "../protocol.ts";

test("Bureau : projet des enfants de mission et fin reçue avant toute relecture", async () => {
  const p = createProject("Bureau", null);
  const c = createConversation("Bureau", "direct", p.id);
  const mission = createEngineRun({ conversation_id: c.id, project_id: p.id, goal: "g", user_id: "bibi" });
  const own = createRun({ user_id: "bibi", conversation_id: c.id, goal: "g", model: "m" });
  const fix = createRun({ user_id: "bibi", conversation_id: `engine:${mission.id}`, goal: "fix", model: "m" });
  const foreign = createRun({ user_id: "other", conversation_id: `engine:${mission.id}`, goal: "g", model: "m" });
  const app = Fastify();
  registerAgenticRoutes(app);
  const events: ServerEvent[] = [];
  const off = addLiveEmit(e => events.push(e));
  try {
    for (const run of [own, fix, foreign]) {
      const response = await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { "x-boby-user": run.user_id } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().run.project_id, run === foreign ? null : p.id);
    }
    updateRun(fix.id, { status: "done" });
    updateRun(own.id, { status: "done" });
    assert.deepEqual(events, [{ type: "agentic.run", runId: fix.id, status: "done", missionId: mission.id }, { type: "agentic.run", runId: own.id, status: "done" }]);
  } finally { off(); await app.close(); }
});
