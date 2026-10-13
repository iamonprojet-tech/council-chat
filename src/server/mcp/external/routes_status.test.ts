// Incohérences MCP externe : last_error, statut /test, refresh-tools, outils.

import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";

import { db } from "../../db.ts";
import { oauthProviders } from "../../oauth/providers.ts";
import { storeTokens } from "../../oauth/store.ts";
import { upsertEntry } from "../gateway/tools_registry.ts";
import {
  _resetMcpExternalServersForTest,
  getMcpExternalServer,
  publicMcpExternalServer,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "./registry_table.ts";
import { installStatusAfterProbe, registerMcpExternalRoutes } from "./routes.ts";

const ROUTES = resolve(import.meta.dirname, "routes.ts");
const REGISTRY = resolve(import.meta.dirname, "registry_table.ts");
const ADMIN = resolve(import.meta.dirname, "../../../web/components/ConnectorsAdmin.tsx");

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerMcpExternalRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

test("last_error est mappé depuis la DB vers le payload public", () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "err-map",
    transport: "http",
    endpoint: "https://example.invalid/mcp",
    install_status: "pending",
  });
  setMcpExternalServerStatus(saved.id, "failed", { lastError: "connect refused" });
  const row = getMcpExternalServer(saved.id);
  assert.equal(row?.last_error, "connect refused");
  assert.equal(publicMcpExternalServer(row!).last_error, "connect refused");
});

test("succès /test → ready ; échec → failed ; zéro outil → pas ready", () => {
  assert.equal(installStatusAfterProbe(true, 3), "ready");
  assert.equal(installStatusAfterProbe(true, 0), "pending");
  assert.equal(installStatusAfterProbe(true), "pending");
  assert.equal(installStatusAfterProbe(false), "failed");
  const src = readFileSync(ROUTES, "utf8");
  assert.match(src, /reconcileDiscoveredTools\(server\.id,\s*tools\)/);
});

test("POST /refresh-tools en échec persiste failed + last_error", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "refresh-fail",
    transport: "http",
    endpoint: "http://127.0.0.1:1/mcp",
    install_status: "pending",
  });
  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
    });
    assert.equal(res.statusCode, 502);
    const row = getMcpExternalServer(saved.id);
    assert.equal(row?.install_status, "failed");
    assert.ok(row?.last_error && row.last_error.length > 0, "last_error persisté");
  });
  const src = readFileSync(ROUTES, "utf8");
  assert.match(src, /setMcpExternalServerStatus\(id,\s*"failed",\s*\{\s*touchLastSeen:\s*false/);
});

test("POST /refresh-tools refuse un serveur désactivé sans sonde ni mutation", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("fetch interdit");
  }) as typeof fetch;
  try {
    const saved = upsertMcpExternalServer({
      name: "refresh-disabled",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "disabled",
    });
    upsertEntry({
      tool_id: `mcp:${saved.id}.cached_tool`,
      server_id: `mcp:${saved.id}`,
      description: "cached",
      install_status: "ready",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 400);
      assert.match(String(res.json().error), /server disabled/i);
      assert.equal(fetches, 0);
      assert.equal(getMcpExternalServer(saved.id)?.install_status, "disabled");
      const cached = db.prepare("SELECT install_status FROM tools_registry WHERE tool_id=?")
        .get(`mcp:${saved.id}.cached_tool`) as { install_status: string } | undefined;
      assert.equal(cached?.install_status, "ready");
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("GET admin masque READY et l'inventaire issus d'un cache sans preuve fraîche", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "tools-agree",
    transport: "http",
    endpoint: "https://example.invalid/mcp",
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `mcp:${saved.id}.search_issues`,
    server_id: `mcp:${saved.id}`,
    description: "Search issues",
    install_status: "ready",
  });
  await withApp(async (app) => {
    const res = await app.inject({ method: "GET", url: "/api/mcp/external/servers" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      servers: Array<{
        id: string;
        install_status: string;
        runtime_ready?: boolean;
        tools_count: number;
        tools?: Array<{ name: string; description?: string }>;
      }>;
    };
    const server = body.servers.find((s) => s.id === saved.id);
    assert.ok(server);
    assert.equal(server.install_status, "pending");
    assert.equal(server.runtime_ready, false);
    assert.equal(server.tools_count, 0);
    assert.deepEqual(server.tools, []);
  });
  const admin = readFileSync(ADMIN, "utf8");
  assert.match(admin, /server\.tools\.map/);
  const registry = readFileSync(REGISTRY, "utf8");
  assert.match(registry, /last_error:\s*row\.last_error/);
});

