import assert from "node:assert/strict";
import test from "node:test";

import { assertKimiCommandSucceeded } from "./kimi-cli.ts";

test("Kimi refuse une réponse partielle suivie d'un code de sortie non nul", () => {
  assert.throws(
    () => assertKimiCommandSucceeded({ code: 1, stdout: "BOBY_HEALTH_OK", stderr: "" }),
    /code 1/u,
  );
});

test("Kimi accepte seulement une commande terminée avec succès", () => {
  assert.doesNotThrow(() =>
    assertKimiCommandSucceeded({ code: 0, stdout: "BOBY_HEALTH_OK", stderr: "" }),
  );
});

test("Kimi déconnecté : l'utilisateur reçoit la commande de connexion, pas « code 1 »", async () => {
  const { explainConnectorError } = await import("./user_messages.ts");
  // Sorties réelles de kimi 0.29.1 (29 novembre 2026), compte non connecté.
  for (const stderr of [
    'error: failed to run prompt: auth.login_required: OAuth provider "managed:kimi-code" requires login before it can be used.',
    "error: failed to run prompt: provider managed:kimi-code has no credential configured",
  ]) {
    let caught: unknown;
    try { assertKimiCommandSucceeded({ code: 1, stdout: "", stderr }); } catch (e) { caught = e; }
    const shown = explainConnectorError({ id: "kimi", displayName: "Kimi", kind: "cli" }, caught);
    assert.match(shown, /n'est pas connecté à votre compte/u);
    assert.match(shown, /kimi login/u);
  }
});
