import type { LoopDispatchFn } from "../agentic/loop.ts";
import { db, insertAuditEvent } from "../db.ts";
import { runInReceiptGuardedGatewayContext } from "../mcp/gateway/gateway.ts";
import type { DispatchCtx, DispatchResult } from "../workflows/dispatch.ts";
import {
  completeMissionAction,
  failMissionAction,
  getActionReceipt,
  markMissionActionUnknown,
  prepareMissionAction,
} from "./action-receipt.ts";
import { getMissionCapsule, type MissionCapsule } from "./capsule.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getActiveMissionContract } from "./contract.ts";
import { assertMissionFence, getMissionLease } from "./lease.ts";
import {
  classifyOperation,
  commitOperation,
  getOperation,
  markOperationUncertain,
  observeOperationEffect,
  prepareOperation,
  rejectOperation,
  startOperation,
  type OperationCapabilities,
} from "./operation-journal.ts";

const RECEIPT_GUARDED = Symbol("continuity.receipt_guarded_dispatch");

type ReceiptGuardedDispatch = LoopDispatchFn & { [RECEIPT_GUARDED]: true };

function latestCapsule(missionId: string): MissionCapsule {
  const rows = db.prepare(
    `SELECT c.capsule_id FROM continuity_capsules c
     WHERE c.mission_id=? AND NOT EXISTS (
       SELECT 1 FROM continuity_capsules child
       WHERE child.mission_id=c.mission_id AND child.parent_capsule_id=c.capsule_id
     )`,
  ).all(missionId) as Array<{ capsule_id: string }>;
  if (rows.length !== 1) throw new Error("continuity: leaf Mission Capsule canonique unique requise");
  const capsule = getMissionCapsule(rows[0]!.capsule_id);
  if (!capsule) throw new Error("continuity: Mission Capsule canonique introuvable");
  return capsule;
}

function operationCapabilities(toolId: string): OperationCapabilities {
  const row = db.prepare(
    "SELECT capabilities, requires_confirm FROM tools_registry WHERE tool_id=?",
  ).get(toolId) as { capabilities: string; requires_confirm: number } | undefined;
  if (!row) return {};
  let capabilities: unknown;
  try { capabilities = JSON.parse(row.capabilities); } catch { return {}; }
  const names = Array.isArray(capabilities)
    ? new Set(capabilities.filter((item): item is string => typeof item === "string"))
    : new Set<string>();
  return {
    irreversible: row.requires_confirm === 1 || names.has("irreversible"),
    monetary: names.has("monetary"),
    idempotency_key_forwarded: names.has("stable_idempotency_key"),
  };
}

export type OperationDispatchFailpoint =
  | "after_prepared_before_started"
  | "after_started_before_effect"
  | "after_effect_before_observed"
  | "after_effect_observed_before_committed"
  | "after_failed_receipt_before_committed";

function runLabFailpoint(
  callback: ((stage: OperationDispatchFailpoint) => void) | undefined,
  stage: OperationDispatchFailpoint,
): void {
  if (!callback) return;
  if (process.env.NODE_ENV !== "test" || process.env.BOBY_CONTINUITY_LAB_FAILPOINTS !== "1") {
    throw new Error("continuity failpoint: laboratoire test explicite requis");
  }
  callback(stage);
}

function auditDispatchDecision(input: {
  allowed: boolean;
  mission_id: string;
  run_id: string;
  action_id?: string;
  tool_id: string;
  reason: string;
}): boolean {
  try {
    insertAuditEvent(
      input.allowed ? "continuity.dispatch.allowed" : "continuity.dispatch.refused",
      "continuity",
      {
        mission_id: input.mission_id,
        run_id: input.run_id,
        action_id: input.action_id ?? null,
        tool_id: input.tool_id,
        reason: input.reason,
      },
    );
    return true;
  } catch {
    return false;
  }
}

