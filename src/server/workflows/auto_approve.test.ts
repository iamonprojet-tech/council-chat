// Session nuit 28-mai — Tests auto-approve tier read-only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { canAutoApprove } from "./auto_approve.ts";
import { tryCreateProposalFromMessage } from "./from_chat.ts";
import { upsertEntry, getEntry } from "../mcp/gateway/tools_registry.ts";
import { db } from "../db.ts";
import { getWorkflow } from "./store.ts";
import type { WorkflowStepSpec } from "./types.ts";

const TEST_PREFIX = "test.autoapprove.";

function cleanupTestTools(): void {
  db.prepare("DELETE FROM tools_registry WHERE tool_id LIKE ?").run(`${TEST_PREFIX}%`);
}

function step(opts: { index: number; tool_id: string; requires_confirm?: boolean; depends_on?: number[] }): WorkflowStepSpec {
  return {
    index: opts.index,
    tool_id: opts.tool_id,
    args: {},
    depends_on: opts.depends_on ?? [],
    description: "test step",
    requires_confirm: opts.requires_confirm ?? false,
  };
}

// --- canAutoApprove pure function ----------------------------------------

test("canAutoApprove: empty DAG → ok=false", () => {
  const r = canAutoApprove([]);
  assert.equal(r.ok, false);
  assert.match(r.reason, /empty/i);
});

test("canAutoApprove: read-only chain (risk=low + external_read) → ok=true", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}search`,
    server_id: "test",
    description: "Read-only search",
    category: "search",
    risk_level: "low",
    capabilities: ["external_read", "credential_required"],
    requires_confirm: false,
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `${TEST_PREFIX}read_file`,
    server_id: "test",
    description: "Read file",
    category: "dev",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  const dag = [
    step({ index: 1, tool_id: `${TEST_PREFIX}search` }),
    step({ index: 2, tool_id: `${TEST_PREFIX}read_file`, depends_on: [1] }),
  ];
  const r = canAutoApprove(dag);
  assert.equal(r.ok, true, `expected ok=true, got: ${JSON.stringify(r)}`);
  assert.match(r.reason, /risk=low/);
  cleanupTestTools();
});

test("canAutoApprove: chain avec un step external_write → ok=false", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}search`,
    server_id: "test",
    description: "Read-only search",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `${TEST_PREFIX}send_email`,
    server_id: "test",
    description: "Send email (write)",
    risk_level: "low",
    capabilities: ["external_write"],
    requires_confirm: false,
    install_status: "ready",
  });
  const dag = [
    step({ index: 1, tool_id: `${TEST_PREFIX}search` }),
    step({ index: 2, tool_id: `${TEST_PREFIX}send_email`, depends_on: [1] }),
  ];
  const r = canAutoApprove(dag);
  assert.equal(r.ok, false);
  assert.ok(r.blockers && r.blockers.length === 1);
  assert.equal(r.blockers![0]!.tool_id, `${TEST_PREFIX}send_email`);
  assert.match(r.blockers![0]!.reason, /external_write/);
  cleanupTestTools();
});

test("canAutoApprove: step risk=high → ok=false", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}risky_read`,
    server_id: "test",
    description: "Risky read",
    risk_level: "high",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  const r = canAutoApprove([step({ index: 1, tool_id: `${TEST_PREFIX}risky_read` })]);
  assert.equal(r.ok, false);
  assert.match(r.blockers![0]!.reason, /risk_level=high/);
  cleanupTestTools();
});

test("canAutoApprove: step.requires_confirm=true (workflow-level override) → ok=false", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}search`,
    server_id: "test",
    description: "Read-only",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  const dag = [step({ index: 1, tool_id: `${TEST_PREFIX}search`, requires_confirm: true })];
  const r = canAutoApprove(dag);
  assert.equal(r.ok, false);
  assert.match(r.blockers![0]!.reason, /requires_confirm=true/);
  cleanupTestTools();
});

