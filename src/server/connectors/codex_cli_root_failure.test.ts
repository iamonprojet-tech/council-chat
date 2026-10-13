// Frontière de vérité du connecteur Codex CLI : le message d'échec peut être
// annoncé à la RACINE de l'événement JSONL (et pas seulement dans `error`).
// Sans cette lecture, un échec d'authentification passerait pour un succès
// muet et l'appelant rendrait une réponse vide au chat.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { extractCodexFailure } from "./codex-cli.ts";

describe("Codex CLI — message d'échec porté à la racine de l'événement", () => {
  it("détecte l'authentification refusée annoncée hors du champ error", () => {
    const racine = JSON.stringify({ type: "turn.failed", message: "401 Unauthorized" });
    assert.match(String(extractCodexFailure(racine)), /pas authentifié/i);
    // Le texte brut du provider ne doit jamais devenir le message produit.
    assert.doesNotMatch(String(extractCodexFailure(racine)), /401|Unauthorized/);
  });

  it("reste générique quand l'événement ne porte aucun message exploitable", () => {
    // Contre-épreuve du même chemin : champ `message` absent (donc non-string),
    // aucune trace d'authentification → échec générique, jamais null.
    const sansMessage = JSON.stringify({ type: "turn.failed", error: { code: 500 } });
    assert.equal(
      extractCodexFailure(sansMessage),
      "Codex n'a pas pu répondre. Reteste le connecteur dans Réglages.",
    );
    // Et un événement `message` non-string ne doit pas être lu comme du texte.
    const messageObjet = JSON.stringify({ type: "turn.failed", message: { code: 401 } });
    assert.equal(
      extractCodexFailure(messageObjet),
      "Codex n'a pas pu répondre. Reteste le connecteur dans Réglages.",
    );
  });
});
