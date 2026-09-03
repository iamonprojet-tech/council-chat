// PR-OMEGA PR-3 — tests catalog + service (creds + status, sans HTTP réel).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-integ-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const cat = await import("./catalog.ts");
const svc = await import("./service.ts");
const { registerIntegrationsRoutes } = await import("./routes.ts");
const { db } = await import("../db.ts");
const bootstrap = await import("./bootstrap.ts");
const toolRegistry = await import("../mcp/gateway/tools_registry.ts");
const honesty = await import("../mcp/gateway/service_honesty.ts");

beforeEach(() => {
  db.exec("DELETE FROM tools_credentials");
  db.exec("DELETE FROM service_activation");
  bootstrap._resetBootstrapForTest();
  toolRegistry._resetForTest();
});

test("catalog contains 3 live + several wired/planned", () => {
  const all = cat.listIntegrations();
  const live = all.filter((s) => s.status === "live");
  const wired = all.filter((s) => s.status === "wired");
  const planned = all.filter((s) => s.status === "planned");
  assert.equal(live.length, 3);
  assert.ok(wired.length >= 6);
  assert.ok(planned.length >= 1);
});

test("catalog has expected IDs", () => {
  assert.ok(cat.getIntegration("slack"));
  assert.ok(cat.getIntegration("telegram"));
  assert.ok(cat.getIntegration("pennylane"));
  assert.ok(cat.getIntegration("stripe"));
  assert.ok(cat.getIntegration("shopify"));
  assert.ok(cat.getIntegration("notion"));
  assert.equal(cat.getIntegration("nope"), null);
});

test("monetary integrations marked risk_level=high", () => {
  const all = cat.listIntegrations();
  for (const s of all) {
    if (s.capabilities.includes("monetary")) {
      assert.equal(s.risk_level, "high", `${s.id} monetary should be high risk`);
    }
  }
});

test("monetary tools have requires_confirm=true at least for create/charge", () => {
  const pny = cat.getIntegration("pennylane")!;
  const create = pny.tools.find((t) => t.name === "pennylane.create_draft_invoice");
  assert.ok(create);
  assert.equal(create!.requires_confirm, true);
  const stripe = cat.getIntegration("stripe")!;
  const charge = stripe.tools.find((t) => t.name === "stripe.create_charge");
  assert.ok(charge);
  assert.equal(charge!.requires_confirm, true);
});

test("listStatusForUser returns not configured when no creds", () => {
  const list = svc.listStatusForUser("bibi");
  for (const s of list) {
    assert.equal(s.configured, false);
  }
});

test("storeFields + listStatusForUser flips to configured", () => {
  const r = svc.storeFields("bibi", "slack", { bot_token: "xoxb-mock" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.stored, ["bot_token"]);
  const list = svc.listStatusForUser("bibi");
  const slack = list.find((s) => s.spec.id === "slack")!;
  assert.equal(slack.configured, true);
  assert.deepEqual(slack.fields_missing, []);
});

test("un secret vide ou illisible ne simule jamais une configuration présente", () => {
  const empty = svc.storeFields("bibi", "slack", { bot_token: "   " });
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.stored, []);
  assert.equal(
    svc.listStatusForUser("bibi").find((item) => item.spec.id === "slack")?.configured,
    false,
  );

  const stored = svc.storeFields("bibi", "slack", { bot_token: "xoxb-mock" });
  assert.equal(stored.ok, true);
  db.prepare("UPDATE tools_credentials SET ciphertext_b64='AAAA' WHERE service_name=?")
    .run("slack");
  const slack = svc.listStatusForUser("bibi").find((item) => item.spec.id === "slack");
  assert.equal(slack?.configured, false);
  assert.deepEqual(slack?.fields_present, []);
  assert.deepEqual(slack?.fields_missing, ["bot_token"]);
});

test("bootstrap ne promeut une intégration live qu'après une sonde fraîche", () => {
  svc.storeFields("bibi", "slack", { bot_token: "xoxb-mock" });
  bootstrap.bootstrapIntegrationsTools();
  const slackTools = () => toolRegistry.listAll().filter((entry) => entry.server_id === "slack");
  assert.ok(slackTools().length > 0);
  assert.ok(slackTools().every((entry) => entry.install_status === "pending"));

  honesty.markVerified("bibi", "slack");
  bootstrap._resetBootstrapForTest();
  bootstrap.bootstrapIntegrationsTools();
  assert.ok(slackTools().every((entry) => entry.install_status === "ready"));
});

