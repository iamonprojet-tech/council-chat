import type { Message } from "./types.ts";

export interface ConsensusCardReviewer {
  reviewerId: "claude" | "codex";
  verdict: "AGREE" | "DISAGREE" | null;
  error: string | null;
  summary: string;
}

export interface ConsensusCard {
  tone: "agree" | "disagree" | "unresolved";
  title: string;
  blockers: string[];
  reviewers: ConsensusCardReviewer[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function consensusCardFromMessage(
  message: Message,
): ConsensusCard | null {
  if (
    message.role !== "system" ||
    message.author_id !== "council-consensus-gate" ||
    message.status !== "done" ||
    !isObject(message.meta)
  ) {
    return null;
  }
  const meta = message.meta.consensus_gate;
  if (
    !isObject(meta) ||
    meta.version !== 1 ||
    !["AGREE", "DISAGREE", "UNRESOLVED"].includes(String(meta.verdict)) ||
    !Array.isArray(meta.blockers) ||
    !Array.isArray(meta.reviewers)
  ) {
    return null;
  }

  const blockers = meta.blockers
    .filter((blocker): blocker is string => typeof blocker === "string")
    .map((blocker) => blocker.trim())
    .filter((blocker) => blocker.length > 0)
    .slice(0, 5)
    .map((blocker) => blocker.slice(0, 300));
  const reviewers: ConsensusCardReviewer[] = [];
  for (const raw of meta.reviewers) {
    if (
      !isObject(raw) ||
      (raw.reviewerId !== "claude" && raw.reviewerId !== "codex") ||
      (raw.verdict !== "AGREE" &&
        raw.verdict !== "DISAGREE" &&
        raw.verdict !== null) ||
      (raw.error !== null && typeof raw.error !== "string") ||
      typeof raw.summary !== "string"
    ) {
      return null;
    }
    reviewers.push({
      reviewerId: raw.reviewerId,
      verdict: raw.verdict,
      error: raw.error,
      summary: raw.summary.slice(0, 500),
    });
  }
  const identities = reviewers.map((reviewer) => reviewer.reviewerId);
  const exactPair =
    reviewers.length === 2 &&
    new Set(identities).size === 2 &&
    identities.includes("claude") &&
    identities.includes("codex");
  const authenticAgree =
    meta.verdict === "AGREE" &&
    exactPair &&
    blockers.length === 0 &&
    reviewers.every(
      (reviewer) =>
        reviewer.verdict === "AGREE" && reviewer.error === null,
    );

  if (authenticAgree) {
    return {
      tone: "agree",
      title: "Accord unanime confirmé",
      blockers,
      reviewers,
    };
  }
  if (meta.verdict === "DISAGREE" && exactPair) {
    return {
      tone: "disagree",
      title: "Désaccord détecté",
      blockers,
      reviewers,
    };
  }
  return {
    tone: "unresolved",
    title: "Accord non résolu",
    blockers,
    reviewers,
  };
}