test("canAutoApprove: registry.requires_confirm=true → ok=false même si step override", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}critical`,
    server_id: "test",
    description: "Critical read",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: true,
    install_status: "ready",
  });
  const r = canAutoApprove([step({ index: 1, tool_id: `${TEST_PREFIX}critical`, requires_confirm: false })]);
  assert.equal(r.ok, false);
  assert.match(r.blockers![0]!.reason, /registry impose requires_confirm/);
  cleanupTestTools();
});

test("canAutoApprove: tool_id absent du registry → ok=false (fail-safe)", () => {
  cleanupTestTools();
  const r = canAutoApprove([step({ index: 1, tool_id: `${TEST_PREFIX}nonexistent` })]);
  assert.equal(r.ok, false);
  assert.match(r.blockers![0]!.reason, /absent du registry/);
});

test("canAutoApprove: monetary capability → ok=false", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}cost_check`,
    server_id: "test",
    description: "Costs money",
    risk_level: "low",
    capabilities: ["external_read", "monetary"],
    requires_confirm: false,
    install_status: "ready",
  });
  const r = canAutoApprove([step({ index: 1, tool_id: `${TEST_PREFIX}cost_check` })]);
  assert.equal(r.ok, false);
  assert.match(r.blockers![0]!.reason, /monetary/);
  cleanupTestTools();
});

// --- tryCreateProposalFromMessage integration -----------------------------

test("tryCreateProposalFromMessage: enable_auto_approve=true + read-only → status=planned", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}search`,
    server_id: "test",
    description: "Read-only search",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  // S'assurer que le registry voit bien notre tool
  assert.ok(getEntry(`${TEST_PREFIX}search`), "registry should contain the test tool");

  const aiResponse = `Voici un workflow read-only.

\`\`\`workflow
{
  "goal": "rechercher",
  "summary": "search query",
  "steps": [
    {"step": 1, "tool_id": "${TEST_PREFIX}search", "args": {"query": "test"}, "depends_on": []}
  ]
}
\`\`\``;

  const r = tryCreateProposalFromMessage({
    user_id: "bibi",
    content: aiResponse,
    message_id: "msg-aa-1",
    conversation_id: "conv-aa-1",
    enable_auto_approve: true,
  });
  assert.equal(r.ok, true, `expected ok=true, got: ${JSON.stringify(r)}`);
  assert.equal(r.auto_approved, true);
  assert.ok(r.workflow);
  const wf = getWorkflow(r.workflow!.id)!;
  assert.equal(wf.status, "planned", "workflow should be in planned state");
  assert.equal(wf.expires_at, null, "no TTL for auto-approved");
  cleanupTestTools();
});

test("tryCreateProposalFromMessage: enable_auto_approve=true + write chain → pending_approval", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}send`,
    server_id: "test",
    description: "Write tool",
    risk_level: "low",
    capabilities: ["external_write"],
    requires_confirm: false,
    install_status: "ready",
  });
  const aiResponse = `\`\`\`workflow
{
  "goal": "envoyer",
  "summary": "send",
  "steps": [
    {"step": 1, "tool_id": "${TEST_PREFIX}send", "args": {"to": "x"}, "depends_on": []}
  ]
}
\`\`\``;
  const r = tryCreateProposalFromMessage({
    user_id: "bibi",
    content: aiResponse,
    message_id: "msg-aa-2",
    conversation_id: "conv-aa-2",
    enable_auto_approve: true,
  });
  assert.equal(r.ok, true);
  assert.equal(r.auto_approved, false);
  const wf = getWorkflow(r.workflow!.id)!;
  assert.equal(wf.status, "pending_approval", "write chain should require approval");
  assert.ok(wf.expires_at, "pending_approval has TTL");
  cleanupTestTools();
});

test("tryCreateProposalFromMessage: enable_auto_approve=false (default) → toujours pending_approval", () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}search`,
    server_id: "test",
    description: "Read-only",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });
  const aiResponse = `\`\`\`workflow
{
  "goal": "search",
  "summary": "search query",
  "steps": [
    {"step": 1, "tool_id": "${TEST_PREFIX}search", "args": {"q": "x"}, "depends_on": []}
  ]
}
\`\`\``;
  const r = tryCreateProposalFromMessage({
    user_id: "bibi",
    content: aiResponse,
    message_id: "msg-aa-3",
    conversation_id: "conv-aa-3",
    // pas de enable_auto_approve : default false
  });
  assert.equal(r.ok, true);
  assert.equal(r.auto_approved, false);
  const wf = getWorkflow(r.workflow!.id)!;
  assert.equal(wf.status, "pending_approval");
  cleanupTestTools();
});
