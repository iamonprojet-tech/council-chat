// Audit sécu 31-mai — scrubbedEnv doit retirer TOUTES les creds applicatives
// de l'env des sous-processus (terminal/pod/classroom), pas seulement une liste
// figée. Régression : COMPOSIO_API_KEY (pilote Gmail/GitHub) fuyait dans le
// terminal pty interactif (`echo $COMPOSIO_API_KEY`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { scrubbedEnv, isSecretEnvKey } from "./env_scrub.ts";

test("isSecretEnvKey reconnaît les creds par liste et par motif", () => {
  // Liste explicite (creds de boot qui fuyaient).
  assert.ok(isSecretEnvKey("COMPOSIO_API_KEY"));
  // Master key AES/HMAC — aucun suffixe du motif ne la capte (audit 2026-06-15, F10).
  assert.ok(isSecretEnvKey("BOBY_GATEWAY_KEY"));
  assert.ok(isSecretEnvKey("OPENROUTER_API_KEY"));
  assert.ok(isSecretEnvKey("TELEGRAM_BOT_TOKEN"));
  assert.ok(isSecretEnvKey("COMPOSIO_GMAIL_MCP_URL"));
  // Motif (auto-maintenu — clés futures jamais ajoutées à la liste).
  assert.ok(isSecretEnvKey("SOME_NEW_API_KEY"));
  assert.ok(isSecretEnvKey("FOO_SECRET"));
  assert.ok(isSecretEnvKey("BAR_TOKEN"));
  assert.ok(isSecretEnvKey("GITHUB_OAUTH_CLIENT_SECRET"));
  assert.ok(isSecretEnvKey("X_PRIVATE_KEY"));
  // Bénin → conservé.
  assert.equal(isSecretEnvKey("PATH"), false);
  assert.equal(isSecretEnvKey("HOME"), false);
  assert.equal(isSecretEnvKey("COMPOSIO_GMAIL_USER_ID"), false);
  assert.equal(isSecretEnvKey("TERM"), false);
});

test("scrubbedEnv retire les creds et garde le bénin", () => {
  process.env.COMPOSIO_API_KEY = "secret-composio";
  process.env.OPENROUTER_API_KEY = "secret-or";
  process.env.MY_FUTURE_TOKEN = "secret-future";
  process.env.BOBY_BENIGN_CONFIG = "garde-moi";

  const env = scrubbedEnv();

  assert.equal(env.COMPOSIO_API_KEY, undefined, "COMPOSIO_API_KEY scrubbé");
  assert.equal(env.OPENROUTER_API_KEY, undefined, "OPENROUTER_API_KEY scrubbé");
  assert.equal(env.MY_FUTURE_TOKEN, undefined, "clé future (motif) scrubbée");
  assert.equal(env.BOBY_BENIGN_CONFIG, "garde-moi", "var bénigne conservée");
  assert.ok(env.PATH, "PATH conservé");

  delete process.env.COMPOSIO_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.MY_FUTURE_TOKEN;
  delete process.env.BOBY_BENIGN_CONFIG;
});

test("extra override survit au scrub (injection légitime explicite)", () => {
  process.env.ANTHROPIC_API_KEY = "from-env-should-be-scrubbed";
  const env = scrubbedEnv({ ANTHROPIC_API_KEY: "explicitement-injectée" });
  assert.equal(env.ANTHROPIC_API_KEY, "explicitement-injectée");
  delete process.env.ANTHROPIC_API_KEY;
});
