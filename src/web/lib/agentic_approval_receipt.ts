export type AgenticApprovalDecision = "approved" | "denied";

export interface AgenticApprovalReceipt {
  run_id: string;
  tool_id: string;
  decision: AgenticApprovalDecision;
  status: string;
}

interface RunWithReceipt {
  id: string;
  approval_receipt?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseReceipt(value: unknown): AgenticApprovalReceipt | null {
  const receipt = asRecord(value);
  if (!receipt) return null;
  if (typeof receipt.run_id !== "string" || receipt.run_id.length === 0) return null;
  if (typeof receipt.tool_id !== "string" || receipt.tool_id.length === 0) return null;
  if (receipt.decision !== "approved" && receipt.decision !== "denied") return null;
  if (typeof receipt.status !== "string" || receipt.status.length === 0) return null;
  return {
    run_id: receipt.run_id,
    tool_id: receipt.tool_id,
    decision: receipt.decision,
    status: receipt.status,
  };
}

/** Valide le reçu et sa cohérence avec l'enveloppe renvoyée par POST /approve. */
export function approvalReceiptFromResponse(value: unknown): AgenticApprovalReceipt | null {
  const response = asRecord(value);
  if (!response) return null;
  const receipt = parseReceipt(response.approval_receipt);
  if (!receipt) return null;
  if (response.run_id !== receipt.run_id) return null;
  if (response.decision !== receipt.decision) return null;
  if (response.status !== receipt.status) return null;
  return receipt;
}

/** Réhydrate les reçus persistés inclus dans le listing des runs. */
export function mergeApprovalReceipts(
  current: Record<string, AgenticApprovalReceipt>,
  runs: RunWithReceipt[],
): Record<string, AgenticApprovalReceipt> {
  const next = { ...current };
  for (const run of runs) {
    const receipt = parseReceipt(run.approval_receipt);
    if (receipt && receipt.run_id === run.id) next[run.id] = receipt;
  }
  return next;
}
