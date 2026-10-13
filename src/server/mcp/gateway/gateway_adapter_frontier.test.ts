// Frontières côté adaptateurs built-in : rétrogradation d'un serveur qui se
// déconnecte pendant l'appel, état « callable » exigeant une preuve registry,
// sonde Browserbase exigeant DEUX identifiants, et refus d'un endpoint local
// absent alors que l'adaptateur se croit connecté.
import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  callTool,
  getAdapter,
  getServerStatus,
  setServerStateForConv,
} from "./gateway.ts";
import { bootstrapServerPolicy } from "./bootstrap.ts";
import { BobyLocalAdapter } from "./adapters/boby_local.ts";
import {
  _resetForTest,
  getEntry,
  upsertEntry,
} from "./tools_registry.ts";
import type { McpServerId } from "./types.ts";

const CONV = "conv-adapter-frontier";

/**
 * L'état interne de l'adaptateur boby_local est posé directement : la
 * combinaison visée (« connecté » alors que l'endpoint validé a disparu) est
 * précisément celle qu'aucune transition publique ne produit — c'est l'invariant
 * défensif qu'on veut voir tenir, pas une transition qu'on simule.
 */
type BobyLocalState = { connected: boolean; baseUrl: string | null; verifiedModel: string | null };

beforeEach(() => {
  _resetForTest();
});

test("un adaptateur qui se déconnecte pendant l'appel rétrograde son serveur", async () => {
  upsertEntry({
    tool_id: "boby_local.chat",
    server_id: "boby_local",
    description: "chat local",
    install_status: "ready",
    required_scopes: ["llm:local"],
  });
  setServerStateForConv(CONV, "boby_local" as McpServerId, {
    enabled: true,
    grantedScopes: ["llm:local"],
  });
  const adapter = getAdapter("boby_local" as McpServerId) as unknown as BobyLocalState;
  assert.ok(adapter, "adaptateur boby_local absent du registre built-in");
  adapter.connected = true;
  adapter.verifiedModel = "boby-code";
  // Endpoint interne : la revalidation SSRF le refuse AVANT tout effet réseau.
  adapter.baseUrl = "https://10.0.0.1";

  const result = await callTool({
    server: "boby_local" as McpServerId,
    tool: "boby_local.chat",
    args: { prompt: "bonjour", model: "boby-code" },
    conversationId: CONV,
  });
  assert.equal(result.status, 502);
  assert.equal((result.body as { ok: boolean }).ok, false);
  assert.match(String((result.body as { error?: string }).error), /boby_local fetch failed/);
  // L'adaptateur s'est déclaré déconnecté : le registry doit cesser de le
  // présenter comme prêt, sinon l'UI garderait un « callable » périmé.
  assert.equal(adapter.connected, false);
  assert.equal(getEntry("boby_local.chat")?.install_status, "pending");
});

test("« callable » exige à la fois un adaptateur connecté et un outil READY", async () => {
  const adapter = getAdapter("boby_local" as McpServerId) as unknown as BobyLocalState;
  adapter.connected = true;
  adapter.baseUrl = "https://10.0.0.1";
  adapter.verifiedModel = "boby-code";
  try {
    // 1. Connecté mais aucun outil promu READY : rien n'est appelable.
    const cold = getServerStatus(CONV).find((s) => s.id === "boby_local");
    assert.equal(cold?.connected, false);
    assert.equal(cold?.call_state, "NOT_SUPPORTED");

    // 2. Le registry promeut l'outil : l'état devient callable.
    upsertEntry({
      tool_id: "boby_local.chat",
      server_id: "boby_local",
      description: "chat local",
      install_status: "ready",
      required_scopes: ["llm:local"],
    });
    const warm = getServerStatus(CONV).find((s) => s.id === "boby_local");
    assert.equal(warm?.connected, true);
    assert.equal(warm?.call_state, "callable");
    assert.deepEqual(warm?.tools.map((t) => t.name), ["boby_local.chat"]);

    // 3. Un serveur dont l'adaptateur n'est pas connecté reste NOT_SUPPORTED
    //    même si le registry contient des outils READY.
    upsertEntry({
      tool_id: "tavily.search",
      server_id: "tavily",
      description: "recherche",
      install_status: "ready",
    });
    const other = getServerStatus(CONV).find((s) => s.id === "tavily");
    assert.equal(other?.call_state, "NOT_SUPPORTED");
  } finally {
    adapter.connected = false;
    adapter.baseUrl = null;
    adapter.verifiedModel = null;
  }
});

test("browser_agent n'est sondé que si les DEUX identifiants Browserbase existent", () => {
  const savedKey = process.env.BROWSERBASE_API_KEY;
  const savedProject = process.env.BROWSERBASE_PROJECT_ID;
  try {
    delete process.env.BROWSERBASE_API_KEY;
    delete process.env.BROWSERBASE_PROJECT_ID;
    assert.equal(bootstrapServerPolicy("browser_agent" as McpServerId).shouldAttemptConnect, false);

    // Clé seule : le projet manque, la sonde reste interdite.
    process.env.BROWSERBASE_API_KEY = "bb-lab";
    assert.equal(bootstrapServerPolicy("browser_agent" as McpServerId).shouldAttemptConnect, false);

    process.env.BROWSERBASE_PROJECT_ID = "proj-lab";
    assert.equal(bootstrapServerPolicy("browser_agent" as McpServerId).shouldAttemptConnect, true);
  } finally {
    if (savedKey === undefined) delete process.env.BROWSERBASE_API_KEY;
    else process.env.BROWSERBASE_API_KEY = savedKey;
    if (savedProject === undefined) delete process.env.BROWSERBASE_PROJECT_ID;
    else process.env.BROWSERBASE_PROJECT_ID = savedProject;
  }
});

test("boby_local refuse d'appeler un endpoint absent et cesse de se dire connecté", async () => {
  const adapter = new BobyLocalAdapter();
  const state = adapter as unknown as BobyLocalState;
  // Combinaison impossible par transition publique : « connecté » sans endpoint
  // validé. La garde doit fermer, pas improviser une URL.
  state.connected = true;
  state.verifiedModel = "boby-code";
  state.baseUrl = null;

  const result = await adapter.call("boby_local.chat", { prompt: "bonjour", model: "boby-code" });
  assert.deepEqual(result, { ok: false, error: "boby_local endpoint absent" });
  // La connexion est révoquée : aucun appel suivant ne repart de cet état.
  assert.equal(adapter.isConnected(), false);
  const again = await adapter.call("boby_local.chat", { prompt: "bonjour" });
  assert.deepEqual(again, { ok: false, error: "boby_local adapter not connected" });
});
