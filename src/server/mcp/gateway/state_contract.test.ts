import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import Fastify from "fastify";

import { listKnownServers } from "./gateway.ts";
import { registerMcpGatewayRoutes } from "./routes.ts";
import { getConvServerState, setConvServerState } from "./state.ts";
import type { McpServerId } from "./types.ts";

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerMcpGatewayRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

test("Filesystem : OFF, ON vide et scopes read/write évoluent indépendamment", async () => {
  const conversationId = "state-contract-filesystem";
  const otherServer = "tavily" as McpServerId;
  assert.deepEqual(getConvServerState(conversationId, "filesystem"), {
    enabled: false,
    grantedScopes: [],
  });
  setConvServerState(conversationId, otherServer, {
    enabled: true,
    grantedScopes: ["web:read"],
  });

  await withApp(async (app) => {
    const mutate = async (payload: Record<string, unknown>): Promise<void> => {
      const response = await app.inject({
        method: "POST",
        url: "/api/mcp/gateway/state",
        payload: { conversationId, server: "filesystem", ...payload },
      });
      assert.equal(response.statusCode, 200, response.body);
    };

    await mutate({ enabled: true });
    assert.deepEqual(getConvServerState(conversationId, "filesystem"), {
      enabled: true,
      grantedScopes: [],
    });

    await mutate({ grantedScopes: ["fs:read"] });
    assert.deepEqual(getConvServerState(conversationId, "filesystem").grantedScopes, ["fs:read"]);

    await mutate({ grantedScopes: ["fs:read", "fs:write"] });
    assert.deepEqual(getConvServerState(conversationId, "filesystem").grantedScopes, ["fs:read", "fs:write"]);

    await mutate({ grantedScopes: ["fs:write"] });
    assert.deepEqual(getConvServerState(conversationId, "filesystem").grantedScopes, ["fs:write"]);

    await mutate({ grantedScopes: [] });
    assert.deepEqual(getConvServerState(conversationId, "filesystem").grantedScopes, []);

    await mutate({ grantedScopes: ["fs:read", "fs:write"] });
    setConvServerState(conversationId, "filesystem", {});
    assert.deepEqual(getConvServerState(conversationId, "filesystem"), {
      enabled: true,
      grantedScopes: ["fs:read", "fs:write"],
    });
    await mutate({ enabled: false });
    assert.deepEqual(getConvServerState(conversationId, "filesystem"), {
      enabled: false,
      grantedScopes: [],
    });
  });

  assert.deepEqual(getConvServerState(conversationId, otherServer), {
    enabled: true,
    grantedScopes: ["web:read"],
  });
});

test("toute mutation enabled sans scopes révoque les scopes pour chaque serveur connu", async () => {
  await withApp(async (app) => {
    const servers = listKnownServers();
    assert.ok(servers.length > 1, "la matrice doit couvrir plusieurs intégrations");

    for (const server of servers) {
      const conversationId = `state-contract-${server}`;
      const staleScope = `stale:${server}`;
      setConvServerState(conversationId, server, {
        enabled: false,
        grantedScopes: [staleScope],
      });

      const enabled = await app.inject({
        method: "POST",
        url: "/api/mcp/gateway/state",
        payload: { conversationId, server, enabled: true },
      });
      assert.equal(enabled.statusCode, 200, `${server}: ${enabled.body}`);
      assert.deepEqual(getConvServerState(conversationId, server), {
        enabled: true,
        grantedScopes: [],
      }, `${server}: l'activation ne doit restaurer aucun scope`);

      setConvServerState(conversationId, server, {
        grantedScopes: [staleScope],
      });
      const disabled = await app.inject({
        method: "POST",
        url: "/api/mcp/gateway/state",
        payload: { conversationId, server, enabled: false },
      });
      assert.equal(disabled.statusCode, 200, `${server}: ${disabled.body}`);
      assert.deepEqual(getConvServerState(conversationId, server), {
        enabled: false,
        grantedScopes: [],
      }, `${server}: la désactivation doit révoquer les scopes`);
    }
  });
});

test("l'état Filesystem persiste et est restauré par un second processus", () => {
  const conversationId = "state-contract-persisted";
  setConvServerState(conversationId, "filesystem", {
    enabled: true,
    grantedScopes: ["fs:read"],
  });

  const stateModuleUrl = new URL("./state.ts", import.meta.url).href;
  const source = [
    `const { getConvServerState } = await import(${JSON.stringify(stateModuleUrl)});`,
    `process.stdout.write(JSON.stringify(getConvServerState(${JSON.stringify(conversationId)}, "filesystem")));`,
  ].join("\n");
  const restored = spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      BOBY_DB_PATH: process.env.BOBY_DB_PATH!,
      NODE_ENV: "test",
      NODE_NO_WARNINGS: "1",
    },
  });

  assert.equal(restored.error, undefined, String(restored.error));
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(JSON.parse(restored.stdout), {
    enabled: true,
    grantedScopes: ["fs:read"],
  });
});
