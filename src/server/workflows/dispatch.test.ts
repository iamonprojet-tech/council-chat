// P1 v1 — Tests du dispatcher partagé.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-dispatch-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { LIVE_INTEGRATIONS, isGatewayServer, dispatchToServer, dispatchTool } = await import("./dispatch.ts");
const { getAdapter } = await import("../mcp/gateway/gateway.ts");
const { CONTINUITY_IDENTITY_MISMATCH } = await import("../continuity/policy.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");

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
    assert.match(r.error ?? "", /not in registry/);
    assert.equal(r.terminal, true);
  });

  it("mode OFF: mission_id typé ne change pas le chemin legacy", async () => {
    const previous = process.env.BOBY_CONTINUITY_MODE;
    delete process.env.BOBY_CONTINUITY_MODE;
    try {
      const r = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
        user_id: "bibi",
        conversation_id: "not-engine",
        mission_id: "typed-mission",
      });
      assert.equal(r.ok, false);
      assert.match(r.error ?? "", /not in registry/);
      assert.equal(r.terminal, true);
    } finally {
      if (previous === undefined) delete process.env.BOBY_CONTINUITY_MODE;
      else process.env.BOBY_CONTINUITY_MODE = previous;
    }
  });

  it("identités égales ou une seule: pas de refus d'identité", async () => {
    const typedOnly = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
      user_id: "bibi",
      conversation_id: "not-engine",
      mission_id: "typed-id",
    });
    assert.match(typedOnly.error ?? "", /not in registry/);
    const legacyOnly = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
      user_id: "bibi",
      conversation_id: "engine:legacy-id",
    });
    assert.match(legacyOnly.error ?? "", /not in registry/);
    const equal = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
      user_id: "bibi",
      conversation_id: "engine:same-id",
      mission_id: "same-id",
    });
    assert.match(equal.error ?? "", /not in registry/);
    assert.equal(equal.terminal, true);
  });

  it("identités divergentes: refus fail-closed, aucun appel outil", async () => {
    const adapter = getAdapter("tavily");
    assert.ok(adapter);
    const originalCall = adapter.call;
    let effects = 0;
    adapter.call = async () => {
      effects += 1;
      return { ok: true, data: { effect: effects } };
    };
    try {
      const r = await dispatchToServer("tavily.search", "tavily", { query: "x" }, {
        user_id: "bibi",
        conversation_id: "engine:legacy-id",
        mission_id: "typed-id",
      });
      assert.equal(r.ok, false);
      assert.equal(r.terminal, true);
      assert.equal(r.error, CONTINUITY_IDENTITY_MISMATCH);
      assert.equal(effects, 0, "aucun appel adapter après conflit d'identité");
      const unknown = await dispatchToServer("foo.bar", "unknown_server_xyz", {}, {
        user_id: "bibi",
        conversation_id: "engine:legacy-id",
        mission_id: "typed-id",
      });
      assert.equal(unknown.ok, false);
      assert.equal(unknown.terminal, true);
      assert.equal(unknown.error, CONTINUITY_IDENTITY_MISMATCH);
      const missing = await dispatchTool("ghost.tool", {}, {
        user_id: "bibi",
        conversation_id: "engine:legacy-id",
        mission_id: "typed-id",
      });
      assert.equal(missing.ok, false);
      assert.equal(missing.terminal, true);
      assert.equal(missing.error, CONTINUITY_IDENTITY_MISMATCH);
    } finally {
      adapter.call = originalCall;
    }
  });
});

describe("dispatchTool", () => {
  it("renvoie une erreur si le tool_id n'est pas dans le registry", async () => {
    const r = await dispatchTool("ghost.tool", {}, { user_id: "bibi", conversation_id: "test" });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /not in registry/);
  });

  it("revalide une révocation juste avant dispatch et produit zéro effet", async () => {
    upsertEntry({
      tool_id: "tavily.revoked",
      server_id: "tavily",
      description: "revoked",
      required_scopes: [],
      category: "search",
      capabilities: [],
      tags: [],
      source: "builtin",
      install_status: "disabled",
      risk_level: "low",
      requires_confirm: false,
    });
    const adapter = getAdapter("tavily");
    assert.ok(adapter);
    const originalCall = adapter.call;
    let effects = 0;
    adapter.call = async () => { effects += 1; return { ok: true }; };
    try {
      const r = await dispatchTool("tavily.revoked", {}, {
        user_id: "bibi",
        conversation_id: "revocation-test",
      });
      assert.equal(r.ok, false);
      assert.equal(r.terminal, true);
      assert.match(r.error ?? "", /policy|visible|install_status/);
      assert.equal(effects, 0);
    } finally {
      adapter.call = originalCall;
    }
  });

  it("refuse sans effet une policy passée requires_confirm false→true juste avant dispatch", async () => {
    upsertEntry({
      tool_id: "tavily.confirm-race",
      server_id: "tavily",
      description: "confirm race",
      required_scopes: [],
      category: "search",
      capabilities: [],
      tags: [],
      source: "builtin",
      install_status: "ready",
      risk_level: "low",
      requires_confirm: false,
    });
    upsertEntry({
      tool_id: "tavily.confirm-race",
      server_id: "tavily",
      description: "confirm race",
      required_scopes: [],
      category: "search",
      capabilities: [],
      tags: [],
      source: "builtin",
      install_status: "ready",
      risk_level: "high",
      requires_confirm: true,
    });
    const adapter = getAdapter("tavily");
    assert.ok(adapter);
    const originalCall = adapter.call;
    let effects = 0;
    adapter.call = async () => { effects += 1; return { ok: true }; };
    try {
      const r = await dispatchTool("tavily.confirm-race", { query: "x" }, {
        user_id: "bibi",
        conversation_id: "confirm-race",
      });
      assert.equal(r.ok, false);
      assert.equal(r.terminal, true);
      assert.match(r.error ?? "", /confirmation humaine/);
      assert.equal(effects, 0);
    } finally {
      adapter.call = originalCall;
    }
  });

  it("external_write exige le juge même si requires_confirm du catalogue vaut false", async () => {
    upsertEntry({
      tool_id: "tavily.external-write",
      server_id: "tavily",
      description: "write",
      required_scopes: [],
      category: "comms",
      capabilities: ["external_write"],
      tags: [],
      source: "builtin",
      install_status: "ready",
      risk_level: "low",
      requires_confirm: false,
    });
    const adapter = getAdapter("tavily");
    assert.ok(adapter);
    const originalCall = adapter.call;
    let effects = 0;
    adapter.call = async () => { effects += 1; return { ok: true }; };
    try {
      const r = await dispatchTool("tavily.external-write", {}, {
        user_id: "bibi",
        conversation_id: "write-gate",
      });
      assert.equal(r.ok, false);
      assert.match(r.error ?? "", /confirmation humaine/);
      assert.equal(effects, 0);
    } finally {
      adapter.call = originalCall;
    }
  });
});
