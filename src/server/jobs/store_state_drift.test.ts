// Store jobs : listing FIFO par état et détection de dérive entre la colonne
// dénormalisée `jobs.current_state` et le dernier event de la chaîne.
//
// La dénormalisation n'est vérifiée que si quelqu'un l'altère hors
// appendRunEvent (édition SQL directe, restauration partielle). Ce chemin
// n'était couvert par aucune suite : on le provoque explicitement.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-store-drift-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import(
  "../db.ts"
);
const {
  HashChainError,
  appendRunEvent,
  createJob,
  listJobEvents,
  listJobsByState,
  verifyHashChain,
} = await import("./store.ts");

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("store.listJobsByState", () => {
  it("filtre sur l'état demandé et pagine en FIFO d'insertion", () => {
    const marker = `fifo-${Date.now()}`;
    const first = createJob({ marker, rank: 1 });
    const second = createJob({ marker, rank: 2 });
    const third = createJob({ marker, rank: 3 });
    // `third` quitte PENDING : il ne doit plus apparaître dans le filtre.
    appendRunEvent(third.job.id, "PARSED");

    const pending = listJobsByState("PENDING").filter(
      (j) => (j.intent as { marker?: string }).marker === marker,
    );
    assert.deepEqual(pending.map((j) => j.id), [first.job.id, second.job.id]);
    assert.ok(pending.every((j) => j.currentState === "PENDING"));

    const parsed = listJobsByState("PARSED").filter(
      (j) => (j.intent as { marker?: string }).marker === marker,
    );
    assert.deepEqual(parsed.map((j) => j.id), [third.job.id]);

    // limit/offset : même ordre d'insertion, fenêtre glissante.
    const allPending = listJobsByState("PENDING", 1000, 0);
    const index = allPending.findIndex((j) => j.id === first.job.id);
    assert.ok(index >= 0);
    const window = listJobsByState("PENDING", 2, index);
    assert.deepEqual(window.map((j) => j.id), [first.job.id, second.job.id]);
  });
});

describe("store.verifyHashChain", () => {
  it("refuse une dénormalisation current_state divergente du dernier event", () => {
    const { job } = createJob({ tag: "drift" });
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    assert.deepEqual(verifyHashChain(job.id), { ok: true });

    // Corruption hors chaîne : la colonne dénormalisée est réécrite en SQL
    // direct, les events restent intacts et parfaitement chaînés.
    db.prepare("UPDATE jobs SET current_state = ? WHERE id = ?")
      .run("PLAN_READY", job.id);

    const verdict = verifyHashChain(job.id);
    assert.equal(verdict.ok, false);
    assert.ok(!verdict.ok);
    // brokenAt pointe le dernier event de la chaîne (seq 3), pas 0.
    assert.equal(verdict.brokenAt, 3);
    assert.match(
      verdict.reason,
      /jobs\.current_state=PLAN_READY mais dernier event=PREFLIGHT_ESTIMATED/,
    );
  });
});


describe("store.verifyHashChain — identité job_id", () => {
  it("refuse un event dont le job_id relu diffère du job_id demandé", () => {
    // node:sqlite encode les chaînes JS en UTF-8. Un surrogate non apparié
    // (\uD800) n'a pas de représentation UTF-8 : il devient U+FFFD à
    // l'écriture ET au bind du SELECT. La ligne est donc parfaitement
    // retrouvée par la garde SQL `WHERE job_id = ?` (octets identiques),
    // mais la valeur relue en JS diffère strictement de la chaîne d'origine
    // (UTF-16). C'est exactement la divergence d'encodage que la garde
    // `ev.jobId !== jobId` existe pour attraper.
    const jobId = "job-\uD800-lossy";
    const readBack = "job-\uFFFD-lossy";
    assert.notEqual(jobId, readBack);

    createJob({ tag: "surrogate" }, jobId);

    // Contrôle du stockage : les octets réellement en base sont ceux de
    // U+FFFD (EF BF BD). La dérive est réelle, pas inventée par le test.
    const raw = db
      .prepare(
        "SELECT hex(job_id) AS h, job_id AS j FROM job_events WHERE job_id = ? AND seq = 1",
      )
      .get(jobId) as { h: string; j: string } | undefined;
    assert.ok(raw, "la garde SQL `WHERE job_id = ?` retrouve bien la ligne");
    assert.match(raw.h, /EFBFBD/);
    assert.equal(raw.j, readBack);

    const verdict = verifyHashChain(jobId);
    assert.equal(verdict.ok, false);
    assert.ok(!verdict.ok);
    // brokenAt == ev.seq de l'event genesis, pas 0 : la garde se déclenche
    // dans la boucle, sur le premier event.
    assert.equal(verdict.brokenAt, 1);
    assert.equal(verdict.reason, `job_id étranger (${readBack})`);

    // Même garde, autres appelants : le refus est fail-closed (throw).
    assert.throws(
      () => listJobEvents(jobId),
      (err: unknown) =>
        err instanceof HashChainError &&
        err.brokenAt === 1 &&
        err.reason === `job_id étranger (${readBack})`,
    );
    assert.throws(
      () => appendRunEvent(jobId, "PARSED"),
      (err: unknown) =>
        err instanceof HashChainError &&
        err.brokenAt === 1 &&
        err.reason === `job_id étranger (${readBack})`,
    );

    // Conséquence persistée : appendRunEvent a bien roll back, aucun event
    // supplémentaire, l'état dénormalisé reste PENDING.
    const eventsAfter = db
      .prepare("SELECT COUNT(*) AS n FROM job_events WHERE job_id = ?")
      .get(jobId) as { n: number };
    assert.equal(eventsAfter.n, 1);
    const stateAfter = db
      .prepare("SELECT current_state FROM jobs WHERE id = ?")
      .get(jobId) as { current_state: string };
    assert.equal(stateAfter.current_state, "PENDING");

    // Contrôle négatif : un job_id ASCII survit à l'aller-retour UTF-8, la
    // garde ne se déclenche pas et la chaîne reste valide.
    const ascii = createJob({ tag: "ascii" }, "job-ascii-lossless");
    assert.deepEqual(verifyHashChain(ascii.job.id), { ok: true });
    assert.equal(listJobEvents(ascii.job.id).length, 1);
  });
});
