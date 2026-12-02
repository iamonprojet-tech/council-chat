// Frontières de /api/mcp/gateway/call et de la gate de confirmation unique :
// statut d'installation hors nomenclature, identité par défaut, appel sans
// arguments, outil sans confirmation requise, et confirmation approuvée dont
// l'échéance stockée est illisible.
import "../../test_helpers/force_test_db.ts";

process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../db.ts";
import {
  _mcpExternalDispatchAttempts,
  _resetMcpExternalDispatchAttempts,
  _setDispatchToMcpExternalForTest,
} from "../external/dispatcher.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "../external/registry_table.ts";
import {
  createPendingConfirm,
  decideConfirm,
  getPendingConfirm,
} from "./human_confirm.ts";
import { registerMcpGatewayRoutes } from "./routes.ts";
import { setServerStateForConv } from "./gateway.ts";
import { enforceToolConfirmGate } from "./tool_confirm_gate.ts";
import { upsertEntry } from "./tools_registry.ts";
import type { McpServerId } from "./types.ts";

const CONV = "conv-gateway-frontier";

after(() => {
  _setDispatchToMcpExternalForTest(null);
});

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

/** Serveur MCP externe prêt + outil mutant enregistré READY. */
function externalMutator(): { serverId: `mcp:${string}`; toolId: string } {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  _setDispatchToMcpExternalForTest(() => ({ ok: true, data: { frontier: true } }));
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "frontier-lab",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}` as const;
  const toolId = `${serverId}.mutate`;
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "frontier mutate",
    install_status: "ready",
    requires_confirm: true,
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  setServerStateForConv(CONV, serverId as McpServerId, { enabled: true, grantedScopes: [] });
  return { serverId, toolId };
}

test("une identité d'agent explicite ne contourne pas la confirmation humaine", async () => {
  const { serverId, toolId } = externalMutator();
  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      // Identité complète fournie par en-têtes : c'est elle, et non l'identité
      // par défaut, qui porte la demande de confirmation.
      headers: { "x-boby-user": "bibi", "x-boby-agent": "codex" },
      payload: { server: serverId, tool: toolId, args: { x: 1 }, conversationId: CONV },
    });
    assert.equal(res.statusCode, 202);
    const body = res.json() as { requires_confirm?: boolean; confirm_id?: string };
    assert.equal(body.requires_confirm, true);
    assert.equal(getPendingConfirm(body.confirm_id!)?.user_id, "bibi");
    assert.equal(_mcpExternalDispatchAttempts(), 0, "aucun dispatch sans confirmation");
  });
});

test("sans en-tête d'identité et sans arguments, l'appel reste gardé par la confirmation", async () => {
  const { serverId, toolId } = externalMutator();
  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      // Aucun x-boby-user / x-boby-agent : l'identité par défaut s'applique.
      // Aucun `args` : le corps vide doit être traité comme {}, pas comme une
      // absence qui contournerait safety ou la signature de confirmation.
      payload: { server: serverId, tool: toolId, conversationId: CONV },
    });
    assert.equal(res.statusCode, 202);
    const body = res.json() as { requires_confirm?: boolean; confirm_id?: string };
    assert.equal(body.requires_confirm, true);
    assert.ok(body.confirm_id);
    // Le confirm créé appartient bien à l'identité par défaut.
    assert.equal(getPendingConfirm(body.confirm_id!)?.user_id, "bibi");
    assert.equal(_mcpExternalDispatchAttempts(), 0);
  });
});

test("un outil sans confirmation requise passe la gate sans créer de confirm", () => {
  upsertEntry({
    tool_id: "frontier.read_only",
    server_id: "filesystem",
    description: "lecture seule",
    install_status: "ready",
    requires_confirm: false,
    required_scopes: [],
  });
  const before = db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number };
  const gate = enforceToolConfirmGate({
    user_id: "bibi",
    tool_id: "frontier.read_only",
    server: "filesystem",
    conversationId: CONV,
    args: { path: "README.md" },
  });
  assert.equal(gate.kind, "proceed");
  const after = db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number };
  assert.equal(after.n, before.n, "aucun confirm créé pour un outil non risqué");
});

test("une confirmation approuvée dont l'échéance est illisible n'est pas consommable", async () => {
  const { serverId, toolId } = externalMutator();
  const pending = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args: { x: 1 },
    risk_level: "high",
    reason: "frontier",
    server: serverId,
    conversationId: CONV,
  });
  assert.equal(decideConfirm(pending.id, "bibi", "approved").ok, true);
  // Échéance non datable : le produit ne peut pas prouver qu'elle est encore
  // valide, la consommation doit donc échouer (fail-closed) plutôt que passer.
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("0000-00-00T00:00:00.000Z", pending.id);
  // Lue, une échéance illisible vaut expirée (fail-closed) ; la ligne n'est pas consommée.
  assert.equal(getPendingConfirm(pending.id)?.status, "expired");

  const gate = enforceToolConfirmGate({
    user_id: "bibi",
    tool_id: toolId,
    server: serverId,
    conversationId: CONV,
    args: { x: 1 },
    confirm_id: pending.id,
  });
  assert.equal(gate.kind, "halt");
  if (gate.kind === "halt") {
    assert.equal(gate.status, 403);
    assert.match(String(gate.body.error), /non consommable|status=expired/);
  }
  // Rien n'a été consommé ni dispatché : la ligne n'est pas passée à « used ».
  assert.notEqual(getPendingConfirm(pending.id)?.status, "used");
  // Marquée expirée en base à la lecture : jamais « used », donc jamais exécutée.
  assert.equal((db.prepare("SELECT status FROM tools_pending_confirm WHERE id=?").get(pending.id) as { status: string }).status, "expired");
  assert.equal(_mcpExternalDispatchAttempts(), 0);

  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: CONV,
        confirm_id: pending.id,
      },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(_mcpExternalDispatchAttempts(), 0);
  });
});
