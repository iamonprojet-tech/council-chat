// PR-AGENCY v0.93.0 — Tests parser proposal + safety + anti-substitution.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseWorkflowProposal,
  hashSteps,
  canonicalJson,
  type ParseResult,
} from "./proposal.ts";
import { tryCreateProposalFromMessage } from "./from_chat.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { db } from "../db.ts";
import { _resetForTest, getWorkflow, updateWorkflow } from "./store.ts";

function asSuccess(r: ParseResult | null): { goal: string; summary: string; steps: unknown[]; payload_sha256: string } {
  assert.ok(r !== null, "expected a result");
  assert.equal(r!.ok, true, `expected ok, got ${JSON.stringify(r)}`);
  return (r as { ok: true; proposal: { goal: string; summary: string; steps: unknown[]; payload_sha256: string } }).proposal;
}

// --- parseWorkflowProposal ---------------------------------------------------

test("parseWorkflowProposal: args input_step absent de depends_on → rejet (fix audit)", () => {
  const wf = (steps: unknown[]): string =>
    "```workflow\n" + JSON.stringify({ goal: "g", summary: "s", steps }) + "\n```";
  // step 2 référence la sortie de step 1 SANS la déclarer dans depends_on → rejet.
  const bad = parseWorkflowProposal(wf([
    { step: 1, tool_id: "t.a", args: {}, depends_on: [] },
    { step: 2, tool_id: "t.b", args: { input_step: 1 }, depends_on: [] },
  ]));
  assert.ok(bad !== null && bad.ok === false, "doit être rejeté");
  assert.match((bad as { ok: false; reason: string }).reason, /depends_on/);
  // Avec la dépendance déclarée → accepté.
  const good = parseWorkflowProposal(wf([
    { step: 1, tool_id: "t.a", args: {}, depends_on: [] },
    { step: 2, tool_id: "t.b", args: { input_step: 1 }, depends_on: [1] },
  ]));
  assert.ok(good !== null && good.ok === true, "doit être accepté");
  // STRICT (cross-review) : input_step=true ne doit PAS être coercé en 1.
  const coerced = parseWorkflowProposal(wf([
    { step: 1, tool_id: "t.a", args: {}, depends_on: [] },
    { step: 2, tool_id: "t.b", args: { input_step: true }, depends_on: [1] },
  ]));
  assert.ok(coerced !== null && coerced.ok === false, "input_step=true doit être rejeté (pas de coercition)");
});

test("parseWorkflowProposal: aucun bloc → null", () => {
  const r = parseWorkflowProposal("juste du texte sans bloc workflow");
  assert.equal(r, null);
});

test("parseWorkflowProposal: bloc workflow valide minimal", () => {
  const text = `voici ce que je propose

\`\`\`workflow
{
  "goal": "envoyer un message Telegram",
  "summary": "Telegram hello",
  "steps": [
    {"step": 1, "tool_id": "telegram.send_message", "args": {"text": "salut"}, "depends_on": []}
  ]
}
\`\`\``;
  const p = asSuccess(parseWorkflowProposal(text));
  assert.equal(p.goal, "envoyer un message Telegram");
  assert.equal(p.summary, "Telegram hello");
  assert.equal(p.steps.length, 1);
  assert.match(p.payload_sha256, /^[a-f0-9]{64}$/);
});

test("parseWorkflowProposal: tolère fence ```json workflow", () => {
  const text = "\n```json workflow\n{\"goal\":\"x\",\"summary\":\"y\",\"steps\":[{\"step\":1,\"tool_id\":\"t.a\",\"args\":{},\"depends_on\":[]}]}\n```";
  const p = asSuccess(parseWorkflowProposal(text));
  assert.equal(p.goal, "x");
});

test("parseWorkflowProposal: garde uniquement le DERNIER bloc", () => {
  const text = `exemple :
\`\`\`workflow
{"goal":"a","summary":"a","steps":[{"step":1,"tool_id":"t.x","args":{},"depends_on":[]}]}
\`\`\`

ma vraie proposition :
\`\`\`workflow
{"goal":"FINAL","summary":"FINAL","steps":[{"step":1,"tool_id":"t.y","args":{},"depends_on":[]}]}
\`\`\``;
  const p = asSuccess(parseWorkflowProposal(text));
  assert.equal(p.goal, "FINAL");
});

test("parseWorkflowProposal: JSON malformé dans bloc workflow → erreur explicite", () => {
  const text = "```workflow\n{ not valid json\n```";
  const r = parseWorkflowProposal(text);
  assert.ok(r !== null);
  assert.equal(r!.ok, false);
});

