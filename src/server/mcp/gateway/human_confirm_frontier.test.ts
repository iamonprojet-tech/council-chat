// Frontières de la machine à confirmations : canonicalisation d'arguments
// contenant `undefined`, consommation d'un confirm inexistant, et capacité
// éphémère présentée sur un appel qui n'est pas le sien.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-gateway-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const hc = await import(
  "./human_confirm.ts"
);
const { db } = await import("../../db.ts");

beforeEach(() => {
  hc._resetForTest();
});

test("un `undefined` de tableau est signé comme `null`, jamais ignoré", () => {
  const pending = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: { targets: ["#general", undefined, "#ops"] },
    risk_level: "high",
    reason: "lab",
    server: "slack",
    conversationId: "conv-canon",
  });

  // La canonicalisation rend `undefined` en `null` : le trou du tableau est
  // signé explicitement, il ne disparaît pas de la charge utile.
  assert.equal(
    hc.verifyConfirmContext(
      { args: { targets: ["#general", null, "#ops"] }, server: "slack", conversationId: "conv-canon" },
      pending.args_signature,
    ),
    true,
  );
  // Supprimer l'entrée manquante change bien les arguments : signature refusée.
  assert.equal(
    hc.verifyConfirmContext(
      { args: { targets: ["#general", "#ops"] }, server: "slack", conversationId: "conv-canon" },
      pending.args_signature,
    ),
    false,
  );
});

test("consommer un confirm inexistant échoue sans inventer de statut", () => {
  const consumed = hc.consumeApprovedConfirm("00000000-0000-4000-8000-000000000000", "bibi");
  assert.equal(consumed.ok, false);
  assert.equal(consumed.receipt, undefined);
  assert.match(String(consumed.error), /non consommable \(status=introuvable\)/);

  // Un confirm réel mais non approuvé rapporte SON statut, pas « introuvable ».
  const pending = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: {},
    risk_level: "high",
    reason: "lab",
    server: "slack",
    conversationId: "conv-status",
  });
  const tooEarly = hc.consumeApprovedConfirm(pending.id, "bibi");
  assert.equal(tooEarly.ok, false);
  assert.equal(tooEarly.receipt, undefined);
  assert.match(String(tooEarly.error), /non consommable \(status=pending\)/);
});

test("une capacité de dispatch présentée sur un autre outil est brûlée sans effet", () => {
  const pending = hc.createPendingConfirm({
    user_id: "bibi",
    tool_id: "slack.post_message",
    args: { channel: "#ops" },
    risk_level: "high",
    reason: "lab",
    server: "slack",
    conversationId: "conv-receipt",
  });
  assert.equal(hc.decideConfirm(pending.id, "bibi", "approved").ok, true);
  const consumed = hc.consumeApprovedConfirm(pending.id, "bibi");
  assert.equal(consumed.ok, true);
  const receipt = consumed.receipt!;
  assert.ok(receipt);

  const call = {
    user_id: "bibi",
    args: { channel: "#ops" },
    server: "slack",
    conversationId: "conv-receipt",
  };
  // Le receipt ne vaut que pour l'appel exact qui l'a produit.
  assert.equal(hc.useApprovedDispatchReceipt(receipt, { ...call, tool_id: "slack.list_channels" }), false);
  // …et la tentative invalide l'a déjà brûlé : le bon appel ne le rattrape pas.
  assert.equal(hc.useApprovedDispatchReceipt(receipt, { ...call, tool_id: "slack.post_message" }), false);
});

test("l'expiration relit le statut après une décision ou suppression concurrente", () => {
  const makeExpired = (tool_id: string) => {
    const pending = hc.createPendingConfirm({
      user_id: "bibi",
      tool_id,
      args: {},
      risk_level: "high",
      reason: "course CAS déterministe",
    });
    const changed = db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
      .run(new Date(Date.now() - 60_000).toISOString(), pending.id);
    assert.equal(changed.changes, 1);
    return pending.id;
  };

  const decidedId = makeExpired("race.expire.decided");
  const deletedId = makeExpired("race.expire.deleted");
  db.exec(`
    CREATE TRIGGER coverage_confirm_decided_race
    BEFORE UPDATE OF status ON tools_pending_confirm
    WHEN OLD.id = '${decidedId}' AND OLD.status IN ('pending', 'approved')
    BEGIN
      UPDATE tools_pending_confirm SET status='denied' WHERE id=OLD.id;
      SELECT RAISE(IGNORE);
    END;
    CREATE TRIGGER coverage_confirm_deleted_race
    BEFORE UPDATE OF status ON tools_pending_confirm
    WHEN OLD.id = '${deletedId}' AND OLD.status IN ('pending', 'approved')
    BEGIN
      DELETE FROM tools_pending_confirm WHERE id=OLD.id;
      SELECT RAISE(IGNORE);
    END;
  `);
  try {
    assert.equal(hc.getPendingConfirm(decidedId)?.status, "denied");
    assert.equal(hc.getPendingConfirm(deletedId)?.status, "expired");
    assert.equal(hc.getPendingConfirm(deletedId), null);
  } finally {
    db.exec(`
      DROP TRIGGER coverage_confirm_deleted_race;
      DROP TRIGGER coverage_confirm_decided_race;
    `);
  }
});
