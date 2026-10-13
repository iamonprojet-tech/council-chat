import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";

import { db } from "../../db.ts";
import { getCredentialValue, storeCredential } from "./credentials.ts";
import { getServiceHonesty, markVerified } from "./service_honesty.ts";
import { _resetForTest, getEntry, setInstallStatus, upsertEntry } from "./tools_registry.ts";
import { registerToolsV2Routes } from "./routes_v2.ts";

const ROUTES = resolve(import.meta.dirname, "routes_v2.ts");

beforeEach(() => {
  _resetForTest();
  db.exec("DELETE FROM tools_credentials");
  db.exec("DELETE FROM service_activation");
});

test("/api/tools/test déchiffrement seul : PENDING verified:false", async () => {
  upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "search",
    install_status: "ready",
  });
  storeCredential({
    user_id: "bibi",
    service_name: "tavily",
    field_name: "api_key",
    value: "lab-not-a-live-key",
  });
  const app = Fastify({ logger: false });
  registerToolsV2Routes(app);
  await app.ready();
  try {
    const res = await app.inject({ method: "POST", url: "/api/tools/test/tavily" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { ok: boolean; verified?: boolean; probe_verified?: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.verified, false);
    assert.equal(body.probe_verified, false);
    assert.equal(getServiceHonesty("bibi", "tavily").verified, false);
    assert.equal(getEntry("tavily.search")?.install_status, "pending");
  } finally {
    await app.close();
  }
});

test("/api/tools/test promeut puis rétrograde une intégration selon la sonde réelle", async () => {
  upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "post",
    install_status: "pending",
  });
  storeCredential({
    user_id: "bibi",
    service_name: "slack",
    field_name: "bot_token",
    value: "xoxb-lab",
  });
  const app = Fastify({ logger: false });
  registerToolsV2Routes(app);
  await app.ready();
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, user_id: "U-LAB" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
    const success = await app.inject({ method: "POST", url: "/api/tools/test/slack" });
    assert.equal(success.statusCode, 200);
    assert.equal(getEntry("slack.post_message")?.install_status, "ready");
    assert.equal(getServiceHonesty("bibi", "slack").proof_fresh, true);

    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false, error: "invalid_auth" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
    const failure = await app.inject({ method: "POST", url: "/api/tools/test/slack" });
    assert.equal(failure.statusCode, 400);
    assert.equal(getEntry("slack.post_message")?.install_status, "pending");
    assert.equal(getServiceHonesty("bibi", "slack").verified, false);
  } finally {
    globalThis.fetch = previousFetch;
    await app.close();
  }
});

test("routes_v2 : markVerified seulement après sonde LIVE réussie", () => {
  const src = readFileSync(ROUTES, "utf8");
  assert.match(src, /honestyAfterToolTest\(\{\s*isLiveIntegration:\s*true,\s*probeOk:\s*r\.ok\s*\}\)/);
  assert.match(src, /if \(honesty\.verified\) \{\s*markVerified\(uid, sid\);\s*setServiceToolInstallStatus\(sid, "ready"\)/);
  assert.match(src, /markCredentialOnly\(uid, sid,[\s\S]*setServiceToolInstallStatus\(sid, "pending"\)/);
  assert.match(src, /isLiveIntegration:\s*false/);
  assert.equal(src.includes("markVerified(uid, sid)"), true);
  const afterDecrypt = src.slice(src.indexOf("isLiveIntegration: false"));
  assert.equal(afterDecrypt.includes("markVerified("), false);
});

test("credentials canonique refuse services et champs hors allowlist", async () => {
  const app = Fastify({ logger: false });
  registerToolsV2Routes(app);
  await app.ready();
  try {
    const unknown = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      payload: { service_name: "inconnu", field_name: "api_key", value: "secret" },
    });
    const wired = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      payload: { service_name: "stripe", field_name: "secret_key", value: "secret" },
    });
    const wrongField = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      payload: { service_name: "slack", field_name: "api_key", value: "secret" },
    });
    assert.deepEqual([unknown.statusCode, wired.statusCode, wrongField.statusCode], [409, 409, 400]);
    assert.equal(getCredentialValue("bibi", "inconnu", "api_key"), null);
    assert.equal(getCredentialValue("bibi", "stripe", "secret_key"), null);
    assert.equal(getCredentialValue("bibi", "slack", "api_key"), null);
  } finally {
    await app.close();
  }
});

test("credentials canonique stocke, révoque sans réseau et invalide READY", async () => {
  upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "post",
    install_status: "ready",
  });
  const app = Fastify({ logger: false });
  registerToolsV2Routes(app);
  await app.ready();
  const previousFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error("aucun réseau attendu");
  }) as typeof fetch;
  try {
    const stored = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      payload: { service_name: "slack", field_name: "bot_token", value: "xoxb-secret" },
    });
    assert.equal(stored.statusCode, 200);
    assert.equal(getCredentialValue("bibi", "slack", "bot_token"), "xoxb-secret");
    assert.equal(getEntry("slack.post_message")?.install_status, "pending");

    markVerified("bibi", "slack");
    setInstallStatus("slack.post_message", "ready");
    const revoked = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "slack" },
    });
    assert.equal(revoked.statusCode, 200);
    assert.equal(revoked.json().deleted, 1);
    assert.equal(getCredentialValue("bibi", "slack", "bot_token"), null);
    assert.equal(getServiceHonesty("bibi", "slack").verified, false);
    assert.equal(getEntry("slack.post_message")?.install_status, "pending");
    assert.equal(networkCalls, 0);

    const idempotent = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "slack" },
    });
    assert.equal(idempotent.statusCode, 200);
    assert.equal(idempotent.json().deleted, 0);
  } finally {
    globalThis.fetch = previousFetch;
    await app.close();
  }
});
