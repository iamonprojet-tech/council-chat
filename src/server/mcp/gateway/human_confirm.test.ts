// PR-OMEGA PR-1 — human_confirm tests.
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
