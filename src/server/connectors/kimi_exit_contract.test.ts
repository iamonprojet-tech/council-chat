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
