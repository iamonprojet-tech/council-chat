// Installation marketplace d'un connecteur MCP dont la découverte échoue.
//
// FRONTIÈRE RÉSEAU : aucun serveur MCP réel n'est contacté. L'URL pointe sur le
// port 9 (« bad port » WHATWG) d'une IP de documentation (TEST-NET-2,
// RFC 5737) : `fetch` refuse localement avant d'émettre le moindre paquet, tout
// en passant la garde SSRF (l'IP n'est pas interne).

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import Fastify from "fastify";

import { setSetting } from "../db.ts";
import {
  _resetMcpExternalServersForTest,
  getMcpExternalServer,
} from "../mcp/external/registry_table.ts";
import { registerMarketplaceRoutes } from "./routes.ts";

const ENDPOINT_INJOIGNABLE = "http://198.51.100.7:9/mcp";

describe("POST /api/connectors/marketplace/install/:id — découverte MCP en échec", () => {
  it("répond 200 ok:false avec le serveur marqué failed et zéro outil", async () => {
    _resetMcpExternalServersForTest();
    setSetting("mcp.external.routes.enabled", "true");
    const app = Fastify({ logger: false });
    registerMarketplaceRoutes(app);
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/connectors/marketplace/install/gitlab",
        headers: { "x-boby-user": "bibi" },
        payload: { mcp_url: ENDPOINT_INJOIGNABLE },
      });
      // 200 volontaire (et non 502) : un proxy amont remplacerait un 5xx par sa
      // propre page HTML et le front perdrait le vrai message d'erreur.
      assert.equal(res.statusCode, 200);
      const body = res.json() as {
        ok: boolean;
        error: string;
        server_id: string;
        tools_installed: number;
        status: string;
      };
      assert.equal(body.ok, false);
      assert.match(body.error, /^discovery failed: /);
      assert.equal(body.server_id, "gitlab");
      // Aucun outil n'est annoncé installé et le statut rendu est celui persisté.
      assert.equal(body.tools_installed, 0);
      assert.equal(body.status, "failed");
      assert.equal(getMcpExternalServer("gitlab")?.install_status, "failed");
    } finally {
      await app.close();
    }
  });
});