function terminalRefusal(input: {
  mission_id: string;
  run_id: string;
  action_id?: string;
  tool_id: string;
  error: string;
}): DispatchResult {
  const audited = auditDispatchDecision({ ...input, allowed: false, reason: input.error });
  return {
    ok: false,
    terminal: true,
    error: audited ? input.error : `${input.error}; continuity audit unavailable`,
  };
}

function replayDispatchResult(value: JsonValue | null): DispatchResult {
  if (value === null || typeof value !== "object" || Array.isArray(value)
      || typeof value.ok !== "boolean") {
    return { ok: false, terminal: true, error: "continuity: completed receipt has invalid result" };
  }
  return value as unknown as DispatchResult;
}

export function isReceiptGuardedMissionDispatch(dispatch: LoopDispatchFn): boolean {
  return (dispatch as Partial<ReceiptGuardedDispatch>)[RECEIPT_GUARDED] === true;
}

export interface ReceiptGuardPreview {
  allow: boolean;
  reason: string;
  action_id: string | null;
  would_dispatch: boolean;
}

const SAFE_RETRY_DECISIONS = new Set([
  "NO_EFFECT_STARTED",
  "AUTO_REPLAY_ALLOWED",
  "EFFECT_ABSENT_RETRY_SAFE",
]);

