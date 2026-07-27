import {
  assertWithinBudget,
  estimateCallCostUsd,
  recordAgentCall,
  type AgentName,
  type CallKind,
} from "../billing/budget.ts";
import {
  canCall,
  getBreakerState,
  recordFailure,
  recordSuccess,
  releaseProbeInFlight,
} from "../health/circuit_breaker.ts";
import {
  getSetting,
  insertAuditEvent,
  insertMessage,
  type Message,
  type NewMessage,
} from "../db.ts";
import { log } from "../logger.ts";
import type { ServerEvent } from "../protocol.ts";
import {
  buildConsensusPayload,
  buildConsensusPrompt,
  decideConsensus,
  parseReviewerBallot,
  type ConsensusDecision,
  type ConsensusReviewerId,
  type DiscussionGateMessage,
  type DiscussionGateParticipant,
  type ReviewerBallot,
  type ReviewerRunner,
} from "./consensus_gate.ts";
import { defaultConsensusGateReviewerRunner } from "./consensus_gate_ballot.ts";

const REVIEWERS = ["claude", "codex"] as const;

export interface DiscussionConsensusGateInput {
  conversationId: string;
  question: string;
  messages: DiscussionGateMessage[];
  participants: DiscussionGateParticipant[];
  round: number;
  signal?: AbortSignal;
  emit?: (event: ServerEvent) => void;
}

export interface DiscussionConsensusGateDeps {
  isEnabled: () => boolean;
  getBreakerState: (id: string) => { state: string };
  estimateCallCostUsd: (id: string, kind: string) => number;
  assertWithinBudget: (amount: number) => void;
  canCall: (id: string) => boolean;
  releaseProbeInFlight: (id: string) => void;
  recordAgentCall: (id: string, kind: string, cost?: number) => void;
  recordSuccess: (id: string) => void;
  recordFailure: (id: string, error?: unknown) => void;
  runReviewer: ReviewerRunner;
  insertMessage: (input: Record<string, unknown>) => Message;
  insertAuditEvent: (
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
  ) => unknown;
  emit: (event: Record<string, unknown>) => void;
  logError: (error: unknown) => void;
}

export function readConsensusGateEnabled(
  readSetting: () => string | null,
): boolean {
  try {
    const value = readSetting();
    return value === null || value === "true";
  } catch {
    return false;
  }
}

export const DEFAULT_DISCUSSION_CONSENSUS_GATE_DEPS: DiscussionConsensusGateDeps =
  {
    isEnabled: () =>
      readConsensusGateEnabled(() =>
        getSetting("council.consensus_gate.enabled"),
      ),
    getBreakerState,
    estimateCallCostUsd: (id, kind) =>
      estimateCallCostUsd(id as AgentName, kind as CallKind),
    assertWithinBudget,
    canCall,
    releaseProbeInFlight,
    recordAgentCall: (id, kind, cost) =>
      recordAgentCall(id as AgentName, kind as CallKind, cost),
    recordSuccess,
    recordFailure: (id, error) => recordFailure(id, error),
    runReviewer: defaultConsensusGateReviewerRunner,
    insertMessage: (input) => insertMessage(input as unknown as NewMessage),
    insertAuditEvent,
    emit: () => undefined,
    logError: (error) =>
      log("error", {
        source: "discussion_consensus_gate",
        error: error instanceof Error ? error.message : String(error),
      }),
  };

function failedBallot(
  reviewerId: ConsensusReviewerId,
  error: string,
  durationMs = 0,
): ReviewerBallot {
  return {
    reviewerId,
    verdict: null,
    blockers: [],
    summary: "",
    truncated: false,
    error,
    durationMs,
  };
}

function errorCode(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|délai/iu.test(message)) return "timeout";
  if (/abort/iu.test(message)) return "aborted";
  if (/runtime_not_isolated/iu.test(message)) return "runtime_not_isolated";
  return "transport_error";
}

