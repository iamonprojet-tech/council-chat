import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  approvalReceiptFromResponse,
  mergeApprovalReceipts,
  type AgenticApprovalReceipt,
} from "./agentic_approval_receipt.ts";

const PANEL = new URL("../components/AgenticRunsPanel.tsx", import.meta.url);

const receipt: AgenticApprovalReceipt = {
  run_id: "run-1",
  tool_id: "github.create_issue",
  decision: "approved",
  status: "done",
};

test("la réponse complète du POST produit un reçu lié au même run et outil", () => {
  assert.deepEqual(approvalReceiptFromResponse({
    ok: true,
    run_id: "run-1",
    status: "done",
    decision: "approved",
    approval_receipt: receipt,
    tool_events: [{ seq: 1 }],
  }), receipt);

  assert.equal(approvalReceiptFromResponse({
    run_id: "run-2",
    status: "done",
    decision: "approved",
    approval_receipt: receipt,
  }), null, "un reçu d'un autre run est rejeté");

  assert.equal(approvalReceiptFromResponse({
    ok: true,
    run_id: "run-1",
    status: "done",
    decision: "pending",
    approval_receipt: { ...receipt, decision: "pending" },
  }), null, "une décision hors contrat est rejetée");
});

test("les reçus persistés par le listing reconstruisent l'état après refresh", () => {
  const merged = mergeApprovalReceipts({}, [
    { id: "run-1", approval_receipt: receipt },
    { id: "run-2", approval_receipt: null },
  ]);
  assert.deepEqual(merged, { "run-1": receipt });
});

test("le panneau ouvre le même run, recharge ses événements et affiche le reçu", () => {
  const source = readFileSync(PANEL, "utf8");
  assert.match(source, /approvalReceiptFromResponse/);
  assert.match(source, /setExpanded\(receipt\.run_id\)/);
  assert.match(source, /await loadDetail\(receipt\.run_id\)/);
  assert.match(source, /Reçu d.approbation/u);
  assert.match(source, /receipt\.run_id/u);
  assert.match(source, /receipt\.tool_id/u);
  assert.match(source, /receipt\.decision/u);
  assert.match(source, /receipt\.status/u);
});
