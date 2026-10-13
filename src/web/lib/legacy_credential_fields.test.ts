import assert from "node:assert/strict";
import { test } from "node:test";

import { isLegacyFieldRequired, legacyCredentialFields, serverManagedServiceNote } from "./legacy_credential_fields.ts";

test("Slack / Telegram / Pennylane : champs réels, jamais api_key générique", () => {
  assert.deepEqual(
    legacyCredentialFields("slack").map((f) => f.name),
    ["bot_token"],
  );
  assert.deepEqual(
    legacyCredentialFields("telegram").map((f) => f.name),
    ["bot_token", "default_chat_id"],
  );
  assert.deepEqual(
    legacyCredentialFields("pennylane").map((f) => f.name),
    ["api_token"],
  );
  for (const id of ["slack", "telegram", "pennylane"]) {
    assert.equal(
      legacyCredentialFields(id).some((f) => f.name === "api_key"),
      false,
    );
  }
  assert.deepEqual(legacyCredentialFields("tavily"), []);
});

test("les adapters à configuration serveur ne demandent jamais une fausse api_key", () => {
  for (const id of ["github", "gmail", "boby_local", "tavily", "perplexity", "e2b_sandbox", "filesystem"]) {
    assert.deepEqual(legacyCredentialFields(id), []);
    assert.ok(serverManagedServiceNote(id));
  }
  assert.match(String(serverManagedServiceNote("github")), /COMPOSIO_GITHUB_MCP_URL/);
  assert.match(String(serverManagedServiceNote("gmail")), /COMPOSIO_GMAIL_MCP_URL/);
  assert.match(String(serverManagedServiceNote("boby_local")), /BOBY_LOCAL_VLLM_URL/);
  assert.equal(serverManagedServiceNote("slack"), null);
});

test("Telegram : default_chat_id optionnel, seul bot_token est requis", () => {
  const fields = legacyCredentialFields("telegram");
  const token = fields.find((f) => f.name === "bot_token");
  const chat = fields.find((f) => f.name === "default_chat_id");
  assert.equal(token ? isLegacyFieldRequired(token) : false, true);
  assert.equal(chat ? isLegacyFieldRequired(chat) : true, false);
  assert.equal(legacyCredentialFields("slack").every(isLegacyFieldRequired), true);
  assert.equal(legacyCredentialFields("pennylane").every(isLegacyFieldRequired), true);
});
