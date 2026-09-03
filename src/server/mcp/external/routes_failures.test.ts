// Chemins d'échec des routes MCP externes : ce que l'UI reçoit quand la sonde
// de découverte ne peut pas aboutir.
//
// FRONTIÈRE RÉSEAU : aucun serveur MCP réel n'est contacté. L'endpoint d'échec
// utilise le port 9 (« bad port » WHATWG) sur une IP de documentation
// (TEST-NET-2, RFC 5737) : `fetch` refuse localement AVANT d'émettre le moindre
// paquet, tout en passant la garde SSRF (l'IP n'est pas interne). Le second cas
// n'atteint jamais le réseau (identifiant inconnu).

import "../../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import Fastify from "fastify";

import {
  _resetMcpExternalServersForTest,
  getMcpExternalServer,
} from "./registry_table.ts";
import { registerMcpExternalRoutes } from "./routes.ts";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** Port 9 = « bad port » WHATWG : `fetch` échoue sans ouvrir de connexion. */
const ENDPOINT_INJOIGNABLE = "http://198.51.100.7:9/rpc";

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

describe("MCP externe — ajout d'un serveur dont la découverte échoue", () => {
  it("rend l'état persisté du serveur avec le 502, sans jeton d'authentification", async () => {
    _resetMcpExternalServersForTest();
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/mcp/external/servers",
        // Aucun auth_token : le serveur est enregistré sans credential, ce qui
        // autorise un endpoint HTTP en clair (la garde HTTPS ne vise que les
        // serveurs porteurs de secret).
        payload: { name: "sonde-ko", transport: "http", endpoint: ENDPOINT_INJOIGNABLE },
      });
      assert.equal(res.statusCode, 502);
      const body = res.json() as {
        ok: boolean;
        error: string;
        server: { id: string; install_status: string; last_error?: string | null; tools?: unknown[] };
      };
      assert.equal(body.ok, false);
      assert.ok(body.error.length > 0);
      // Le payload rendu est l'état RELU en base après échec : sans cela, l'UI
      // afficherait « pending » alors que la ligne est passée en « failed ».
      assert.equal(body.server.install_status, "failed");
      assert.ok(body.server.last_error && body.server.last_error.length > 0);
      assert.deepEqual(body.server.tools, []);
      const row = getMcpExternalServer(body.server.id);
      assert.equal(row?.install_status, "failed");
      // Aucun credential stocké pour cet ajout.
      assert.equal(row?.auth_token_b64, null);
    });
  });
});

describe("MCP externe — rafraîchissement d'un serveur inconnu", () => {
  it("rend un 404 explicite sans serveur fabriqué", async () => {
    _resetMcpExternalServersForTest();
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/mcp/external/servers/serveur-jamais-enregistre/refresh-tools",
      });
      assert.equal(res.statusCode, 404);
      const body = res.json() as { ok: boolean; error: string; server: unknown };
      assert.equal(body.ok, false);
      assert.match(body.error, /server not found/i);
      // Rien à présenter : la réponse porte explicitement `null`, jamais un
      // objet serveur fabriqué.
      assert.equal(body.server, null);
    });
  });
});

describe("MCP externe — transport stdio refusé localement", () => {
  it("rend l'erreur stdio explicite sans stocker ni contacter quoi que ce soit", async () => {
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
            name: "stdio local",
            transport: "stdio",
            endpoint: "faux-serveur --stdio",
          },
        });
        assert.equal(res.statusCode, 403);
        assert.match(String(res.json().error), /transport=stdio.*désactivé.*sandbox/i);
        assert.equal(fetches, 0);
        assert.equal(getMcpExternalServer("stdio-local"), null);
      });
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});
