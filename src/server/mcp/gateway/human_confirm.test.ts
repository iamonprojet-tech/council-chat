// PR-OMEGA PR-1 — human_confirm tests.
import { createHmac } from "node:crypto";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-gateway-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const hc = await import("./human_confirm.ts");
const { db } = await import("../../db.ts");

beforeEach(() => {
  hc._resetForTest();
});

test("createPendingConfirm inserts row with TTL 15min", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "stripe.charge",
    args: { amount: 1000, currency: "eur" },
    risk_level: "high",
    reason: "monetary",
  });
  assert.equal(p.status, "pending");
  assert.equal(p.user_id, "bibi");
  assert.equal(p.risk_level, "high");
  const expiresIn = Date.parse(p.expires_at) - Date.now();
  // ~ 15 min ± 5s
  assert.ok(expiresIn > 14 * 60_000, "expires_at trop tôt");
  assert.ok(expiresIn < 16 * 60_000, "expires_at trop tard");
});

test("confirm context server+conversationId bound in signature", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    server: "mcp:lab",
    conversationId: "conv-a",
    risk_level: "high",
    reason: "test",
  });
  const reloaded = hc.getPendingConfirm(p.id);
  assert.equal(reloaded?.server, "mcp:lab");
  assert.equal(reloaded?.conversationId, "conv-a");
  assert.equal(
    hc.verifyConfirmContext({ args: { a: 1 }, server: "mcp:lab", conversationId: "conv-a" }, reloaded!.args_signature),
    true,
  );
  assert.equal(
    hc.verifyConfirmContext({ args: { a: 1 }, server: "mcp:other", conversationId: "conv-a" }, reloaded!.args_signature),
    false,
  );
  assert.equal(
    hc.verifyConfirmContext({ args: { a: 1 }, server: "mcp:lab", conversationId: "conv-b" }, reloaded!.args_signature),
    false,
  );
  assert.equal(hc.verifyArgsSignature({ a: 1 }, reloaded!.args_signature), false);
});

test("verifyArgsSignature roundtrip", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1, b: "hello" },
    risk_level: "medium",
    reason: "test",
  });
  const reloaded = hc.getPendingConfirm(p.id);
  assert.ok(reloaded);
  assert.equal(
    hc.verifyArgsSignature({ a: 1, b: "hello" }, reloaded!.args_signature),
    true,
  );
  assert.equal(
    hc.verifyArgsSignature({ a: 2, b: "hello" }, reloaded!.args_signature),
    false,
  );
});

test("la signature est stable quel que soit l'ordre des clés JSON", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { z: 1, nested: { y: 2, x: 3 }, list: [{ b: 2, a: 1 }] },
    risk_level: "medium",
    reason: "test",
  });
  const reloaded = hc.getPendingConfirm(p.id);
  assert.ok(reloaded);
  assert.equal(
    hc.verifyArgsSignature(
      { list: [{ a: 1, b: 2 }], nested: { x: 3, y: 2 }, z: 1 },
      reloaded.args_signature,
    ),
    true,
  );
  assert.equal(
    hc.verifyArgsSignature(
      { list: [{ a: 1, b: 99 }], nested: { x: 3, y: 2 }, z: 1 },
      reloaded.args_signature,
    ),
    false,
  );
});

test("une confirmation émise avant la canonicalisation reste valide pendant son TTL", () => {
  const args = { z: 1, a: 2 };
  const legacySignature = createHmac("sha256", Buffer.from(process.env.BOBY_GATEWAY_KEY!, "hex"))
    .update(JSON.stringify({ args, server: "", conversationId: "" }))
    .digest("hex");
  assert.equal(hc.verifyArgsSignature(args, legacySignature), true);
});

test("une ancienne signature args-only sans contexte est refusée", () => {
  const args = { z: 1, a: 2 };
  const legacySignature = createHmac("sha256", Buffer.from(process.env.BOBY_GATEWAY_KEY!, "hex"))
    .update(JSON.stringify(args))
    .digest("hex");
  assert.equal(hc.verifyArgsSignature(args, legacySignature), false);
});

test("decideConfirm transitions pending → approved", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  const r = hc.decideConfirm(p.id, "bibi", "approved");
  assert.equal(r.ok, true);
  assert.equal(r.final, "approved");
  const after = hc.getPendingConfirm(p.id);
  assert.equal(after?.status, "approved");
});

test("decideConfirm transitions pending → denied", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  const r = hc.decideConfirm(p.id, "bibi", "denied");
  assert.equal(r.ok, true);
  assert.equal(r.final, "denied");
});

test("decideConfirm rejects user mismatch", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  const r = hc.decideConfirm(p.id, "guest", "approved");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /user mismatch/);
});