test("GET admin expose READY et l'inventaire après une sonde fraîche non vide", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "tools-fresh",
    transport: "http",
    endpoint: "https://example.invalid/mcp",
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `mcp:${saved.id}.search_issues`,
    server_id: `mcp:${saved.id}`,
    description: "Search issues",
    install_status: "ready",
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  await withApp(async (app) => {
    const res = await app.inject({ method: "GET", url: "/api/mcp/external/servers" });
    const server = (res.json() as {
      servers: Array<{
        id: string;
        install_status: string;
        runtime_ready?: boolean;
        tools_count: number;
        tools?: Array<{ name: string; description?: string }>;
      }>;
    }).servers.find((item) => item.id === saved.id);
    assert.ok(server);
    assert.equal(server.install_status, "ready");
    assert.equal(server.runtime_ready, true);
    assert.equal(server.tools_count, 1);
    assert.deepEqual(server.tools, [{ name: "search_issues", description: "Search issues" }]);
  });
});

test("GET admin dégrade un READY dont le jeton statique est illisible", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "corrupt-auth-ready",
    transport: "http",
    endpoint: "https://93.184.216.34/mcp",
    auth_token: "local-test-token",
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `mcp:${saved.id}.cached_tool`,
    server_id: `mcp:${saved.id}`,
    description: "cached",
    install_status: "ready",
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  db.prepare("UPDATE mcp_external_servers SET auth_token_b64=? WHERE id=?")
    .run("ciphertext-illisible", saved.id);

  await withApp(async (app) => {
    const res = await app.inject({ method: "GET", url: "/api/mcp/external/servers" });
    const server = (res.json() as {
      servers: Array<{
        id: string;
        has_auth_token: boolean;
        install_status: string;
        runtime_ready?: boolean;
        tools_count: number;
        tools?: unknown[];
      }>;
    }).servers.find((item) => item.id === saved.id);
    assert.ok(server);
    assert.equal(server.has_auth_token, false);
    assert.equal(server.install_status, "pending");
    assert.equal(server.runtime_ready, false);
    assert.equal(server.tools_count, 0);
    assert.deepEqual(server.tools, []);
  });
});

