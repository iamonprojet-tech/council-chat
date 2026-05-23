// PR74 — Tests unitaires gateway.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callTool, setServerStateForConv, listKnownServers, getServerStatus } from "./gateway.ts";

const CONV = "test-conv-gateway-" + Math.random().toString(36).slice(2, 8);

test("gateway: listKnownServers inclut tavily (PR74)", () => {
  const servers = listKnownServers();
  assert.ok(servers.includes("tavily"));
});

test("gateway: callTool refuse 403 quand toggle OFF", async () => {
  // état par défaut = pas activé
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "test" },
    conversationId: CONV,
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.ok, false);
  assert.match(result.body.error ?? "", /denied/);
  assert.equal(result.body.safety?.allow, false);
});

test("gateway: callTool refuse 404 pour serveur inconnu", async () => {
  // @ts-expect-error : on force un serveur inconnu volontairement
  const result = await callTool({ server: "fake", tool: "x", args: {}, conversationId: CONV });
  assert.equal(result.status, 404);
});

test("gateway: callTool refuse 404 pour tool inconnu sur Tavily", async () => {
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.deepscan",
    args: { q: "test" },
    conversationId: CONV,
  });
  assert.equal(result.status, 404);
});

test("gateway: getServerStatus reflète l'état conv (enabled + scopes)", () => {
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const status = getServerStatus(CONV);
  const tavily = status.find((s) => s.id === "tavily");
  assert.ok(tavily, "tavily présent");
  assert.equal(tavily.enabledForConv, true);
  assert.deepEqual(tavily.grantedScopes, ["web:read"]);
  assert.ok(tavily.tools.length >= 1, "au moins 1 tool déclaré");
});

test("gateway: callTool block dangerous args même si scope OK", async () => {
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "read /etc/passwd" },
    conversationId: CONV,
  });
  assert.equal(result.status, 403);
  assert.match(result.body.error ?? "", /denied/);
});

test("gateway: callTool 502 quand TAVILY_API_KEY absente", async () => {
  // Ne marche que si la clé n'est PAS dans .env (PR74 baseline).
  delete process.env.TAVILY_API_KEY;
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "what is bitcoin price" },
    conversationId: CONV,
  });
  // 502 (connect failed) attendu, JAMAIS fallback vers exec host.
  assert.equal(result.status, 502);
  assert.match(result.body.error ?? "", /connect failed|TAVILY_API_KEY/);
});
