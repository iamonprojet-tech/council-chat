// Vérifie que enableAgenticToolServers() active bien les serveurs d'outils +
// accorde les scopes lecture pour la conv d'un run agentique (fix : sans ça,
// safetyVerdict refusait tous les appels d'outils "server not enabled").

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-agentic-enable-")), "test.sqlite");

const { enableAgenticToolServers } = await import("./routes.ts");
const { getServerStatus } = await import("../mcp/gateway/gateway.ts");

test("enableAgenticToolServers active les serveurs + accorde les scopes lecture", () => {
  const conv = "agentic:enable-test";
  // Avant : rien d'activé.
  assert.equal(getServerStatus(conv).every((s) => !s.enabledForConv), true);

  enableAgenticToolServers(conv);

  const status = getServerStatus(conv);
  const tavily = status.find((s) => s.id === "tavily");
  assert.ok(tavily, "tavily doit être dans le statut");
  assert.equal(tavily.enabledForConv, true, "tavily doit être activé pour la conv");
  assert.ok(tavily.grantedScopes.includes("web:read"), "web:read doit être accordé");
  // fs:write confiné au workspace per-conv est accordé...
  const fs = status.find((s) => s.id === "filesystem");
  assert.ok(fs?.grantedScopes.includes("fs:write"), "fs:write accordé (sandbox per-conv)");
  // ...mais PAS les écritures externes (défaut sûr).
  assert.equal(tavily.grantedScopes.includes("gh:write"), false, "gh:write NE doit PAS être accordé");
  // Serveurs exec/navigateur JAMAIS auto-activés (cross-review grok).
  for (const excluded of ["e2b", "e2b_sandbox", "browser_agent"]) {
    const s = status.find((x) => x.id === excluded);
    if (s) assert.equal(s.enabledForConv, false, `${excluded} NE doit PAS être auto-activé`);
  }
});
