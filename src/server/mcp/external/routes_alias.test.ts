// GET /api/mcp/servers = runtime built-in. L'admin externe = alias.

import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";

import { registerMCPRoutes } from "../routes.ts";
import { _clearMCPRegistry, registerMCPServer } from "../registry.ts";
import { _resetMcpExternalServersForTest, upsertMcpExternalServer } from "./registry_table.ts";
import { registerMcpExternalRoutes } from "./routes.ts";

const ROUTES_SRC = resolve(import.meta.dirname, "routes.ts");

test("external/routes.ts ne s'approprie plus GET /api/mcp/servers", () => {
  const src = readFileSync(ROUTES_SRC, "utf8");
  assert.match(src, /app\.get\("\/api\/mcp\/external\/servers"/);
  assert.doesNotMatch(src, /app\.get\("\/api\/mcp\/servers"/);
  assert.doesNotMatch(src, /path === "\/api\/mcp\/servers"/);
  assert.doesNotMatch(src, /preHandler/);
});

test("GET built-in et GET alias restent distincts après les deux registers", async () => {
  _clearMCPRegistry();
  _resetMcpExternalServersForTest();
  registerMCPServer({
    id: "lab-builtin",
    displayName: "Lab Built-in",
    description: "runtime",
    listTools: () => [],
    call: async () => ({ ok: true, content: [], latencyMs: 0 }),
    healthCheck: async () => ({ ok: true, detail: "lab" }),
  });
  upsertMcpExternalServer({
    name: "lab-external",
    transport: "http",
    endpoint: "https://example.invalid/mcp",
    install_status: "pending",
  });

  const app = Fastify({ logger: false });
  registerMCPRoutes(app);
  registerMcpExternalRoutes(app);
  await app.ready();
  try {
    const builtin = await app.inject({ method: "GET", url: "/api/mcp/servers" });
    assert.equal(builtin.statusCode, 200);
    const builtinBody = builtin.json() as {
      ok?: boolean;
      servers: Array<{ id: string; displayName?: string; name?: string }>;
    };
    assert.equal(builtinBody.ok, undefined);
    assert.equal(
      builtinBody.servers.some((s) => s.displayName === "Lab Built-in"),
      true,
    );
    assert.equal(
      builtinBody.servers.some((s) => s.name === "lab-external"),
      false,
    );

    const external = await app.inject({ method: "GET", url: "/api/mcp/external/servers" });
    assert.equal(external.statusCode, 200);
    const externalBody = external.json() as {
      ok: boolean;
      servers: Array<{ name: string; displayName?: string }>;
    };
    assert.equal(externalBody.ok, true);
    assert.equal(
      externalBody.servers.some((s) => s.name === "lab-external"),
      true,
    );
    assert.equal(
      externalBody.servers.some((s) => s.displayName === "Lab Built-in"),
      false,
    );
  } finally {
    await app.close();
    _clearMCPRegistry();
    _resetMcpExternalServersForTest();
  }
});
