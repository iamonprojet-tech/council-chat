// Régression campagne UI 2026-09-02 — contrat client + parcours visible de
// restauration, sans aucun appel de lecture des messages.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import type { Conversation } from "./types.ts";

type FetchCall = { url: string; method?: string; body?: string };

async function captureFetch(run: (api: typeof import("./api.ts").api) => Promise<void>): Promise<FetchCall[]> {
  const calls: FetchCall[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
    return new Response(JSON.stringify({ conversations: [], ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    await run(api);
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

test("le client liste séparément active/archived puis restaure via archived=false", async () => {
  const calls = await captureFetch(async (api) => {
    await api.listConversations("active");
    await api.listConversations("archived");
    await api.archiveConversation("conv-archivée", false);
  });

  assert.deepEqual(calls, [
    { url: "/api/conversations?scope=active", method: undefined, body: undefined },
    { url: "/api/conversations?scope=archived", method: undefined, body: undefined },
    {
      url: "/api/conversations/conv-archiv%C3%A9e/archive",
      method: "POST",
      body: JSON.stringify({ archived: false }),
    },
  ]);
  assert.ok(calls.every((call) => call.method !== "DELETE"));
  assert.ok(calls.every((call) => !/\/api\/conversations\/[^/]+$/.test(call.url)));
});

test("ClaudeShell expose la vue Archives et l'action Restaurer", () => {
  const source = readFileSync(
    join(process.cwd(), "src/web/components/claude/ClaudeShell.tsx"),
    "utf8",
  );
  assert.match(source, />Archives(?:\s|\{|<)/);
  assert.match(source, /Restaurer/);
  assert.match(source, /onRestoreConversation/);
});

test("le type Conversation expose la date d'archivage renvoyée par le serveur", () => {
  const conversation: Conversation = {
    id: "c1",
    title: "Archivée",
    mode: "direct",
    context_path: null,
    project_id: null,
    created_at: "2026-09-02T00:00:00.000Z",
    updated_at: "2026-09-02T00:00:00.000Z",
    archived_at: "2026-09-02T00:00:00.000Z",
  };
  assert.ok(conversation.archived_at);
});
