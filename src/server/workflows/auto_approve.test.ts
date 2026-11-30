// Session nuit 28-mai — Tests auto-approve tier read-only.
// force_test_db EN PREMIER (ESM hoisting, avant que db.ts s'ouvre) : un run
// ad-hoc sans BOBY_DB_PATH n'écrit JAMAIS dans data/council.sqlite (prod).
// Incident 2026-06-15 : ce fichier mutait la prod (workflows + tools de test).
import "../test_helpers/force_test_db.ts";

import { test } from "node:test";
import assert from "node:assert/strict";
import { canAutoApprove } from "./auto_approve.ts";
import { tryCreateProposalFromMessage } from "./from_chat.ts";
import { upsertEntry, getEntry } from "../mcp/gateway/tools_registry.ts";
import { db } from "../db.ts";
import { getWorkflow } from "./store.ts";
import { execute, _setDispatchForTest } from "./executor.ts";
import type { WorkflowStepSpec } from "./types.ts";
import { reversibleFromCapabilities } from "../day/fiche.ts";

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
  // Lectures INDÉPENDANTES (depends_on vide) → toujours auto-approuvables (F6 ne
  // resserre que les chaînes où une lecture alimente un step sortant).
  const dag = [
    step({ index: 1, tool_id: `${TEST_PREFIX}search` }),
    step({ index: 2, tool_id: `${TEST_PREFIX}read_file` }),
  ];
  const r = canAutoApprove(dag);
  assert.equal(r.ok, true, `expected ok=true, got: ${JSON.stringify(r)}`);
  assert.match(r.reason, /risk=low/);
  cleanupTestTools();
});

