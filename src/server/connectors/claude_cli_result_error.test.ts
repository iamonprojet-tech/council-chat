// Claude déconnecté : `claude -p` (2.1.296, essai local sur dossier de config
// vide) émet `{"type":"result","is_error":true,"result":"Not logged in · Please
// run /login"}`. La cause doit survivre jusqu'à la santé (needsLogin) au lieu
// de devenir « échec fournisseur non catégorisé ».
import assert from "node:assert/strict";
import { test } from "node:test";

import { claudeResultError } from "./claude-cli.ts";
import { failedInference } from "./registry.ts";

const preflight = { ok: true, available: true, authenticated: null, inference_tested: false, failed: false, detail: "" };

test("« Not logged in » de claude devient un refus d'authentification", () => {
  const err = claudeResultError({ result: "Not logged in · Please run /login" });
  const health = failedInference(preflight, err, false);
  assert.equal(health.needsLogin, true);
  assert.equal(health.authenticated, false);
});

test("une autre erreur applicative reste générique, sans texte brut du fournisseur", () => {
  const err = claudeResultError({ result: "API Error: 500 req_abc https://x" });
  assert.equal(err.message, "claude a renvoyé une erreur applicative");
  assert.equal(failedInference(preflight, err, false).needsLogin, undefined);
});
