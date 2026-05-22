// Tests pour queue.ts — pick le plus vieux, concurrence sans double-traitement,
// backoff exponentiel, graceful shutdown.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-queue-test-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { createJob, getJob, listJobEvents } = await import("./store.ts");
const { createQueueWorker } = await import("./queue.ts");

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("queue.createQueueWorker", () => {
  it("traite un job PENDING : PARSED puis PREFLIGHT_ESTIMATED", async () => {
    const { job } = createJob({ intent: "queue-test-1" });
    const parsed: { jobId: string; intent: unknown }[] = [];
    const worker = createQueueWorker({
      parser: (jobId, intent) => {
        parsed.push({ jobId, intent });
        return { plan: "stub", task_count: 1 };
      },
      idleStartMs: 5,
      idleMaxMs: 50,
    });
    worker.start();
    // Laisse 1-2 ticks pour traiter.
    await sleep(80);
    await worker.stop();

    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.jobId, job.id);

    const reread = getJob(job.id);
    assert.equal(reread?.currentState, "PREFLIGHT_ESTIMATED");

    const events = listJobEvents(job.id);
    assert.equal(events.length, 3); // PENDING + PARSED + PREFLIGHT_ESTIMATED
    assert.equal(events[1]!.toState, "PARSED");
    assert.equal(events[2]!.toState, "PREFLIGHT_ESTIMATED");
  });

  it("pick les jobs dans l'ordre created_at (FIFO)", async () => {
    const a = createJob({ tag: "a" }).job;
    await sleep(5); // garantir un delta temporel
    const b = createJob({ tag: "b" }).job;

    const order: string[] = [];
    const worker = createQueueWorker({
      parser: (jobId) => {
        order.push(jobId);
        return {};
      },
      idleStartMs: 5,
      idleMaxMs: 30,
    });
    worker.start();
    await sleep(150);
    await worker.stop();

    assert.deepEqual(order, [a.id, b.id]);
  });

  it("2 workers concurrents : aucun double-traitement", async () => {
    const jobs = [
      createJob({ tag: "c1" }).job,
      createJob({ tag: "c2" }).job,
      createJob({ tag: "c3" }).job,
      createJob({ tag: "c4" }).job,
    ];

    const handled: string[] = [];
    const makeParser = () => (jobId: string) => {
      handled.push(jobId);
      return {};
    };

    const w1 = createQueueWorker({
      parser: makeParser(),
      idleStartMs: 2,
      idleMaxMs: 10,
    });
    const w2 = createQueueWorker({
      parser: makeParser(),
      idleStartMs: 2,
      idleMaxMs: 10,
    });
    w1.start();
    w2.start();
    await sleep(200);
    await w1.stop();
    await w2.stop();

    // Chaque job ne doit avoir été traité qu'une seule fois.
    const ids = new Set(handled);
    assert.equal(ids.size, jobs.length, "doublon détecté");
    for (const job of jobs) {
      assert.equal(handled.filter((x) => x === job.id).length, 1);
      assert.equal(getJob(job.id)?.currentState, "PREFLIGHT_ESTIMATED");
    }
  });

  it("stop() est idempotent et attend la fin du tick", async () => {
    const worker = createQueueWorker({
      parser: () => ({}),
      idleStartMs: 5,
      idleMaxMs: 30,
    });
    worker.start();
    await worker.stop();
    await worker.stop(); // 2e appel = no-op
    assert.equal(worker.isRunning(), false);
  });

  it("survit aux erreurs du parser (event d'erreur signalé, queue continue)", async () => {
    const ok = createJob({ tag: "ok" }).job;
    const bad = createJob({ tag: "bad" }).job;

    let parseCount = 0;
    const errors: unknown[] = [];
    const worker = createQueueWorker({
      parser: (jobId) => {
        parseCount++;
        if (jobId === bad.id) {
          throw new Error("parser fail");
        }
        return {};
      },
      idleStartMs: 2,
      idleMaxMs: 20,
      onError: (err) => errors.push(err),
    });
    worker.start();
    await sleep(200);
    await worker.stop();

    // Les deux jobs ont été pickés (PARSED), mais bad a échoué au parser
    // → reste en PARSED, ok est en PREFLIGHT_ESTIMATED.
    assert.equal(parseCount, 2);
    assert.equal(getJob(ok.id)?.currentState, "PREFLIGHT_ESTIMATED");
    assert.equal(getJob(bad.id)?.currentState, "PARSED");
    assert.equal(errors.length, 1);
  });
});
