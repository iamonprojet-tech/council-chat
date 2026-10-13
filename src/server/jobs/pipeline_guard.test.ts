// Spec 007 (déclencheur 7) — cap $ par job avant le spawn : la 2e transition
// RUNNING qui ferait dépasser `guard.job.max_usd` annule le job (CANCELLED via
// guard_cost_cap) sans lancer l'agent.

import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-guard-"));
const WORKTREE_ROOT = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT, { recursive: true });
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = join(TMP_DIR, "repo");
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.NODE_ENV = "test";

const { db, setSetting } = await import("../db.ts");
const { createJob, getJob, listJobEvents, appendRunEvent } = await import("./store.ts");
const { createPipeline } = await import("./pipeline.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%'").run();
});

async function waitForState(jobId: string, target: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getJob(jobId)?.currentState === target) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timeout : job ${jobId} en ${getJob(jobId)?.currentState ?? "?"} au lieu de ${target}`);
}

/** Un job revenu en WORKTREE_READY après un premier RUNNING (relance après RETRY_WAIT). */
function jobAfterOneRunning(): string {
  const { job } = createJob({ intent: "second passage" });
  for (const s of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED"] as const) appendRunEvent(job.id, s);
  appendRunEvent(job.id, "WORKTREE_READY", { worktree_path: join(WORKTREE_ROOT, job.id), branch: `feat/job-${job.id}` });
  appendRunEvent(job.id, "RUNNING", { command: "sh" });
  appendRunEvent(job.id, "RETRY_WAIT", { reason: "agent failed" });
  appendRunEvent(job.id, "ROUTED", { retry_after_backoff: true });
  appendRunEvent(job.id, "WORKTREE_READY", { worktree_path: join(WORKTREE_ROOT, job.id), branch: `feat/job-${job.id}` });
  return job.id;
}

describe("pipeline × garde-fou — cap $ par job", () => {
  it("2e RUNNING dépassant guard.job.max_usd → CANCELLED via guard_cost_cap, aucun spawn, audit job.guard", async () => {
    // claude pipeline = 0,05 $ estimés ; 2 spawns = 0,10 $ > 0,08 $.
    setSetting("guard.job.max_usd", "0.08");
    const jobId = jobAfterOneRunning();
    const marker = join(TMP_DIR, `spawned-${jobId}`);
    const pipeline = createPipeline({
      pollMs: 20,
      teardownOnTerminal: false,
      agentBuilder: () => ({ command: "sh", args: ["-c", `echo spawned > ${marker}`], timeoutMs: 5000 }),
    });
    pipeline.start();
    try {
      await waitForState(jobId, "CANCELLED");
    } finally {
      await pipeline.stop();
    }
    const events = listJobEvents(jobId);
    const last = events.at(-1)!;
    assert.equal(last.toState, "CANCELLED");
    const payload = last.payload as Record<string, unknown>;
    assert.equal(payload.via, "guard_cost_cap");
    assert.equal(payload.agent, "claude");
    assert.equal(payload.running_transitions, 1);
    assert.equal(payload.projected_usd, 0.1);
    assert.equal(payload.cap_usd, 0.08);
    assert.match(String(payload.reason), /garde-fou/);
    assert.equal(events.filter((e) => e.toState === "RUNNING").length, 1, "aucune nouvelle transition RUNNING");
    assert.equal(existsSync(marker), false, "l'agent n'a jamais été lancé");
    const audit = db.prepare(
      "SELECT payload_json FROM audit_events WHERE kind='job.guard' AND json_extract(payload_json,'$.run_id')=?",
    ).get(jobId) as { payload_json: string } | undefined;
    assert.ok(audit, "audit job.guard émis");
    const audited = JSON.parse(audit!.payload_json) as Record<string, unknown>;
    assert.equal(audited.to, "stopped");
    assert.deepEqual(audited.trigger, ["job_cost"]);
    assert.equal(audited.beat, 2);
  });

  it("guard.enabled=false → le cap ne s'applique pas : le 2e RUNNING a lieu, la machine d'états existante reprend la main", async () => {
    setSetting("guard.job.max_usd", "0.08");
    setSetting("guard.enabled", "false");
    const jobId = jobAfterOneRunning();
    const pipeline = createPipeline({
      pollMs: 20,
      teardownOnTerminal: false,
      retryBackoffMs: 0,
      agentBuilder: () => ({ command: "sh", args: ["-c", "true"], timeoutMs: 5000 }),
    });
    pipeline.start();
    try {
      // Sans worktree réel l'agent échoue (RETRY_WAIT), puis la seconde relance est
      // refusée par la règle existante `retry_limit` — pas par le garde-fou.
      await waitForState(jobId, "CANCELLED");
    } finally {
      await pipeline.stop();
    }
    const events = listJobEvents(jobId);
    assert.equal(events.filter((e) => e.toState === "RUNNING").length, 2, "le 2e RUNNING a bien eu lieu");
    const cancelled = events.find((e) => e.toState === "CANCELLED")!;
    assert.equal((cancelled.payload as { via: string }).via, "retry_limit");
    const audit = db.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE kind='job.guard' AND json_extract(payload_json,'$.run_id')=?",
    ).get(jobId) as { n: number };
    assert.equal(audit.n, 0, "aucun audit job.guard quand le garde-fou est coupé");
  });
});