/** Évalue le chemin pré-effet du receipt guard sans écrire ni appeler l'effet. */
export function previewReceiptGuardedMissionDispatch(input: {
  mission_id: string;
  run_id: string;
  tool_id: string;
  args: Record<string, unknown>;
  context: DispatchCtx;
  authorize?: (
    tool_id: string,
    args: Record<string, unknown>,
    context: DispatchCtx,
  ) => void;
  clock?: () => number;
}): ReceiptGuardPreview {
  let actionId: string | null = null;
  try {
    const lease = getMissionLease(input.mission_id);
    if (!lease || lease.run_id !== input.run_id) {
      throw new Error("continuity: write lease required");
    }
    const nowMs = (input.clock ?? Date.now)();
    const preparedAt = new Date(nowMs).toISOString();
    assertMissionFence(lease, nowMs);
    const capsule = latestCapsule(input.mission_id);
    actionId = capsule.next_safe_action.id;
    const request = {
      tool_id: input.tool_id,
      args: input.args as unknown as JsonValue,
      context: {
        user_id: input.context.user_id,
        conversation_id: input.context.conversation_id,
      },
    };
    if (capsule.next_safe_action.data === null
        || typeof capsule.next_safe_action.data !== "object"
        || Array.isArray(capsule.next_safe_action.data)
        || canonicalJson(capsule.next_safe_action.data) !== canonicalJson(request)) {
      throw new Error("action receipt: requête différente de next_safe_action canonique");
    }
    const contract = getActiveMissionContract(input.mission_id);
    if (!contract) throw new Error("action receipt: contrat actif introuvable");
    const requestSha256 = sha256Canonical(request);
    const operationKey = sha256Canonical({
      mission_id: input.mission_id,
      contract_sha256: contract.contract_sha256,
      action_id: actionId,
      request_sha256: requestSha256,
    });
    const operationId = `operation-${sha256Canonical({
      mission_id: input.mission_id,
      idempotency_key: operationKey,
    })}`;
    const target = { action_id: actionId, ...request };
    const preconditions = {
      contract_sha256: capsule.contract_sha256,
      request_sha256: requestSha256,
    };
    const actionClass = classifyOperation(input.tool_id, operationCapabilities(input.tool_id));
    const existingOperation = getOperation(operationId);
    const safeRejected = existingOperation?.state === "REJECTED"
      && SAFE_RETRY_DECISIONS.has(
        existingOperation.reconciliation_result?.decision as string,
      );
    if (existingOperation) {
      if (existingOperation.project_id !== capsule.project_id
          || existingOperation.mission_id !== input.mission_id
          || existingOperation.idempotency_key !== operationKey
          || existingOperation.action_class !== actionClass
          || existingOperation.action_type !== input.tool_id
          || canonicalJson(existingOperation.target as unknown as JsonValue)
            !== canonicalJson(target as unknown as JsonValue)
          || canonicalJson(existingOperation.precondition_hashes as unknown as JsonValue)
            !== canonicalJson(preconditions)) {
        throw new Error("operation PREPARED: conflit d'idempotence");
      }
      if (!safeRejected && existingOperation.state !== "COMMITTED"
          && (existingOperation.run_id !== input.run_id
            || existingOperation.lease_id !== lease.lease_id
            || existingOperation.prepared_at !== preparedAt)) {
        throw new Error("operation PREPARED: opération intermédiaire détenue par un autre run");
      }
    } else {
      const sameKey = db.prepare(
        "SELECT operation_id FROM continuity_operations WHERE mission_id=? AND idempotency_key=?",
      ).get(input.mission_id, operationKey);
      if (sameKey) throw new Error("operation PREPARED: conflit d'idempotence");
    }
    const virtualOperationState = existingOperation && !safeRejected
      ? existingOperation.state
      : "PREPARED";
    const virtualRunId = existingOperation && !safeRejected
      ? existingOperation.run_id
      : input.run_id;
    const virtualLeaseId = existingOperation && !safeRejected
      ? existingOperation.lease_id
      : lease.lease_id;
    const virtualReconciliation = existingOperation?.reconciliation_result ?? null;
    input.authorize?.(input.tool_id, input.args, input.context);
    const existingReceipt = getActionReceipt(input.mission_id, actionId);
    if (existingReceipt) {
      if (existingReceipt.action_key !== operationKey
          || existingReceipt.request_sha256 !== requestSha256) {
        throw new Error("action receipt: conflit d'idempotence");
      }
      if (existingReceipt.status === "COMPLETED") {
        const replay = replayDispatchResult(existingReceipt.result);
        if (replay.terminal === true) throw new Error(replay.error);
        if (virtualOperationState !== "COMMITTED") {
          if (virtualOperationState !== "PREPARED") {
            throw new Error("operation STARTED: transition refusée");
          }
          if (actionClass === "DESTRUCTIVE") {
            throw new Error("operation DESTRUCTIVE: approbation humaine explicite requise");
          }
        }
        return {
          allow: true,
          reason: "receipt replay completed",
          action_id: actionId,
          would_dispatch: false,
        };
      }
      if (existingReceipt.status === "UNKNOWN" || existingReceipt.status === "FAILED") {
        throw new Error(`continuity: action receipt ${existingReceipt.status.toLowerCase()}`);
      }
      if (virtualOperationState !== "PREPARED"
          || virtualRunId !== input.run_id
          || virtualLeaseId !== lease.lease_id
          || !SAFE_RETRY_DECISIONS.has(virtualReconciliation?.decision as string)) {
        throw new Error("continuity: action receipt pending");
      }
    }
    if (actionClass === "DESTRUCTIVE") {
      throw new Error("operation DESTRUCTIVE: approbation humaine explicite requise");
    }
    if (virtualOperationState !== "PREPARED") {
      throw new Error("operation STARTED: transition refusée");
    }
    return {
      allow: true,
      reason: "fresh receipt would be prepared",
      action_id: actionId,
      would_dispatch: true,
    };
  } catch (error) {
    return {
      allow: false,
      reason: error instanceof Error ? error.message : String(error),
      action_id: actionId,
      would_dispatch: false,
    };
  }
}

