import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../db.ts";
import { oauthProviders } from "../../oauth/providers.ts";
import { storeTokens } from "../../oauth/store.ts";
import {
  _resetMcpExternalServersForTest,
  upsertMcpExternalServer,
} from "./registry_table.ts";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_MCP_TEST_TIMEOUT_MS = "20";

const { registerMcpExternalRoutes } = await import("./routes.ts");

test("refresh borne aussi la résolution OAuth et ne lance pas de requête MCP tardive", async () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  db.prepare("DELETE FROM oauth_tokens WHERE user_id=? AND provider=?")
    .run("bibi", "higgsfield");

  const previousFetch = globalThis.fetch;
  const previousAuthorizationUrl = oauthProviders.higgsfield.authorization_url;
  const previousRefreshToken = oauthProviders.higgsfield.refreshToken;
  let releaseRefresh!: () => void;
  const pendingRefresh = new Promise<{
    access_token: string;
    refresh_token: string;
    token_type: string;
    scopes: string[];
    expires_at: string;
  }>((resolve) => {
    releaseRefresh = () => resolve({
      access_token: "late-oauth-access-local-double",
      refresh_token: "late-oauth-refresh-local-double",
      token_type: "bearer",
      scopes: ["openid"],
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
  });
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("aucune requête MCP attendue");
  }) as typeof fetch;
  oauthProviders.higgsfield.authorization_url = "https://93.184.216.34/oauth2/authorize";
  oauthProviders.higgsfield.refreshToken = async () => pendingRefresh;

  storeTokens("bibi", "higgsfield", {
    access_token: "expired-oauth-access-local-double",
    refresh_token: "expired-oauth-refresh-local-double",
    token_type: "bearer",
    scopes: ["openid"],
    expires_at: "2000-01-01T00:00:00.000Z",
  });
  const saved = upsertMcpExternalServer({
    id: "higgsfield",
    name: "Higgsfield OAuth budget",
    transport: "http",
    endpoint: "https://93.184.216.34/mcp",
    install_status: "pending",
  });
  const app = Fastify({ logger: false });
  registerMcpExternalRoutes(app);
  await app.ready();
  const request = app.inject({
    method: "POST",
    url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
  });

  try {
    const startedAt = Date.now();
    let deadlineTimer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      request.then((response) => ({ kind: "response" as const, response })),
      new Promise<{ kind: "deadline" }>((resolve) => {
        deadlineTimer = setTimeout(() => resolve({ kind: "deadline" }), 150);
      }),
    ]);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    assert.equal(outcome.kind, "response", "la résolution OAuth a échappé au budget global");
    if (outcome.kind !== "response") return;
    assert.ok(Date.now() - startedAt < 150);
    assert.equal(outcome.response.statusCode, 502);
    const body = outcome.response.json() as {
      ok: boolean;
      error?: string;
      timed_out?: boolean;
    };
    assert.equal(body.ok, false);
    assert.equal(body.timed_out, true);
    assert.match(body.error ?? "", /health-check dépassé après 20 ms/);

    releaseRefresh();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(fetches, 0, "un token résolu tardivement ne doit pas lancer la sonde MCP");
  } finally {
    releaseRefresh();
    await request.catch(() => undefined);
    globalThis.fetch = previousFetch;
    oauthProviders.higgsfield.authorization_url = previousAuthorizationUrl;
    oauthProviders.higgsfield.refreshToken = previousRefreshToken;
    db.prepare("DELETE FROM oauth_tokens WHERE user_id=? AND provider=?")
      .run("bibi", "higgsfield");
    _resetMcpExternalServersForTest();
    await app.close();
  }
});

test("refresh refuse de démarrer le client quand la résolution a consommé tout le budget", async () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    id: "budget-consumed",
    name: "Budget déjà consommé",
    transport: "http",
    endpoint: "https://93.184.216.34/mcp",
    install_status: "pending",
  });
  const app = Fastify({ logger: false });
  registerMcpExternalRoutes(app);
  await app.ready();

  const realNow = Date.now;
  let tick = 0;
  Date.now = () => realNow() + tick++ * 1_000;
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
    });
    assert.equal(response.statusCode, 502, response.body);
    const body = response.json() as { ok: boolean; timed_out?: boolean; error?: string };
    assert.equal(body.ok, false);
    assert.equal(body.timed_out, true);
    assert.match(body.error ?? "", /health-check dépassé après 20 ms/);
  } finally {
    Date.now = realNow;
    _resetMcpExternalServersForTest();
    await app.close();
  }
});