function persistDecision(
  input: DiscussionConsensusGateInput,
  decision: ConsensusDecision,
  deps: DiscussionConsensusGateDeps,
): void {
  const emit = input.emit ?? deps.emit;
  const content =
    decision.verdict === "AGREE"
      ? "✅ Accord unanime confirmé par les deux critiques indépendants."
      : decision.verdict === "DISAGREE"
        ? `⛔ Désaccord détecté : ${decision.blockers.join(" · ")}`
        : "⚠️ Accord non résolu : au moins un avis indépendant manque ou est invalide.";
  const message = deps.insertMessage({
    conversation_id: input.conversationId,
    role: "system",
    author_id: "council-consensus-gate",
    author_name: "Accord du conseil",
    tier: 0,
    round: input.round,
    content,
    status: "done",
    meta: {
      consensus_gate: {
        version: 1,
        verdict: decision.verdict,
        reason: decision.reason,
        blockers: decision.blockers,
        reviewers: decision.ballots.map((ballot) => ({
          reviewerId: ballot.reviewerId,
          verdict: ballot.verdict,
          error: ballot.error,
          summary: ballot.summary,
          durationMs: ballot.durationMs,
          truncated: ballot.truncated,
        })),
      },
    },
  });
  deps.insertAuditEvent("council.consensus_gate", "orchestrator", {
    conversation_id: input.conversationId,
    verdict: decision.verdict,
    reason: decision.reason,
    reviewer_ids: decision.ballots.map((ballot) => ballot.reviewerId),
    reviewer_errors: decision.ballots.map((ballot) => ({
      reviewer_id: ballot.reviewerId,
      error: ballot.error,
    })),
    reviewer_durations_ms: decision.ballots.map((ballot) => ({
      reviewer_id: ballot.reviewerId,
      duration_ms: ballot.durationMs,
    })),
    agree_count: decision.ballots.filter(
      (ballot) => ballot.verdict === "AGREE",
    ).length,
    disagree_count: decision.ballots.filter(
      (ballot) => ballot.verdict === "DISAGREE",
    ).length,
  });
  emit({ type: "message.created", message });
  emit({
    type: "message.done",
    messageId: message.id,
    status: "done",
  });
}

export async function runDiscussionConsensusGate(
  input: DiscussionConsensusGateInput,
  deps: DiscussionConsensusGateDeps = DEFAULT_DISCUSSION_CONSENSUS_GATE_DEPS,
): Promise<ConsensusDecision | null> {
  if (
    input.signal?.aborted ||
    !REVIEWERS.every((reviewerId) =>
      input.participants.some((participant) => participant.id === reviewerId),
    )
  ) {
    return null;
  }
  try {
    if (!deps.isEnabled()) return null;
  } catch (error) {
    deps.logError(error);
    return null;
  }

  const ballots: ReviewerBallot[] = [];
  const eligible = REVIEWERS.filter((reviewerId) => {
    try {
      if (deps.getBreakerState(reviewerId).state === "open") {
        ballots.push(failedBallot(reviewerId, "breaker_open"));
        return false;
      }
      return true;
    } catch (error) {
      deps.logError(error);
      ballots.push(failedBallot(reviewerId, "breaker_state_error"));
      return false;
    }
  });
  const costs = new Map(
    eligible.map((reviewerId) => [
      reviewerId,
      deps.estimateCallCostUsd(reviewerId, "council"),
    ]),
  );
  try {
    deps.assertWithinBudget(
      [...costs.values()].reduce((total, cost) => total + cost, 0),
    );
  } catch {
    for (const reviewerId of eligible) {
      ballots.push(failedBallot(reviewerId, "budget_exceeded"));
    }
    const decision: ConsensusDecision = {
      ...decideConsensus(ballots, REVIEWERS),
      reason: "budget_exceeded",
    };
    persistDecision(input, decision, deps);
    return decision;
  }
  if (input.signal?.aborted) return null;

  const launched: ConsensusReviewerId[] = [];
  for (const reviewerId of eligible) {
    if (!deps.canCall(reviewerId)) {
      ballots.push(failedBallot(reviewerId, "circuit_open"));
      continue;
    }
    try {
      deps.recordAgentCall(
        reviewerId,
        "council",
        costs.get(reviewerId),
      );
      launched.push(reviewerId);
    } catch (error) {
      deps.releaseProbeInFlight(reviewerId);
      deps.logError(error);
      ballots.push(failedBallot(reviewerId, "accounting_error"));
    }
  }

  const payload = buildConsensusPayload(input);
  const completed = await Promise.all(
    launched.map(async (reviewerId) => {
      const { prompt } = buildConsensusPrompt(payload.text);
      const startedAt = Date.now();
      try {
        const response = await deps.runReviewer({
          reviewerId,
          prompt,
          signal: input.signal,
        });
        deps.recordSuccess(reviewerId);
        return parseReviewerBallot(
          reviewerId,
          response.raw,
          response.durationMs,
        );
      } catch (error) {
        deps.recordFailure(reviewerId, error);
        return failedBallot(
          reviewerId,
          errorCode(error),
          Date.now() - startedAt,
        );
      }
    }),
  );
  ballots.push(...completed);
  if (input.signal?.aborted) return null;

  const decision = decideConsensus(ballots, REVIEWERS);
  persistDecision(input, decision, deps);
  return decision;
}
