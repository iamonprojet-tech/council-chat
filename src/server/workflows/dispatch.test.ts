// P1 v1 — Tests du dispatcher partagé.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-dispatch-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { LIVE_INTEGRATIONS, isGatewayServer, dispatchToServer, dispatchTool } = await import("./dispatch.ts");

describe("LIVE_INTEGRATIONS", () => {
  it("contient slack/telegram/pennylane (source unique)", () => {
    assert.ok(LIVE_INTEGRATIONS.has("slack"));
    assert.ok(LIVE_INTEGRATIONS.has("telegram"));
    assert.ok(LIVE_INTEGRATIONS.has("pennylane"));
  });
});

describe("isGatewayServer", () => {
  it("renvoie false pour un server clairement inconnu", () => {
    assert.equal(isGatewayServer("definitely_not_a_server_xyz"), false);
  });
});

describe("dispatchToServer", () => {
  it("renvoie une erreur explicite pour un server_id non dispatchable", async () => {
    const r = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
      user_id: "bibi",
      conversation_id: "test",
    });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /non dispatchable/);
  });
});

describe("dispatchTool", () => {
  it("renvoie une erreur si le tool_id n'est pas dans le registry", async () => {
    const r = await dispatchTool("ghost.tool", {}, { user_id: "bibi", conversation_id: "test" });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /not in registry/);
  });
});