test("parseWorkflowProposal: bloc json non-workflow malformé → null (silent)", () => {
  // Un bloc ```json``` quelconque qui ne contient pas un workflow valide ne
  // doit pas générer d'erreur — c'est juste un bloc de données.
  const text = "voici du JSON :\n```json\n{ malformed\n```";
  const r = parseWorkflowProposal(text);
  // Reasonably: should fail because parse breaks. We accept either null
  // (treated as non-workflow JSON) OR a parse error. Both are safe.
  assert.ok(r === null || (r !== null && r.ok === false));
});

test("parseWorkflowProposal: schema invalide (steps manquant) → erreur", () => {
  const text = "```workflow\n{\"goal\":\"x\",\"summary\":\"y\"}\n```";
  const r = parseWorkflowProposal(text);
  assert.ok(r !== null && r.ok === false);
});

test("parseWorkflowProposal: tool_id vide → erreur", () => {
  const text = "```workflow\n{\"goal\":\"x\",\"summary\":\"y\",\"steps\":[{\"step\":1,\"tool_id\":\"\",\"args\":{},\"depends_on\":[]}]}\n```";
  const r = parseWorkflowProposal(text);
  assert.ok(r !== null && r.ok === false);
});

test("parseWorkflowProposal: depends_on vers step future → erreur", () => {
  const text = "```workflow\n{\"goal\":\"x\",\"summary\":\"y\",\"steps\":[{\"step\":1,\"tool_id\":\"t.a\",\"args\":{},\"depends_on\":[2]},{\"step\":2,\"tool_id\":\"t.b\",\"args\":{},\"depends_on\":[]}]}\n```";
  const r = parseWorkflowProposal(text);
  assert.ok(r !== null && r.ok === false);
});

test("parseWorkflowProposal: max 20 steps", () => {
  const steps = Array.from({ length: 21 }, (_, i) => ({
    step: i + 1, tool_id: `t.s${i}`, args: {}, depends_on: [],
  }));
  const text = "```workflow\n" + JSON.stringify({ goal: "x", summary: "y", steps }) + "\n```";
  const r = parseWorkflowProposal(text);
  assert.ok(r !== null && r.ok === false);
});

// --- canonicalJson / hashSteps -----------------------------------------------

test("canonicalJson: clés triées stable même si ordre source diffère", () => {
  const a = canonicalJson({ b: 1, a: 2, c: { z: 1, y: 2 } });
  const b = canonicalJson({ a: 2, b: 1, c: { y: 2, z: 1 } });
  assert.equal(a, b);
});

test("hashSteps: deterministe", () => {
  const steps = [
    { step: 1, tool_id: "t.a", args: { x: 1, y: 2 }, depends_on: [] },
    { step: 2, tool_id: "t.b", args: { foo: "bar" }, depends_on: [1] },
  ];
  const h1 = hashSteps(steps);
  const h2 = hashSteps([...steps]);
  assert.equal(h1, h2);
  assert.match(h1, /^[a-f0-9]{64}$/);
});

test("hashSteps: change si un args est modifié", () => {
  const a = hashSteps([{ step: 1, tool_id: "t.a", args: { x: 1 }, depends_on: [] }]);
  const b = hashSteps([{ step: 1, tool_id: "t.a", args: { x: 2 }, depends_on: [] }]);
  assert.notEqual(a, b);
});

// --- tryCreateProposalFromMessage --------------------------------------------

function withTestTool(tool_id: string, fn: () => void): void {
  upsertEntry({
    tool_id,
    server_id: tool_id.split(".")[0]!,
    description: "test tool",
    risk_level: "low",
    requires_confirm: false,
    install_status: "ready",
  });
  try { fn(); } finally {
    db.prepare("DELETE FROM tools_registry WHERE tool_id = ?").run(tool_id);
  }
}

test("tryCreateProposalFromMessage: tool inconnu → validation_error, pas de workflow créé", () => {
  _resetForTest();
  const content = "```workflow\n" + JSON.stringify({
    goal: "x", summary: "y",
    steps: [{ step: 1, tool_id: "doesnotexist.foo", args: {}, depends_on: [] }],
  }) + "\n```";
  const r = tryCreateProposalFromMessage({
    user_id: "bibi",
    content,
    message_id: "m1",
    conversation_id: "c1",
  });
  assert.equal(r.ok, false);
  assert.ok((r.validation_error ?? "").includes("doesnotexist.foo"));
});

