import assert from "node:assert/strict";
import test from "node:test";
import { errorMessage } from "./api_error.ts";

test("errorMessage conserve le message d'une Error", () => {
  assert.equal(errorMessage(new Error("panne réseau")), "panne réseau");
});

test("errorMessage rend aussi un rejet non-Error lisible", () => {
  assert.equal(errorMessage("refus brut"), "refus brut");
});

test("friendlyServiceError masque le JSON brut et la session MCP", async () => {
  const { friendlyServiceError } = await import("./api_error.ts");
  assert.match(friendlyServiceError('Ajout: {"jsonrpc":"2.0","error":{"message":"Mcp-Session-Id header is required"}}'), /mode de dialogue/);
  assert.match(friendlyServiceError('502 {"jsonrpc":"2.0"}'), /inattendue/);
  assert.equal(friendlyServiceError("adresse refusée"), "adresse refusée");
});
