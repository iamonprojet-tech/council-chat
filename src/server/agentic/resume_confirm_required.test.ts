// Reprise d'une boucle agentique mise en pause : une approbation sans preuve
// consommable ne doit jamais dispatcher l'outil en tête de queue.
//
// Aucun fournisseur n'est appelé : le driver de test échoue si la boucle
// tentait un tour modèle, ce qui prouve que le refus est bien antérieur.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-resume-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_GATEWAY_KEY = "a".repeat(64);

const { resumeAgenticLoop } = await import(
  "./loop.ts"
);

after(() => rmSync(TMP, { recursive: true, force: true }));

type Driver = Parameters<typeof resumeAgenticLoop>[0]["driver"];

/** Driver qui prouve, en échouant, qu'aucun tour modèle n'a été tenté. */
const refusingDriver = {
  model: "mock-driver",
  async complete(): Promise<never> {
    throw new Error("le driver ne doit pas être appelé");
  },
} as unknown as Driver;

const PENDING = {
  queue: [{ id: "call_1", name: "fs_write_file", arguments: "{}" }],
  iteration: 1,
  total_tool_calls: 1,
  cost_usd: 0,
};

describe("resumeAgenticLoop — approbation sans confirmation", () => {
  it("refuse une reprise « approuvée » qui ne porte aucun confirm_id", async () => {
    let dispatched = false;
    const res = await resumeAgenticLoop({
      user_id: "bibi",
      conversation_id: "agentic:resume-sans-confirm",
      driver: refusingDriver,
      messages: [{ role: "user", content: "supprime la ressource" }],
      pending: PENDING,
      headDecision: "approved",
      // confirm_id volontairement absent : la route ne peut pas prouver
      // qu'une décision humaine a été prise pour CE checkpoint.
      dispatch: async () => {
        dispatched = true;
        return { ok: true, data: {} };
      },
    });
    assert.equal(res.status, "error");
    assert.match(String(res.error), /confirm_id requis pour la reprise approuvée/);
    // L'outil en tête de queue n'a jamais été exécuté.
    assert.equal(dispatched, false);
  });

  it("refuse une reprise dont la confirmation n'est pas consommable", async () => {
    let dispatched = false;
    const res = await resumeAgenticLoop({
      user_id: "bibi",
      conversation_id: "agentic:resume-confirm-inconnu",
      driver: refusingDriver,
      messages: [{ role: "user", content: "supprime la ressource" }],
      pending: PENDING,
      headDecision: "approved",
      // Identifiant jamais émis par la state-machine : rien à consommer.
      confirm_id: "00000000-0000-4000-8000-000000000000",
      dispatch: async () => {
        dispatched = true;
        return { ok: true, data: {} };
      },
    });
    assert.equal(res.status, "error");
    assert.ok(String(res.error).length > 0);
    assert.equal(dispatched, false);
  });
});