test("storeFields rejects unknown integration", () => {
  const r = svc.storeFields("bibi", "nope", { x: "y" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unknown/);
});

test("deleteFields removes stored creds", () => {
  svc.storeFields("bibi", "telegram", { bot_token: "123:abc" });
  const r = svc.deleteFields("bibi", "telegram");
  assert.equal(r.deleted, 1);
  const list = svc.listStatusForUser("bibi");
  const tg = list.find((s) => s.spec.id === "telegram")!;
  assert.equal(tg.configured, false);
});

test("testConnection fails fast when creds absent (no HTTP call)", async () => {
  const r = await svc.testConnection("bibi", "slack");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /absent/);
});

test("testConnection rejects non-live integrations", async () => {
  // Avant tout : enregistre des creds bidon pour stripe
  svc.storeFields("bibi", "stripe", { secret_key: "sk_test_fake" });
  const r = await svc.testConnection("bibi", "stripe");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /status=wired/);
});

test("invokeTool fails fast when creds absent", async () => {
  let effects = 0;
  const r = await svc.invokeTool({
    user_id: "bibi",
    spec_id: "telegram",
    tool_name: "telegram.send_message",
    args: { chat_id: "123", text: "hi" },
    onEffectStarted: () => { effects += 1; },
  });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /absent/);
  assert.equal(effects, 0);
});

test("route legacy /api/integrations/:id/invoke est retirée et produit zéro effet", async () => {
  const app = Fastify();
  registerIntegrationsRoutes(app);
  const originalFetch = globalThis.fetch;
  let effects = 0;
  globalThis.fetch = (async () => {
    effects += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/integrations/telegram/invoke",
      payload: {
        tool_name: "telegram.send_message",
        args: { chat_id: "123", text: "ne doit jamais partir" },
      },
    });
    assert.equal(response.statusCode, 410);
    assert.match(response.json().error, /api\/tools\/invoke/);
    assert.equal(effects, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test("routes legacy credentials/test sont retirées sans credential ni sonde", async () => {
  const app = Fastify();
  registerIntegrationsRoutes(app);
  const originalFetch = globalThis.fetch;
  let effects = 0;
  globalThis.fetch = (async () => {
    effects += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const create = await app.inject({
      method: "POST",
      url: "/api/integrations/slack/credentials",
      payload: { fields: { bot_token: "ne-doit-pas-etre-stocke" } },
    });
    const remove = await app.inject({
      method: "DELETE",
      url: "/api/integrations/slack/credentials",
    });
    const probe = await app.inject({
      method: "POST",
      url: "/api/integrations/slack/test",
    });
    assert.deepEqual([create.statusCode, remove.statusCode, probe.statusCode], [410, 410, 410]);
    assert.equal(svc.listStatusForUser("bibi").find((item) => item.spec.id === "slack")!.configured, false);
    assert.equal(effects, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});

test("invokeTool marque seulement le démarrage d'un appel réseau réel", async () => {
  svc.storeFields("bibi", "slack", { bot_token: "xoxb-mock" });
  svc.storeFields("bibi", "pennylane", { api_token: "pny-mock" });
  const originalFetch = globalThis.fetch;
  let effects = 0;
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, ts: "test-ts" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    const unknown = await svc.invokeTool({
      user_id: "bibi",
      spec_id: "slack",
      tool_name: "slack.unknown",
      args: {},
      onEffectStarted: () => { effects += 1; },
    });
    assert.equal(unknown.ok, false);
    assert.equal(effects, 0);
    const invalid = await svc.invokeTool({
      user_id: "bibi",
      spec_id: "slack",
      tool_name: "slack.post_message",
      args: { channel: "", text: "" },
      onEffectStarted: () => { effects += 1; },
    });
    assert.equal(invalid.ok, false);
    assert.equal(effects, 0);
    const invalidInvoice = await svc.invokeTool({
      user_id: "bibi",
      spec_id: "pennylane",
      tool_name: "pennylane.create_draft_invoice",
      args: { customer_id: 1, line_items: [null] },
      onEffectStarted: () => { effects += 1; },
    });
    assert.equal(invalidInvoice.ok, false);
    assert.equal(effects, 0);
    const sent = await svc.invokeTool({
      user_id: "bibi",
      spec_id: "slack",
      tool_name: "slack.post_message",
      args: { channel: "C-TEST", text: "hello" },
      onEffectStarted: () => { effects += 1; },
    });
    assert.equal(sent.ok, true);
    assert.equal(effects, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