test("decideConfirm cannot re-decide", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  hc.decideConfirm(p.id, "bibi", "approved");
  const r = hc.decideConfirm(p.id, "bibi", "denied");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /already approved/);
});

test("consumeApprovedConfirm : single-use (approved → used), rejeu refusé (fix replay)", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "stripe.charge",
    args: { amount: 1000 },
    risk_level: "high",
    reason: "monetary",
  });
  hc.decideConfirm(p.id, "bibi", "approved");
  // 1re consommation → OK, transition vers "used".
  const c1 = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.equal(c1.ok, true);
  assert.equal(hc.getPendingConfirm(p.id)?.status, "used");
  // Rejeu du même confirm_id → refusé (plus "approved").
  const c2 = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.equal(c2.ok, false);
  assert.match(c2.error ?? "", /non consommable|used/);
});

test("reçu de dispatch : lié au contexte exact et brûlé au premier usage", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "telegram.send_message",
    args: { chat_id: 42, text: "une fois" },
    server: "telegram",
    conversationId: "workflow:wf-receipt",
    risk_level: "high",
    reason: "external_write",
  });
  assert.equal(hc.decideConfirm(p.id, "bibi", "approved").ok, true);
  const consumed = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.equal(consumed.ok, true);
  assert.ok(consumed.receipt);
  const exact = {
    user_id: "bibi",
    tool_id: "telegram.send_message",
    args: { chat_id: 42, text: "une fois" },
    server: "telegram",
    conversationId: "workflow:wf-receipt",
  };
  assert.equal(hc.useApprovedDispatchReceipt(consumed.receipt, exact), true);
  assert.equal(hc.useApprovedDispatchReceipt(consumed.receipt, exact), false, "rejeu en mémoire refusé");
});

test("reçu de dispatch : des arguments altérés sont refusés et brûlent la preuve", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: { channel: "C1", text: "original" },
    server: "slack",
    conversationId: "conv-receipt",
    risk_level: "high",
    reason: "external_write",
  });
  hc.decideConfirm(p.id, "bibi", "approved");
  const consumed = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.ok(consumed.receipt);
  assert.equal(hc.useApprovedDispatchReceipt(consumed.receipt, {
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: { channel: "C1", text: "altéré" },
    server: "slack",
    conversationId: "conv-receipt",
  }), false);
  assert.equal(hc.useApprovedDispatchReceipt(consumed.receipt, {
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: { channel: "C1", text: "original" },
    server: "slack",
    conversationId: "conv-receipt",
  }), false, "une preuve présentée avec un contexte invalide ne peut pas être réessayée");
});

test("consumeApprovedConfirm : refuse un confirm jamais approuvé (pending)", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  const c = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.equal(c.ok, false); // status=pending → non consommable
  assert.equal(hc.getPendingConfirm(p.id)?.status, "pending");
});

test("getPendingConfirm auto-expires past-TTL rows", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.y",
    args: { a: 1 },
    risk_level: "high",
    reason: "test",
  });
  // force expires_at into the past
  db.prepare(
    "UPDATE tools_pending_confirm SET expires_at=? WHERE id=?",
  ).run(new Date(Date.now() - 1000).toISOString(), p.id);
  const r = hc.getPendingConfirm(p.id);
  assert.equal(r?.status, "expired");
});

test("consumeApprovedConfirm refuse aussi une approbation expirée", () => {
  const p = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "x.expired-approved",
    args: { a: 1 },
    risk_level: "high",
    reason: "test TTL après décision",
  });
  assert.equal(hc.decideConfirm(p.id, "bibi", "approved").ok, true);
  db.prepare(
    "UPDATE tools_pending_confirm SET expires_at=? WHERE id=?",
  ).run(new Date(Date.now() - 1000).toISOString(), p.id);

  const consumed = hc.consumeApprovedConfirm(p.id, "bibi");
  assert.equal(consumed.ok, false);
  assert.match(consumed.error ?? "", /expired|non consommable/);
  assert.equal(hc.getPendingConfirm(p.id)?.status, "expired");
});

test("listPendingForUser returns only pending of that user", () => {
  hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "a.b",
    args: {},
    risk_level: "low",
    reason: "test",
  });
  const px = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "c.d",
    args: {},
    risk_level: "low",
    reason: "test",
  });
  hc.createPendingConfirm({
    user_id: "guest",
    tool_id: "x.y",
    args: {},
    risk_level: "low",
    reason: "test",
  });
  hc.decideConfirm(px.id, "bibi", "approved");
  const list = hc.listPendingForUser("bibi");
  assert.equal(list.length, 1);
  assert.equal(list[0].tool_id, "a.b");
});
