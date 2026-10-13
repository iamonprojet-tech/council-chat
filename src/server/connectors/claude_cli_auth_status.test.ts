// Détection : Claude installé mais déconnecté doit être vu AVANT l'envoi.
// `claude auth status` (doc CLI officielle ; essai local 2.1.296) sort en code 0
// avec `"loggedIn": true`, en code 1 avec `"loggedIn": false`. Faux CLI, aucun
// vrai `claude`.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-claude-auth-"));
const FAKE = join(TMP, "fake-claude.sh");
writeFileSync(
  FAKE,
  [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo "2.1.296 (Claude Code)"; exit 0; fi',
    'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then',
    '  case "$CLAUDE_FAKE_AUTH" in',
    "    in) echo '{\"loggedIn\": true}'; exit 0;;",
    "    out) echo '{\"loggedIn\": false}'; exit 1;;",
    '    token) if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo \'{"loggedIn": true, "authMethod": "oauth_token"}\'; exit 0; fi; echo \'{"loggedIn": false}\'; exit 1;;',
    "    *) echo 'error: unknown command'; exit 2;;",
    "  esac",
    "fi",
    "exit 3",
    "",
  ].join("\n"),
);
chmodSync(FAKE, 0o755);
process.env.CLAUDE_CLI = FAKE;

const { ClaudeCliConnector } = await import("./claude-cli.ts");

after(() => rmSync(TMP, { recursive: true, force: true }));

test("Claude connecté : disponible et authentifié", async () => {
  process.env.CLAUDE_FAKE_AUTH = "in";
  const h = await new ClaudeCliConnector().healthCheck();
  assert.equal(h.ok, true);
  assert.equal(h.authenticated, true);
});

test("Claude déconnecté : à reconnecter, avec la commande à lancer", async () => {
  process.env.CLAUDE_FAKE_AUTH = "out";
  const h = await new ClaudeCliConnector().healthCheck();
  assert.equal(h.ok, false);
  assert.equal(h.available, true);
  assert.equal(h.authenticated, false);
  assert.equal(h.needsLogin, true);
  assert.match(h.detail, /`claude auth login`/);
});

test("statut illisible (ancien CLI) : connexion non vérifiée, pas déclarée perdue", async () => {
  process.env.CLAUDE_FAKE_AUTH = "inconnu";
  const h = await new ClaudeCliConnector().healthCheck();
  assert.equal(h.ok, true);
  assert.equal(h.needsLogin, undefined);
});

test("jeton `CLAUDE_CODE_OAUTH_TOKEN` : transmis à `claude auth status`, donc connecté", async () => {
  // Doc officielle (code.claude.com/docs/en/cli-reference, lue le 13/10/2026) :
  // `authMethod` vaut aussi `oauth_token` ou `api_key_helper` ; vérifié en local
  // (claude 2.1.296) : jeton d'environnement et `apiKeyHelper` sortent en code 0.
  process.env.CLAUDE_FAKE_AUTH = "token";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "jeton-factice";
  try {
    const h = await new ClaudeCliConnector().healthCheck();
    assert.equal(h.ok, true);
    assert.equal(h.authenticated, true);
  } finally {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  }
});