test("canAutoApprove: F6 — external_read alimenté par un step amont → ok=false (anti-exfil)", () => {
  cleanupTestTools();
  // Deux lectures externes, mais la 2e CONSOMME la sortie de la 1re (depends_on).
  // Sa query (canal sortant) pourrait porter une donnée amont sensible → refus.
  upsertEntry({
    tool_id: `${TEST_PREFIX}read_local`,
    server_id: "test",
    description: "Local read (source) — pas de canal sortant",
    risk_level: "low",
    capabilities: [], // lecture locale : ni external_read ni credential_required
    requires_confirm: false,
    install_status: "ready",
  });
  upsertEntry({
    tool_id: `${TEST_PREFIX}search_out`,
    server_id: "test",
    description: "Outbound search (sink) — comme tavily/perplexity : credential_required SEUL",
    risk_level: "low",
    capabilities: ["credential_required"], // PAS external_read (= bootstrap gateway réel)
    requires_confirm: false,
    install_status: "ready",
  });
  const dag = [
    step({ index: 1, tool_id: `${TEST_PREFIX}read_local` }),
    step({ index: 2, tool_id: `${TEST_PREFIX}search_out`, depends_on: [1] }),
  ];
  const r = canAutoApprove(dag);
  assert.equal(r.ok, false, `chaîne lecture→sortant doit être refusée: ${JSON.stringify(r)}`);
  assert.equal(r.blockers!.length, 1);
  assert.equal(r.blockers![0]!.tool_id, `${TEST_PREFIX}search_out`);
  assert.match(r.blockers![0]!.reason, /exfil|sortant|amont/);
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

// --- E2E flow complet : create → planned → execute → done + audit -------

test("e2e auto-approve: read-only chain → planned + execute → done + audit", async () => {
  cleanupTestTools();
  upsertEntry({
    tool_id: `${TEST_PREFIX}fetch`,
    server_id: "test",
    description: "Read-only fetch",
    risk_level: "low",
    capabilities: ["external_read"],
    requires_confirm: false,
    install_status: "ready",
  });

  // Mock dispatcher : récupère les tool_ids exécutés, retourne ok pour chacun
  const dispatched: string[] = [];
  _setDispatchForTest((tool_id, _server_id, _args) => {
    dispatched.push(tool_id);
    return Promise.resolve({ ok: true, data: { mocked: true } });
  });

  try {
    const aiResponse = `Recherche read-only.

\`\`\`workflow
{
  "goal": "fetch info",
  "summary": "1 fetch read-only",
  "steps": [
    {"step": 1, "tool_id": "${TEST_PREFIX}fetch", "args": {"q": "x"}, "depends_on": []}
  ]
}
\`\`\``;

    // (1) Création avec enable_auto_approve=true → status=planned immédiat
    const attempt = tryCreateProposalFromMessage({
      user_id: "bibi",
      content: aiResponse,
      message_id: "msg-e2e-1",
      conversation_id: "conv-e2e-1",
      enable_auto_approve: true,
    });
    assert.equal(attempt.ok, true, `proposal create failed: ${JSON.stringify(attempt)}`);
    assert.equal(attempt.auto_approved, true, "should be auto-approved");
    const wfId = attempt.workflow!.id;
    assert.equal(getWorkflow(wfId)!.status, "planned", "should start in planned (no pending_approval)");

    // (2) Execute le workflow comme l'orchestrator fire-and-forget le ferait
    const result = await execute(wfId);
    assert.equal(result.ok, true, `execute failed: ${JSON.stringify(result)}`);

    // (3) Vérifie state final + dispatcher invoqué
    const wfFinal = getWorkflow(wfId)!;
    assert.equal(wfFinal.status, "done", `expected status=done, got ${wfFinal.status}`);
    assert.deepEqual(dispatched, [`${TEST_PREFIX}fetch`], "dispatcher should have run the read tool");

    // (4) Vérifie audit log entries : workflow.proposed + workflow.auto_approved
    const audits = db
      .prepare(
        "SELECT kind FROM audit_events WHERE json_extract(payload_json,'$.workflow_id')=? OR (kind LIKE 'workflow.%' AND ts > datetime('now','-10 seconds')) ORDER BY ts",
      )
      .all(wfId) as { kind: string }[];
    const kinds = new Set(audits.map((a) => a.kind));
    assert.ok(kinds.has("workflows.workflow.proposed") || kinds.has("workflow.proposed"),
      `expected workflow.proposed in audit. Got: ${[...kinds].join(",")}`);
    assert.ok(kinds.has("workflows.workflow.auto_approved") || kinds.has("workflow.auto_approved"),
      `expected workflow.auto_approved in audit. Got: ${[...kinds].join(",")}`);
  } finally {
    _setDispatchForTest(null);
    cleanupTestTools();
  }
});

test("e2e auto-approve: write step → pending_approval (pas d'execute auto)", async () => {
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

  const dispatched: string[] = [];
  _setDispatchForTest((tool_id) => {
    dispatched.push(tool_id);
    return Promise.resolve({ ok: true });
  });

  try {
    const aiResponse = `\`\`\`workflow
{"goal":"send","summary":"x","steps":[{"step":1,"tool_id":"${TEST_PREFIX}send","args":{},"depends_on":[]}]}
\`\`\``;
    const attempt = tryCreateProposalFromMessage({
      user_id: "bibi",
      content: aiResponse,
      message_id: "msg-e2e-2",
      conversation_id: "conv-e2e-2",
      enable_auto_approve: true,
    });
    assert.equal(attempt.ok, true);
    assert.equal(attempt.auto_approved, false, "external_write must NOT auto-approve");
    const wf = getWorkflow(attempt.workflow!.id)!;
    assert.equal(wf.status, "pending_approval");
    // L'orchestrator NE LANCE PAS execute() quand auto_approved=false.
    // Vérification : si on tente de l'appeler quand même, ça doit refuser
    // ou ne pas progresser le DAG (puisque status=pending_approval ≠ planned).
    const result = await execute(wf.id);
    // execute() retourne ok=false ou needs_human pour pending_approval.
    assert.notEqual(result.ok, true, "execute() should not progress a pending_approval workflow");
    assert.equal(dispatched.length, 0, "dispatcher should NOT have been invoked");
  } finally {
    _setDispatchForTest(null);
    cleanupTestTools();
  }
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

test("cohérence fiche ↔ auto-approve : un outil au canal sortant n'est jamais « réversible » sur la fiche", () => {
  cleanupTestTools();
  const reg = (tool_id: string, capabilities: string[]) => upsertEntry({
    tool_id, server_id: "test", description: "t", category: "search", risk_level: "low",
    capabilities: capabilities as Parameters<typeof upsertEntry>[0]["capabilities"], requires_confirm: false, install_status: "ready",
  });
  reg(`${TEST_PREFIX}local`, []);
  const cases = [[], ["external_read"], ["credential_required"], ["external_read", "credential_required"], ["rate_limited"]];
  try {
    cases.forEach((caps, i) => {
      const id = `${TEST_PREFIX}c${i}`;
      reg(id, caps);
      // Alimenté par un step amont : auto-approve refuse si l'outil a un canal sortant.
      const auto = canAutoApprove([step({ index: 0, tool_id: `${TEST_PREFIX}local` }), step({ index: 1, tool_id: id, depends_on: [0] })]);
      const outbound = auto.blockers?.some((b) => /canal sortant/.test(b.reason)) ?? false;
      const fiche = reversibleFromCapabilities(caps);
      const msg = `${caps.join(",")} : auto=${auto.reason} fiche=${fiche}`;
      if (outbound) assert.ok(!/^Oui/.test(fiche ?? ""), msg);
      if (caps.includes("external_read")) assert.ok(outbound && /^Non/.test(fiche ?? ""), msg);
    });
  } finally {
    cleanupTestTools();
  }
});

test("plusieurs IA proposent la même action au même tour : une seule demande d'accord", async () => {
  const { createConversation, insertMessage } = await import("../db.ts");
  cleanupTestTools();
  upsertEntry({ tool_id: `${TEST_PREFIX}search`, server_id: "test", description: "Read-only", risk_level: "low", requires_confirm: true, install_status: "ready" });
  const block = (q: string) => "```workflow\n" + JSON.stringify({ goal: "g", summary: "s", steps: [{ step: 1, tool_id: `${TEST_PREFIX}search`, args: { q }, depends_on: [] }] }) + "\n```";
  const conv = createConversation("doublons", "direct").id;
  const say = (role: "user" | "assistant", content: string) => insertMessage({ conversation_id: conv, role, author_id: role, author_name: role, content }).id;
  const propose = (content: string) => tryCreateProposalFromMessage({ user_id: "bibi", content, message_id: say("assistant", content), conversation_id: conv });
  say("user", "question 1");
  const first = propose(block("a"));
  assert.equal(first.ok, true);
  const second = propose(block("b")); // autre IA, mêmes outils, autres mots
  assert.equal(second.ok, false);
  assert.match(second.validation_error ?? "", /déjà proposée/);
  say("user", "question 2"); // nouveau tour : une nouvelle proposition est admise
  assert.equal(propose(block("c")).ok, true);
  cleanupTestTools();
});
