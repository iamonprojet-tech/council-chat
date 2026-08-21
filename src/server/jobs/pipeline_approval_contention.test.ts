// Contention réelle sur la reconciliation d'une décision de plan : la décision
// est appliquée par le bridge pendant qu'une notification du job précédent est
// encore en vol. Le pipeline doit avaler la transition déjà faite sans la
// remonter comme erreur ni dupliquer l'event.
// BROUILLON — imports en chemin ABSOLU, le writer les repasse en relatif.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-contention-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.BOBY_COUNCIL_ENABLED = "0";

spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "core.fileMode", "true"]);
writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);

const { db } = await import("../db.ts");
const { createApproval, decideApproval } = await import(
  "../telegram/approvals.ts"
);
const { planApprovalId } = await import(
  "./telegram-bridge.ts"
);
const { createPipeline } = await import(
  "./pipeline.ts"
);
const { IllegalTransitionError } = await import(
  "./state-machine.ts"
);
const { appendRunEvent, createJob, getJob, listJobEvents } = await import(
  "./store.ts"
);

after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function setupAwaitingPlan(intent: unknown): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  return job.id;
}

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

function createPlanApproval(jobId: string) {
  const job = getJob(jobId);
  assert.ok(job);
  return createApproval({
    id: planApprovalId(jobId),
    kind: "boby.job.gate",
    ref_id: jobId,
    subject: `boby-job:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summarizeTestIntent(job.intent),
    },
  });
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean,
  description: string,
  timeoutMs = 5000,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(`timeout: ${description}`);
}

describe("pipeline — contention sur une décision de plan déjà appliquée", () => {
  it("avale la transition concurrente sans la remonter ni dupliquer l'event", async () => {
    // Ordre FIFO garanti par `listJobsByState` : le job notifié est listé avant
    // celui dont la décision est déjà prise, donc l'attente de la notification
    // ouvre une vraie fenêtre d'interleaving.
    const notifiedJob = setupAwaitingPlan({ role: "notification" });
    const decidedJob = setupAwaitingPlan({ role: "decision" });
    const approval = createPlanApproval(decidedJob);
    assert.equal(decideApproval(approval.id, "approve"), true);

    const errors: unknown[] = [];
    let notifications = 0;
    const pipeline = createPipeline({
      pollMs: 10,
      teardownOnTerminal: false,
      onError: (error) => errors.push(error),
      onAwaitingApproval: async (jobId: string) => {
        notifications += 1;
        if (jobId !== notifiedJob) return;
        // Le bridge applique la décision déjà enregistrée pendant que la
        // notification précédente est encore en vol : le pipeline reprendra
        // la boucle sur un job qui a déjà quitté AWAITING_APPROVAL.
        appendRunEvent(decidedJob, "ROUTED", { applied_by: "bridge" });
        throw new Error("telegram indisponible pendant la notification");
      },
    });

    pipeline.start();
    try {
      await waitUntil(
        () => notifications > 0 && errors.length > 0,
        "notification en vol jamais rejouée",
      );
    } finally {
      await pipeline.stop();
    }

    const routedEvents = listJobEvents(decidedJob)
      .filter((event) => event.toState === "ROUTED");
    assert.equal(routedEvents.length, 1, "la transition ROUTED a été dupliquée");
    assert.equal(
      (routedEvents[0]!.payload as Record<string, unknown>).applied_by,
      "bridge",
    );
    assert.equal(
      errors.some((error) => error instanceof IllegalTransitionError),
      false,
      "la contention a été remontée comme erreur au lieu d'être avalée",
    );
    assert.equal(
      errors.some((error) =>
        error instanceof Error &&
        error.message.includes("telegram indisponible pendant la notification")),
      true,
      "l'échec de notification doit rester visible",
    );
  });
});
