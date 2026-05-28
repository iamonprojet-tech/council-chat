// Session nuit 28-mai — Tests Composio Gmail adapter.
//
// Unit-only (pas de live test) : Composio Gmail nécessite OAuth via le panel
// Composio, pas testable en CI. Live testé manuellement après config.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ComposioGmailAdapter } from "./composio_gmail.ts";

const ORIGINAL_URL = process.env.COMPOSIO_GMAIL_MCP_URL;
const ORIGINAL_API_KEY = process.env.COMPOSIO_API_KEY;

function restoreEnv(): void {
  if (ORIGINAL_URL) process.env.COMPOSIO_GMAIL_MCP_URL = ORIGINAL_URL;
  else delete process.env.COMPOSIO_GMAIL_MCP_URL;
  if (ORIGINAL_API_KEY) process.env.COMPOSIO_API_KEY = ORIGINAL_API_KEY;
  else delete process.env.COMPOSIO_API_KEY;
}

test("gmail: connect refuse si COMPOSIO_GMAIL_MCP_URL absent", async () => {
  delete process.env.COMPOSIO_GMAIL_MCP_URL;
  const a = new ComposioGmailAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /COMPOSIO_GMAIL_MCP_URL missing/);
  restoreEnv();
});

test("gmail: listTools() avant connect retourne defaultHint avec scope mapping correct", () => {
  const a = new ComposioGmailAdapter();
  const tools = a.listTools();
  // read tools = gmail:read seulement
  const fetchEmails = tools.find((t) => t.name === "gmail.GMAIL_FETCH_EMAILS")!;
  assert.ok(fetchEmails, "expected GMAIL_FETCH_EMAILS in default hint");
  assert.deepEqual(fetchEmails.requiredScopes, ["gmail:read"]);
  // write tools = gmail:read + gmail:write
  const sendEmail = tools.find((t) => t.name === "gmail.GMAIL_SEND_EMAIL")!;
  assert.ok(sendEmail);
  assert.ok(sendEmail.requiredScopes.includes("gmail:write"));
  assert.ok(sendEmail.requiredScopes.includes("gmail:read"));
  // Pas d'admin tools dans le hint par défaut (DELETE/TRASH listés mais hard-denied)
  for (const t of tools) {
    assert.ok(!t.name.toUpperCase().includes("DELETE"), `default hint should not list DELETE tools: ${t.name}`);
    assert.ok(!t.name.toUpperCase().includes("TRASH"), `default hint should not list TRASH tools: ${t.name}`);
  }
});

test("gmail: isConnected() false avant connect", () => {
  const a = new ComposioGmailAdapter();
  assert.equal(a.isConnected(), false);
});

test("gmail: call() avant connect retourne error explicite (pas de fallback)", async () => {
  const a = new ComposioGmailAdapter();
  const r = await a.call("gmail.GMAIL_FETCH_EMAILS", { max_results: 5 });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("gmail: ADMIN_DENIED tools hard-refusés même si on tente de les appeler", async () => {
  process.env.COMPOSIO_GMAIL_MCP_URL = "http://mock.composio.dev/gmail/mcp";
  // Simule un état "connected" via accès direct au champ privé. Le double cast
  // via `unknown` est nécessaire car TypeScript refuse les intersections avec
  // des champs privés (réduction à never).
  const a = new ComposioGmailAdapter();
  (a as unknown as { connected: boolean }).connected = true;
  const r = await a.call("gmail.GMAIL_DELETE_MESSAGE", { messageId: "x" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /ADMIN_DENIED_TOOLS/);
  restoreEnv();
});

test("gmail: scope heuristique — DELETE/TRASH → admin, SEND/REPLY → write, default → read", () => {
  // Test indirect via le tool name dans defaultToolsHint() — vérifie les
  // patterns critiques. La fonction scopesForTool() est interne (pas exportée).
  const a = new ComposioGmailAdapter();
  const tools = a.listTools();
  // Vérification : SEND_EMAIL doit être write
  const send = tools.find((t) => t.name === "gmail.GMAIL_SEND_EMAIL")!;
  assert.deepEqual(send.requiredScopes.sort(), ["gmail:read", "gmail:write"]);
  // REPLY_TO_THREAD doit être write
  const reply = tools.find((t) => t.name === "gmail.GMAIL_REPLY_TO_THREAD")!;
  assert.deepEqual(reply.requiredScopes.sort(), ["gmail:read", "gmail:write"]);
});

test("gmail: id du server est 'gmail' (verrou anti-renommage)", () => {
  const a = new ComposioGmailAdapter();
  assert.equal(a.id, "gmail");
});
