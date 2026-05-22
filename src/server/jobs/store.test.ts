// Tests pour store.ts — créations, transitions, hash-chain bout-en-bout,
// détection de corruption, gestion des erreurs.
//
// Isolé via BOBY_DB_PATH (set avant l'import de store/db). Chaque suite
// utilise des UUIDs uniques donc même partagée la base reste exploitable.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, after, describe, it } from "node:test";

// IMPORTANT : on définit BOBY_DB_PATH avant d'importer db.ts (singleton).
const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-jobs-test-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const {
  ConcurrencyError,
  JobNotFoundError,
  appendRunEvent,
  createJob,
  getJob,
  listJobEvents,
  listJobsByState,
  verifyHashChain,
} = await import("./store.ts");
const { IllegalTransitionError } = await import("./state-machine.ts");
const { GENESIS_HASH } = await import("./hash-chain.ts");

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("store.createJob", () => {
  it("crée un job PENDING avec event genesis (seq=1, prevHash=GENESIS)", () => {
    const { job, event } = createJob({ intent: "test" });
    assert.equal(job.currentState, "PENDING");
    assert.deepEqual(job.intent, { intent: "test" });
    assert.equal(event.seq, 1);
    assert.equal(event.prevHash, GENESIS_HASH);
    assert.equal(event.fromState, null);
    assert.equal(event.toState, "PENDING");
    assert.equal(event.hash.length, 64);

    const reread = getJob(job.id);
    assert.deepEqual(reread, job);
  });

  it("UUIDs uniques sans collision", () => {
    const a = createJob({});
    const b = createJob({});
    assert.notEqual(a.job.id, b.job.id);
  });
});

describe("store.appendRunEvent", () => {
  it("transition PENDING → PARSED → PREFLIGHT_ESTIMATED enchaîne les hashes", () => {
    const { job, event: e1 } = createJob({});
    const e2 = appendRunEvent(job.id, "PARSED", { parser: "v1" });
    const e3 = appendRunEvent(job.id, "PREFLIGHT_ESTIMATED", { eta_ms: 1234 });

    assert.equal(e2.seq, 2);
    assert.equal(e2.prevHash, e1.hash);
    assert.equal(e2.fromState, "PENDING");
    assert.equal(e2.toState, "PARSED");

    assert.equal(e3.seq, 3);
    assert.equal(e3.prevHash, e2.hash);
    assert.equal(e3.fromState, "PARSED");

    const reread = getJob(job.id);
    assert.equal(reread?.currentState, "PREFLIGHT_ESTIMATED");
  });

  it("refuse une transition illégale (PENDING → DONE) et ne touche pas l'état", () => {
    const { job } = createJob({});
    assert.throws(
      () => appendRunEvent(job.id, "DONE"),
      (err: unknown) => err instanceof IllegalTransitionError,
    );
    // L'état doit être inchangé.
    const reread = getJob(job.id);
    assert.equal(reread?.currentState, "PENDING");
    // Et aucun event ajouté (toujours juste le genesis).
    assert.equal(listJobEvents(job.id).length, 1);
  });

  it("refuse un job inexistant (JobNotFoundError)", () => {
    assert.throws(
      () => appendRunEvent("00000000-0000-0000-0000-000000000000", "PARSED"),
      (err: unknown) => err instanceof JobNotFoundError,
    );
  });

  it("refuse une transition depuis un état terminal", () => {
    const { job } = createJob({});
    appendRunEvent(job.id, "CANCELLED");
    assert.throws(
      () => appendRunEvent(job.id, "PENDING"),
      (err: unknown) => err instanceof IllegalTransitionError,
    );
  });
});

describe("store.verifyHashChain", () => {
  it("retourne ok=true sur une chaîne saine", () => {
    const { job } = createJob({});
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    appendRunEvent(job.id, "PLAN_READY");
    const res = verifyHashChain(job.id);
    assert.deepEqual(res, { ok: true });
  });

  it("détecte une corruption directe en base (modif manuelle d'un payload)", () => {
    const { job } = createJob({});
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    // Simule une corruption : on modifie le payload d'un event sans
    // recalculer le hash. La chaîne doit se casser sur cet event.
    db.prepare(
      "UPDATE job_events SET payload = ? WHERE job_id = ? AND seq = 2",
    ).run('{"tampered": true}', job.id);
    const res = verifyHashChain(job.id);
    assert.equal(res.ok, false);
    if (res.ok === false) {
      assert.equal(res.brokenAt, 2);
    }
  });

  it("détecte un seq manquant (event supprimé)", () => {
    const { job } = createJob({});
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    db.prepare("DELETE FROM job_events WHERE job_id = ? AND seq = 2").run(job.id);
    const res = verifyHashChain(job.id);
    assert.equal(res.ok, false);
    if (res.ok === false) {
      // Le 2e event lu (anciennement seq=3) ne matchera pas seq=2 attendu.
      assert.match(res.reason, /seq attendu 2/);
    }
  });
});

describe("store.listJobsByState", () => {
  it("liste les jobs filtrés par état, triés par created_at", async () => {
    const a = createJob({ id: "A" }).job;
    // forcer un delta temporel pour que created_at diffère.
    await new Promise((r) => setTimeout(r, 5));
    const b = createJob({ id: "B" }).job;
    const pending = listJobsByState("PENDING", 100);
    const ids = pending.map((j) => j.id);
    assert.equal(ids.includes(a.id), true);
    assert.equal(ids.includes(b.id), true);
    assert.ok(
      ids.indexOf(a.id) < ids.indexOf(b.id),
      "a (plus ancien) doit précéder b",
    );
  });
});