test("POST refuse HTTP + auth avant stockage et avant toute requête", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("fetch interdit");
  }) as typeof fetch;
  try {
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/mcp/external/servers",
        payload: {
          name: "cleartext-secret",
          transport: "http",
          endpoint: "http://93.184.216.34/mcp",
          auth_token: "secret-must-never-leave",
        },
      });
      assert.equal(res.statusCode, 400);
      assert.match(String(res.json().error), /HTTPS requis/);
      assert.equal(fetches, 0);
      assert.equal(getMcpExternalServer("cleartext-secret"), null);
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("POST /test refuse une ancienne ligne HTTP authentifiée sans réseau", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    id: "legacy-cleartext",
    name: "Legacy cleartext",
    transport: "http",
    endpoint: "https://93.184.216.34/mcp",
    auth_token: "legacy-secret",
    install_status: "ready",
  });
  db.prepare("UPDATE mcp_external_servers SET endpoint=? WHERE id=?")
    .run("http://93.184.216.34/mcp", saved.id);
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("fetch interdit");
  }) as typeof fetch;
  try {
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/test`,
      });
      assert.equal(res.statusCode, 502);
      assert.match(String(res.json().error), /HTTPS requis/);
      assert.equal(fetches, 0);
      assert.equal(getMcpExternalServer(saved.id)?.install_status, "failed");
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("POST /test réconcilie l'inventaire et révoque un ancien outil absent", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { tools: [{ name: "current_tool", description: "current" }] },
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const saved = upsertMcpExternalServer({
      name: "test-reconcile",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "ready",
    });
    upsertEntry({
      tool_id: `mcp:${saved.id}.removed_tool`,
      server_id: `mcp:${saved.id}`,
      description: "stale",
      install_status: "ready",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/test`,
      });
      assert.equal(res.statusCode, 200);
      const registry = (await import("../gateway/tools_registry.ts"));
      assert.equal(registry.getEntry(`mcp:${saved.id}.removed_tool`), null);
      assert.ok(registry.getEntry(`mcp:${saved.id}.current_tool`));
      assert.equal(getMcpExternalServer(saved.id)?.install_status, "ready");
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("POST /refresh-tools renvoie le serveur réconcilié et son nouvel inventaire", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { tools: [{ name: "refreshed_tool", description: "refreshed" }] },
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const saved = upsertMcpExternalServer({
      name: "refresh-success",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "pending",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        server: { id: string; install_status: string; tools_count: number } | null;
        discovery: { tools_count: number; tool_ids: string[] };
      };
      assert.equal(body.server?.id, saved.id);
      assert.equal(body.server?.install_status, "ready");
      assert.equal(body.server?.tools_count, 1);
      assert.deepEqual(body.discovery.tool_ids, [`mcp:${saved.id}.refreshed_tool`]);
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("POST /refresh-tools conserve le code 401 et le détail fournisseur", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("jeton de test refusé", { status: 401 });
  try {
    const saved = upsertMcpExternalServer({
      name: "refresh-auth-fail",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "ready",
    });
    upsertEntry({
      tool_id: `mcp:${saved.id}.stale_tool`,
      server_id: `mcp:${saved.id}`,
      description: "stale",
      install_status: "ready",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 502);
      const body = res.json() as { ok: boolean; error: string; server?: { tools?: unknown[] } };
      assert.equal(body.ok, false);
      assert.match(body.error, /HTTP 401.*jeton de test refusé/);
      assert.deepEqual(body.server?.tools, []);
      const row = getMcpExternalServer(saved.id);
      assert.equal(row?.install_status, "failed");
      assert.match(row?.last_error ?? "", /HTTP 401.*jeton de test refusé/);
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("POST /refresh-tools utilise le bearer OAuth du store puis publie READY", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  const previousAuthorizationUrl = oauthProviders.higgsfield.authorization_url;
  const authorizationHeaders: Array<string | null> = [];
  oauthProviders.higgsfield.authorization_url = "https://93.184.216.34/oauth2/authorize";
  globalThis.fetch = (async (_input, init) => {
    authorizationHeaders.push(new Headers(init?.headers).get("authorization"));
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { tools: [{ name: "oauth_tool", description: "OAuth tool" }] },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    db.prepare("DELETE FROM oauth_tokens WHERE user_id=? AND provider=?").run("bibi", "higgsfield");
    storeTokens("bibi", "higgsfield", {
      access_token: "oauth-access-local-double",
      token_type: "bearer",
      scopes: ["openid"],
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const saved = upsertMcpExternalServer({
      id: "higgsfield",
      name: "Higgsfield",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "pending",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        ok: boolean;
        server?: { install_status: string; runtime_ready?: boolean; tools_count: number };
        discovery?: { tools_count: number; tool_ids: string[] };
      };
      assert.equal(body.ok, true);
      assert.deepEqual(authorizationHeaders, ["Bearer oauth-access-local-double"]);
      assert.equal(body.server?.install_status, "ready");
      assert.equal(body.server?.runtime_ready, true);
      assert.equal(body.server?.tools_count, 1);
      assert.deepEqual(body.discovery?.tool_ids, ["mcp:higgsfield.oauth_tool"]);
    });
  } finally {
    globalThis.fetch = previousFetch;
    oauthProviders.higgsfield.authorization_url = previousAuthorizationUrl;
    db.prepare("DELETE FROM oauth_tokens WHERE user_id=? AND provider=?").run("bibi", "higgsfield");
    _resetMcpExternalServersForTest();
  }
});

test("POST /refresh-tools rend server=null si la ligne disparaît au dernier UPDATE", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { tools: [{ name: "last_tool", description: "last" }] },
  }), { status: 200, headers: { "content-type": "application/json" } });
  const saved = upsertMcpExternalServer({
    id: "refresh-delete-race",
    name: "Refresh delete race",
    transport: "http",
    endpoint: "https://93.184.216.34/mcp",
    install_status: "pending",
  });
  db.exec(`
    CREATE TRIGGER coverage_refresh_delete_race
    AFTER UPDATE OF install_status ON mcp_external_servers
    WHEN NEW.id = '${saved.id}' AND NEW.install_status = 'ready'
    BEGIN
      DELETE FROM mcp_external_servers WHERE id = NEW.id;
    END;
  `);
  try {
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        server: unknown;
        discovery: { tools_count: number; tool_ids: string[] };
      };
      assert.equal(body.server, null);
      assert.equal(body.discovery.tools_count, 1);
      assert.deepEqual(body.discovery.tool_ids, [`mcp:${saved.id}.last_tool`]);
      assert.equal(getMcpExternalServer(saved.id), null);
    });
  } finally {
    db.exec("DROP TRIGGER coverage_refresh_delete_race");
    globalThis.fetch = previousFetch;
  }
});

test("POST /refresh-tools traite aussi un rejet fetch non-Error sans faux succès", async () => {
  _resetMcpExternalServersForTest();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw "primitive-fetch-failure";
  }) as typeof fetch;
  try {
    const saved = upsertMcpExternalServer({
      name: "refresh-primitive-failure",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "ready",
    });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
      });
      assert.equal(res.statusCode, 502);
      const row = getMcpExternalServer(saved.id);
      assert.equal(row?.install_status, "failed");
      assert.equal(row?.last_error, "échec du test, sans détail");
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});
