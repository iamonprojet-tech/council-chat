import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeApprovalDecision } from "./approval_decision.ts";

test("approuve UNIQUEMENT sur 'approved'/'approve' explicite", () => {
  assert.equal(normalizeApprovalDecision("approved"), "approved");
  assert.equal(normalizeApprovalDecision("approve"), "approved");
});

test("FAIL-CLOSED : tout le reste → 'denied'", () => {
  // Body vide / champ absent / malformé / typo / casse / valeurs de refus.
  for (const raw of [undefined, null, "", "denied", "reject", "rejected", "Approved", "APPROVE", "ok", "yes", "true", true, 1, {}]) {
    assert.equal(normalizeApprovalDecision(raw as unknown), "denied", `raw=${JSON.stringify(raw)} doit être denied`);
  }
});
