// Audit UI 2026-08-10, P1 #12 — les runs agentiques lancés DEPUIS LE CHAT
// mouraient en « plafond itérations » : tavily, perplexity et les serveurs MCP
// externes étaient tous refusés par le gate gateway avec « server not enabled
// for conversation ». `/api/agentic/run` activait bien les serveurs pour sa
// conversation ; le chemin `runAgenticDirectTurn` ne le faisait pas.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-glue-enable-")), "test.sqlite");

const { runAgenticDirectTurn } = await import("./orchestrator_glue.ts");
const { getServerStatus } = await import("../mcp/gateway/gateway.ts");
const { createConversation } = await import("../db.ts");

/** Driver minimal : répond du texte, n'appelle aucun outil. */
const stubDriver = {
  model: "stub-model",
  complete: async () => ({ content: "réponse", tool_calls: [] }),
} as unknown as Parameters<typeof runAgenticDirectTurn>[2]["driver"];

test("un tour agentique lancé depuis le chat active les serveurs d'outils", async () => {
  const conv = createConversation("glue-enable", "agentique", null);
  assert.equal(
    getServerStatus(conv.id).every((s) => !s.enabledForConv),
    true,
    "précondition : aucun serveur activé pour cette conversation",
  );

  await runAgenticDirectTurn({ conversationId: conv.id, text: "cherche sur le web" }, () => {}, {
    driver: stubDriver,
    maxIterations: 1,
  });

  const status = getServerStatus(conv.id);
  const tavily = status.find((s) => s.id === "tavily");
  assert.ok(tavily, "tavily doit être connu du gateway");
  assert.equal(tavily.enabledForConv, true, "tavily doit être activé pour la conversation");
  assert.ok(tavily.grantedScopes.includes("web:search"), "web:search doit être accordé");
});

test("les serveurs exec / navigateur ne sont JAMAIS auto-activés", async () => {
  const conv = createConversation("glue-enable-excl", "agentique", null);

  await runAgenticDirectTurn({ conversationId: conv.id, text: "peu importe" }, () => {}, {
    driver: stubDriver,
    maxIterations: 1,
  });

  const status = getServerStatus(conv.id);
  for (const excluded of ["e2b", "e2b_sandbox", "browser_agent"]) {
    const s = status.find((x) => x.id === excluded);
    if (s) {
      assert.equal(s.enabledForConv, false, `${excluded} ne doit pas être auto-activé`);
    }
  }
});

test("le dry-run (dispatch mocké) n'active aucun serveur", async () => {
  const conv = createConversation("glue-enable-dry", "agentique", null);

  await runAgenticDirectTurn({ conversationId: conv.id, text: "dry" }, () => {}, {
    driver: stubDriver,
    maxIterations: 1,
    dispatch: async () => ({ ok: true, data: { mock: true } }),
  });

  assert.equal(
    getServerStatus(conv.id).every((s) => !s.enabledForConv),
    true,
    "un dry-run ne doit accorder aucune capacité réelle",
  );
});