test("tryCreateProposalFromMessage: tool PENDING → validation_error, pas de workflow créé", () => {
  _resetForTest();
  upsertEntry({
    tool_id: "test.pending.tool",
    server_id: "test",
    description: "pending",
    risk_level: "low",
    install_status: "pending",
  });
  const content = "```workflow\n" + JSON.stringify({
    goal: "x", summary: "y",
    steps: [{ step: 1, tool_id: "test.pending.tool", args: {}, depends_on: [] }],
  }) + "\n```";
  const r = tryCreateProposalFromMessage({
    user_id: "bibi",
    content,
    message_id: "m-pending",
    conversation_id: "c1",
  });
  assert.equal(r.ok, false);
  assert.match(r.validation_error ?? "", /test\.pending\.tool \(pending\)/);
  db.prepare("DELETE FROM tools_registry WHERE tool_id = ?").run("test.pending.tool");
});

test("tryCreateProposalFromMessage: requires_confirm overridé par registry (B2)", () => {
  _resetForTest();
  // Tool marqué requires_confirm=true en DB ; même si l'IA omet le flag,
  // le workflow créé DOIT avoir requires_confirm=true sur la step.
  upsertEntry({
    tool_id: "test.dangerous.act",
    server_id: "test",
    description: "irreversible",
    risk_level: "high",
    requires_confirm: true,
    install_status: "ready",
  });
  const content = "```workflow\n" + JSON.stringify({
    goal: "x", summary: "y",
    steps: [{ step: 1, tool_id: "test.dangerous.act", args: {}, depends_on: [] }],
  }) + "\n```";
  const r = tryCreateProposalFromMessage({
    user_id: "bibi", content, message_id: "m2", conversation_id: "c1",
  });
  assert.equal(r.ok, true);
  assert.equal(r.workflow!.dag[0]!.requires_confirm, true);
  assert.equal(r.workflow!.status, "pending_approval");
  assert.ok(r.workflow!.payload_sha256);
  assert.ok(r.workflow!.expires_at);
  db.prepare("DELETE FROM tools_registry WHERE tool_id = ?").run("test.dangerous.act");
});

test("tryCreateProposalFromMessage: payload_sha256 stocké == hashSteps(dag)", () => {
  _resetForTest();
  withTestTool("test.hash.tool", () => {
    const content = "```workflow\n" + JSON.stringify({
      goal: "x", summary: "y",
      steps: [{ step: 1, tool_id: "test.hash.tool", args: { a: 1 }, depends_on: [] }],
    }) + "\n```";
    const r = tryCreateProposalFromMessage({
      user_id: "bibi", content, message_id: "m3", conversation_id: "c1",
    });
    assert.equal(r.ok, true);
    const recomputed = hashSteps(r.workflow!.dag.map((s) => ({
      step: s.index, tool_id: s.tool_id, args: s.args, depends_on: s.depends_on,
    })));
    assert.equal(recomputed, r.workflow!.payload_sha256);
  });
});

test("anti-substitution: si dag_json est modifié, le hash recalculé diverge", () => {
  _resetForTest();
  withTestTool("test.sub.a", () => {
    const content = "```workflow\n" + JSON.stringify({
      goal: "x", summary: "y",
      steps: [{ step: 1, tool_id: "test.sub.a", args: { msg: "hello" }, depends_on: [] }],
    }) + "\n```";
    const r = tryCreateProposalFromMessage({
      user_id: "bibi", content, message_id: "m4", conversation_id: "c1",
    });
    assert.equal(r.ok, true);
    const originalHash = r.workflow!.payload_sha256!;

    // Simulons un tampering : modifie le dag_json (ce que l'endpoint approve
    // utilise pour recalculer le hash).
    const tamperedDag = [{
      index: 1, tool_id: "test.sub.a",
      args: { msg: "EVIL" }, depends_on: [], description: "x", requires_confirm: false,
    }];
    db.prepare("UPDATE workflows SET dag_json=? WHERE id=?")
      .run(JSON.stringify(tamperedDag), r.workflow!.id);

    const wf = getWorkflow(r.workflow!.id)!;
    const recomputed = hashSteps(wf.dag.map((s) => ({
      step: s.index, tool_id: s.tool_id, args: s.args, depends_on: s.depends_on,
    })));
    assert.notEqual(recomputed, originalHash, "hash should diverge after dag_json tampering");
  });
});