export function createReceiptGuardedMissionDispatch(input: {
  mission_id: string;
  run_id: string;
  /** Compatibilité tests/appels mono-action. Absent : relit la Capsule à chaque appel. */
  action_id?: string;
  authorize?: (
    tool_id: string,
    args: Record<string, unknown>,
    context: DispatchCtx,
  ) => void;
  dispatch: LoopDispatchFn;
  clock?: () => number;
  lab_failpoint?: (stage: OperationDispatchFailpoint) => void;
}): LoopDispatchFn {
  const clock = input.clock ?? Date.now;
  const guarded = (async (toolId, args, context) => {
    let actionId: string | undefined;
    let operationId: string | undefined;
    let receiptPrepared = false;
    const lease = getMissionLease(input.mission_id);
    if (!lease || lease.run_id !== input.run_id) {
      return terminalRefusal({
        mission_id: input.mission_id,
        run_id: input.run_id,
        tool_id: toolId,
        error: "continuity: write lease required",
      });
    }
    const nowMs = clock();
    try {
      const capsule = latestCapsule(input.mission_id);
      actionId = input.action_id ?? capsule.next_safe_action.id;
      const request = {
        tool_id: toolId,
        args: args as unknown as JsonValue,
        context: {
          user_id: context.user_id,
          conversation_id: context.conversation_id,
        },
      };
      const requestSha256 = sha256Canonical(request);
      const operationKey = sha256Canonical({
        mission_id: input.mission_id,
        contract_sha256: capsule.contract_sha256,
        action_id: actionId,
        request_sha256: requestSha256,
      });
      const preparedOperation = prepareOperation({
        project_id: capsule.project_id,
        mission_id: input.mission_id,
        run_id: input.run_id,
        lease,
        idempotency_key: operationKey,
        action_type: toolId,
        target: { action_id: actionId, ...request },
        precondition_hashes: {
          contract_sha256: capsule.contract_sha256,
          request_sha256: requestSha256,
        },
        now_ms: nowMs,
        prepared_at: new Date(nowMs).toISOString(),
        capabilities: operationCapabilities(toolId),
      });
      operationId = preparedOperation.operation.operation_id;
      runLabFailpoint(input.lab_failpoint, "after_prepared_before_started");
      assertMissionFence(lease, nowMs);
      input.authorize?.(toolId, args, context);
      const prepared = prepareMissionAction({
        lease,
        now_ms: nowMs,
        action_id: actionId,
        request,
        prepared_at: new Date(nowMs).toISOString(),
      });
      if (prepared.status === "REPLAY_COMPLETED") {
        const replay = replayDispatchResult(prepared.receipt.result);
        if (replay.terminal === true) {
          return terminalRefusal({
            mission_id: input.mission_id,
            run_id: input.run_id,
            action_id: actionId,
            tool_id: toolId,
            error: replay.error ?? "continuity: completed receipt has invalid result",
          });
        }
        if (preparedOperation.operation.state !== "COMMITTED") {
          const started = startOperation({
            operation_id: operationId,
            lease,
            now_ms: nowMs,
            started_at: new Date(nowMs).toISOString(),
          });
          const effectEvidence = {
            tool_id: toolId,
            result: prepared.receipt.result,
            result_sha256: prepared.receipt.result_sha256,
            source: "TERMINAL_RECEIPT_RECONCILIATION",
          };
          observeOperationEffect({
            operation_id: started.operation_id,
            lease,
            now_ms: nowMs,
            effect_evidence: effectEvidence,
          });
          commitOperation({
            operation_id: started.operation_id,
            lease,
            now_ms: nowMs,
            reconciliation_result: { decision: "RECEIPT_PROVED_NO_REPLAY" },
            committed_at: new Date(nowMs).toISOString(),
          });
        }
        if (!auditDispatchDecision({
          allowed: true,
          mission_id: input.mission_id,
          run_id: input.run_id,
          action_id: actionId,
          tool_id: toolId,
          reason: "receipt replay completed",
        })) throw new Error("continuity: dispatch allow audit unavailable");
        return replay;
      }
      if (prepared.status !== "FRESH") {
        if (preparedOperation.operation.state === "PREPARED") {
          rejectOperation({
            operation_id: operationId,
            failure_reason: `action receipt ${prepared.status.toLowerCase()}`,
            reconciliation_result: { decision: "REJECTED_BEFORE_EFFECT" },
          });
        }
        return terminalRefusal({
          mission_id: input.mission_id,
          run_id: input.run_id,
          action_id: actionId,
          tool_id: toolId,
          error: `continuity: action receipt ${prepared.status.toLowerCase()}`,
        });
      }
      receiptPrepared = true;
      startOperation({
        operation_id: operationId,
        lease,
        now_ms: nowMs,
        started_at: new Date(nowMs).toISOString(),
      });
      runLabFailpoint(input.lab_failpoint, "after_started_before_effect");
      if (!auditDispatchDecision({
        allowed: true,
        mission_id: input.mission_id,
        run_id: input.run_id,
        action_id: actionId,
        tool_id: toolId,
        reason: "fresh receipt prepared",
      })) throw new Error("continuity: dispatch allow audit unavailable");
      const result = await runInReceiptGuardedGatewayContext({
        conversationId: context.conversation_id,
        tool: toolId,
        args,
        effect: () => {
          assertMissionFence(lease, clock());
          return input.dispatch(toolId, args, context);
        },
      });
      runLabFailpoint(input.lab_failpoint, "after_effect_before_observed");
      const canonicalResult = JSON.parse(canonicalJson(result as unknown as JsonValue)) as JsonValue;
      const resultSha256 = sha256Canonical(canonicalResult);
      observeOperationEffect({
        operation_id: operationId,
        lease,
        now_ms: clock(),
        effect_evidence: {
          tool_id: toolId,
          args_sha256: sha256Canonical(args as unknown as JsonValue),
          result: canonicalResult,
          result_sha256: resultSha256,
        },
      });
      runLabFailpoint(input.lab_failpoint, "after_effect_observed_before_committed");
      if (!result.ok) {
        failMissionAction({
          lease,
          now_ms: clock(),
          action_id: actionId,
          error: canonicalResult,
          finished_at: new Date(clock()).toISOString(),
        });
        runLabFailpoint(input.lab_failpoint, "after_failed_receipt_before_committed");
        commitOperation({
          operation_id: operationId,
          lease,
          now_ms: clock(),
          reconciliation_result: { decision: "TERMINAL_RESULT_OBSERVED", result_sha256: resultSha256 },
          committed_at: new Date(clock()).toISOString(),
        });
        return result;
      }
      completeMissionAction({
        lease,
        now_ms: clock(),
        action_id: actionId,
        result: canonicalResult,
        resolution_proof: {
          tool_id: toolId,
          args_sha256: sha256Canonical(args as unknown as JsonValue),
          result_sha256: resultSha256,
        },
        finished_at: new Date(clock()).toISOString(),
      });
      commitOperation({
        operation_id: operationId,
        lease,
        now_ms: clock(),
        reconciliation_result: { decision: "EFFECT_AND_RECEIPT_PROVED", result_sha256: resultSha256 },
        committed_at: new Date(clock()).toISOString(),
      });
      return result;
    } catch (error) {
      if (operationId) {
        const operation = getOperation(operationId);
        if (operation?.state === "PREPARED") {
          rejectOperation({
            operation_id: operationId,
            failure_reason: error instanceof Error ? error.message : String(error),
            reconciliation_result: { decision: "REJECTED_BEFORE_START" },
          });
        } else if (operation?.state === "STARTED") {
          const reason = error instanceof Error ? error.message : String(error);
          markOperationUncertain({ operation_id: operationId, failure_reason: reason });
          if (receiptPrepared && actionId) {
            markMissionActionUnknown({
              mission_id: input.mission_id,
              action_id: actionId,
              proof: { operation_id: operationId, decision: "EFFECT_UNCERTAIN" },
              failure_reason: reason,
              detected_at: new Date(clock()).toISOString(),
            });
          }
        }
      }
      return terminalRefusal({
        mission_id: input.mission_id,
        run_id: input.run_id,
        action_id: actionId,
        tool_id: toolId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }) as ReceiptGuardedDispatch;
  Object.defineProperty(guarded, RECEIPT_GUARDED, { value: true });
  return guarded;
}
