// Frontières de la révocation canonique d'identifiants (`DELETE
// /api/tools/credentials`) et du test de service quand la sonde échoue sans
// dire pourquoi. Aucun appel réseau réel : `fetch` est remplacé le temps du test.
import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";

import { db } from "../../db.ts";
import {
  getCredentialValue,
  storeCredential,
} from "./credentials.ts";
import { getServiceHonesty } from "./service_honesty.ts";
import {
  _resetForTest,
  getEntry,
  upsertEntry,
} from "./tools_registry.ts";
import { registerToolsV2Routes } from "./routes_v2.ts";

beforeEach(() => {
  _resetForTest();
  db.exec("DELETE FROM tools_credentials");
  db.exec("DELETE FROM service_activation");
});

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerToolsV2Routes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

test("la révocation refuse une requête sans corps, un service non live et un champ inconnu", async () => {
  storeCredential({
    user_id: "bibi",
    service_name: "slack",
    field_name: "bot_token",
    value: "xoxb-a-conserver",
  });

  await withApp(async (app) => {
    // 1. Aucun corps du tout : le service n'est pas déduit, rien n'est supprimé.
    const noBody = await app.inject({ method: "DELETE", url: "/api/tools/credentials" });
    assert.equal(noBody.statusCode, 400);
    assert.equal((noBody.json() as { error?: string }).error, "service_name requis");

    // 2. Service câblé mais non opérationnel : pas de révocation utilisateur.
    const notLive = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "stripe" },
    });
    assert.equal(notLive.statusCode, 409);
    assert.match(
      String((notLive.json() as { error?: string }).error),
      /non configurable par utilisateur ou non opérationnel/,
    );

    // 3. Champ hors allowlist du service : refus AVANT toute suppression.
    const unknownField = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "slack", field_name: "api_key" },
    });
    assert.equal(unknownField.statusCode, 400);
    assert.equal(
      (unknownField.json() as { error?: string }).error,
      "field_name inconnu pour ce service",
    );

    // Aucun des trois refus n'a touché la clé stockée.
    assert.equal(getCredentialValue("bibi", "slack", "bot_token"), "xoxb-a-conserver");
  });
});

test("la révocation d'un champ nommé ne touche que ce champ", async () => {
  upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "post",
    install_status: "ready",
  });
  storeCredential({ user_id: "bibi", service_name: "slack", field_name: "bot_token", value: "xoxb-cible" });
  storeCredential({ user_id: "bibi", service_name: "telegram", field_name: "bot_token", value: "tg-intact" });

  await withApp(async (app) => {
    const revoked = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "slack", field_name: "bot_token" },
    });
    assert.equal(revoked.statusCode, 200);
    assert.equal((revoked.json() as { deleted?: number }).deleted, 1);
    assert.equal(getCredentialValue("bibi", "slack", "bot_token"), null);
    // Un autre service n'est jamais emporté par la révocation ciblée.
    assert.equal(getCredentialValue("bibi", "telegram", "bot_token"), "tg-intact");
    // Le service perd sa promotion READY : plus rien ne prouve qu'il est appelable.
    assert.equal(getEntry("slack.post_message")?.install_status, "pending");

    // Sans champ nommé, tous les champs déclarés du service sont visés — ici
    // déjà révoqués : l'opération est idempotente et ne compte rien en trop.
    const all = await app.inject({
      method: "DELETE",
      url: "/api/tools/credentials",
      payload: { service_name: "slack" },
    });
    assert.equal(all.statusCode, 200);
    assert.equal((all.json() as { deleted?: number }).deleted, 0);
    assert.equal(getCredentialValue("bibi", "telegram", "bot_token"), "tg-intact");
  });
});

test("une sonde live qui échoue sans motif est rapportée comme échec de connexion", async () => {
  upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "post",
    install_status: "ready",
  });
  storeCredential({ user_id: "bibi", service_name: "slack", field_name: "bot_token", value: "xoxb-lab" });

  const previousFetch = globalThis.fetch;
  try {
    // Réponse Slack négative SANS champ `error` : aucun motif n'est fourni.
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

    await withApp(async (app) => {
      const res = await app.inject({ method: "POST", url: "/api/tools/test/slack" });
      assert.equal(res.statusCode, 400);
      const body = res.json() as { ok: boolean; verified?: boolean; detail?: string };
      assert.equal(body.ok, false);
      assert.equal(body.verified, false);
      // Pas de motif inventé, mais pas de silence non plus.
      assert.equal(body.detail, "échec de connexion");
    });
    const honesty = getServiceHonesty("bibi", "slack");
    assert.equal(honesty.verified, false);
    assert.equal(honesty.adapter_error, "échec de connexion");
    assert.equal(getEntry("slack.post_message")?.install_status, "pending");
  } finally {
    globalThis.fetch = previousFetch;
  }
});
