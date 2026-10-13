import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import Fastify from "fastify";

const temp = mkdtempSync(join(tmpdir(), "boby-workflow-route-rethrow-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_WORKFLOWS_DIR = join(temp, "workflows");
process.env.BOBY_GATEWAY_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

mkdirSync(join(process.env.BOBY_WORKFLOWS_DIR, "audit.log.jsonl"), { recursive: true });

const { db } = await import("../../src/server/db.ts");
const { registerWorkflowsRoutes } = await import("../../src/server/workflows/routes.ts");
const { listWorkflows } = await import("../../src/server/workflows/store.ts");
const { upsertEntry } = await import("../../src/server/mcp/gateway/tools_registry.ts");

after(() => {
  try {
    db.close();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("POST /api/workflows/plan propage une panne réelle du journal local", async () => {
  upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Envoi Telegram de fixture",
    category: "comms",
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });

  const app = Fastify({ logger: false });
  registerWorkflowsRoutes(app);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/workflows/plan",
      headers: { "x-boby-user": "bibi", "content-type": "application/json" },
      payload: { goal: "envoie un message Telegram disant bonjour", test_mode: true },
    });
    assert.equal(response.statusCode, 500, response.body);
    assert.match(response.json().message, /EISDIR|illegal operation on a directory/i);
    assert.equal(listWorkflows("bibi").length, 0);
  } finally {
    await app.close();
  }
});
