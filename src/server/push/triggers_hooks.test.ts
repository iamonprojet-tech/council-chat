// Spec 003 — chaque point d'ancrage déclenche une notification (et seulement eux).

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(mkdtempSync(join(tmpdir(), "boby-push-hooks-")), "test.sqlite");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ?? "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const db = await import("../db.ts");
const triggers = await import("./triggers.ts");
const approvals = await import("../telegram/approvals.ts");
const confirms = await import("../mcp/gateway/human_confirm.ts");
const workflows = await import("../workflows/store.ts");
const jobs = await import("../jobs/store.ts");
import type { PushNotificationPayload } from "./types.ts";

let sent: PushNotificationPayload[] = [];
const tags = () => sent.map((p) => p.tag);

beforeEach(() => {
  sent = [];
  triggers._resetTriggersForTest();
  triggers._setSenderForTest((p) => {
    sent.push(p);
  });
  triggers.setPushTriggersEnabled(true);
  if (db.listPushSubscriptions().length === 0) {
    db.insertPushSubscription({ endpoint: "https://push.example.test/hooks", p256dh: "k", auth: "a", user_agent: "node:test" });
  }
});

test("hook: createApproval → approval-<id>", () => {
  const a = approvals.createApproval({ kind: "test", subject: "Déployer v2 ?" });
  assert.deepEqual(tags(), [`approval-${a.id}`]);
  assert.equal(sent[0].title, "Approbation en attente");
  assert.equal(sent[0].body, "Déployer v2 ?");
});

test("hook: createPendingConfirm → confirm-<id> avec la raison", () => {
  const c = confirms.createPendingConfirm({
    user_id: "u1",
    tool_id: "gh.merge",
    args: { pr: 42 },
    risk_level: "high",
    reason: "Merge de la PR 42",
  });
  assert.deepEqual(tags(), [`confirm-${c.id}`]);
  assert.equal(sent[0].body, "Merge de la PR 42");
});

test("hook: createWorkflow pending_approval → wf-pending-<id> ; planned → rien", () => {
  const dag = [{ index: 0, tool_id: "noop.echo", description: "echo", args: {}, depends_on: [], requires_confirm: false }];
  const pending = workflows.createWorkflow({ user_id: "u1", title: "Relancer les impayés", goal: "g", dag, initial_status: "pending_approval" });
  assert.deepEqual(tags(), [`wf-pending-${pending.id}`]);
  assert.equal(sent[0].body, "Relancer les impayés");
  sent = [];
  workflows.createWorkflow({ user_id: "u1", title: "Auto", goal: "g", dag, initial_status: "planned" });
  workflows.createWorkflow({ user_id: "u1", title: "Défaut", goal: "g", dag });
  assert.deepEqual(tags(), []);
});

test("hook: updateWorkflow done / failed → une notification chacune, autres patchs silencieux", () => {
  const dag = [{ index: 0, tool_id: "noop.echo", description: "echo", args: {}, depends_on: [], requires_confirm: false }];
  const wf = workflows.createWorkflow({ user_id: "u1", title: "Rapport hebdo", goal: "g", dag });
  workflows.updateWorkflow(wf.id, { status: "running", started_at: new Date().toISOString() });
  workflows.updateWorkflow(wf.id, { current_step: 1 });
  assert.deepEqual(tags(), []);
  workflows.updateWorkflow(wf.id, { status: "done", finished_at: new Date().toISOString() });
  assert.deepEqual(tags(), [`wf-done-${wf.id}`]);
  assert.equal(sent[0].title, "Workflow terminé");
  assert.equal(sent[0].body, "Rapport hebdo");
  workflows.updateWorkflow(wf.id, { status: "failed", error: "boom" });
  assert.deepEqual(tags(), [`wf-done-${wf.id}`, `wf-failed-${wf.id}`]);
  assert.equal(sent[1].title, "Workflow en échec");
});

test("hook: appendRunEvent → notification seulement sur un état terminal, après commit", () => {
  const { job } = jobs.createJob({ kind: "test" });
  jobs.appendRunEvent(job.id, "PARSED");
  assert.deepEqual(tags(), [], "transition intermédiaire silencieuse");
  jobs.appendRunEvent(job.id, "CANCELLED");
  assert.deepEqual(tags(), [`job-${job.id}-CANCELLED`]);
  assert.equal(sent[0].title, "Job cancelled");
  assert.equal(jobs.getJob(job.id)?.currentState, "CANCELLED");
});

test("hook: gate OFF → aucun des points d'ancrage n'émet", () => {
  triggers.setPushTriggersEnabled(false);
  approvals.createApproval({ kind: "test", subject: "silence" });
  confirms.createPendingConfirm({ user_id: "u1", tool_id: "t", args: {}, risk_level: "low", reason: "r" });
  workflows.createWorkflow({ user_id: "u1", title: "s", goal: "g", dag: [], initial_status: "pending_approval" });
  assert.deepEqual(tags(), []);
});
