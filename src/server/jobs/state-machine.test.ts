// Tests pour state-machine.ts — couvre les transitions valides/invalides,
// les terminaux non-sortants, et la cohérence du graphe (chaque état est
// atteignable depuis PENDING via le chemin nominal).

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  JOB_STATES,
  TERMINAL_STATES,
  IllegalTransitionError,
  assertTransition,
  canTransition,
  isJobState,
  isTerminalState,
  nextStatesFor,
  type JobState,
} from "./state-machine.ts";

describe("state-machine — fondations", () => {
  it("expose 22 états (21 actifs + 1 ne sont pas terminaux)", () => {
    // Note: la mémoire parle de "21 états" parce que le décompte historique
    // groupe RETRY_WAIT/DEGRADED_FALLBACK/FROZEN dans le bloc actif. On en
    // a en fait 22 dans JOB_STATES (incluant ROLLED_BACK comme terminal).
    assert.equal(JOB_STATES.length, 22);
    assert.equal(TERMINAL_STATES.size, 3);
  });

  it("DONE / CANCELLED / ROLLED_BACK sont terminaux", () => {
    assert.equal(isTerminalState("DONE"), true);
    assert.equal(isTerminalState("CANCELLED"), true);
    assert.equal(isTerminalState("ROLLED_BACK"), true);
  });

  it("aucun terminal n'a de transition sortante", () => {
    for (const s of TERMINAL_STATES) {
      assert.equal(
        nextStatesFor(s).length,
        0,
        `${s} ne doit avoir aucune transition sortante`,
      );
    }
  });

  it("isJobState reconnaît les états valides et refuse le reste", () => {
    assert.equal(isJobState("PENDING"), true);
    assert.equal(isJobState("DONE"), true);
    assert.equal(isJobState("PENDING_"), false);
    assert.equal(isJobState("pending"), false); // case-sensitive
    assert.equal(isJobState(""), false);
  });
});

describe("state-machine — transitions nominales", () => {
  it("autorise le chemin local jusqu'au reçu approuvé et gelé", () => {
    const path: JobState[] = [
      "PENDING",
      "PARSED",
      "PREFLIGHT_ESTIMATED",
      "PLAN_READY",
      "AWAITING_APPROVAL",
      "ROUTED",
      "WORKTREE_READY",
      "RUNNING",
      "PATCH_READY",
      "CLASSROOM_TESTING",
      "REVIEWING",
      "READY_TO_DEPLOY",
      "AWAITING_DEPLOY_APPROVAL",
      "FROZEN",
    ];
    for (let i = 0; i < path.length - 1; i++) {
      assert.equal(
        canTransition(path[i]!, path[i + 1]!),
        true,
        `${path[i]} → ${path[i + 1]} doit être autorisé`,
      );
    }
  });

  it("interdit toute livraison distante depuis une approval", () => {
    assert.equal(
      canTransition("AWAITING_DEPLOY_APPROVAL", "DEPLOYING"),
      false,
    );
    assert.deepEqual(
      [...nextStatesFor("AWAITING_DEPLOY_APPROVAL")].sort(),
      ["CANCELLED", "FROZEN"],
    );
  });

  it("CANCELLED est accessible depuis tous les états non-terminaux", () => {
    for (const s of JOB_STATES) {
      if (isTerminalState(s)) continue;
      assert.equal(
        canTransition(s, "CANCELLED"),
        true,
        `${s} → CANCELLED doit être autorisé (humain peut tuer un job)`,
      );
    }
  });

  it("FROZEN n'est accessible que depuis les états d'approval/run/review/patch", () => {
    const allowedFromForFrozen: JobState[] = [
      "AWAITING_APPROVAL",
      "RUNNING",
      "REVIEW_FAILED",
      "AWAITING_DEPLOY_APPROVAL",
      // Ajouté le 2026-08-20 : un gel de patch peut échouer de façon structurelle
      // et déterministe (index réel divergeant de la base, cas des worktrees
      // historiques `A boby-task.md`). Sans sortie, le job restait repiqué à
      // chaque tick de 100 ms — la même boucle rapide que celle déjà fermée sur
      // AWAITING_DEPLOY_APPROVAL. La quarantaine lui donne une sortie explicite
      // et réversible.
      "PATCH_READY",
    ];
    for (const s of JOB_STATES) {
      if (isTerminalState(s)) continue;
      const expected = allowedFromForFrozen.includes(s);
      assert.equal(
        canTransition(s, "FROZEN"),
        expected,
        `${s} → FROZEN expected=${expected}`,
      );
    }
  });
});

describe("state-machine — transitions illégales", () => {
  it("refuse PENDING → RUNNING (skip PARSED/PLAN/...)", () => {
    assert.equal(canTransition("PENDING", "RUNNING"), false);
  });

  it("refuse DONE → quoi que ce soit (terminal)", () => {
    for (const s of JOB_STATES) {
      assert.equal(canTransition("DONE", s), false, `DONE → ${s} doit être refusé`);
    }
  });

  it("assertTransition lève IllegalTransitionError sur transition refusée", () => {
    assert.throws(
      () => assertTransition("PENDING", "DONE"),
      (err: unknown) =>
        err instanceof IllegalTransitionError &&
        err.from === "PENDING" &&
        err.to === "DONE",
    );
  });

  it("assertTransition ne lève pas sur transition valide", () => {
    assert.doesNotThrow(() => assertTransition("PENDING", "PARSED"));
  });
});
