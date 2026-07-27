import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { consensusCardFromMessage } from "./consensus_card.ts";
import type { Message } from "./types.ts";

function gateMessage(
  verdict: "AGREE" | "DISAGREE" | "UNRESOLVED",
  overrides: Partial<Message> = {},
): Message {
  return {
    id: "gate-1",
    conversation_id: "conv-1",
    role: "system",
    author_id: "council-consensus-gate",
    author_name: "Accord du conseil",
    tier: 0,
    round: 4,
    content: "résultat",
    status: "done",
    meta: {
      consensus_gate: {
        version: 1,
        verdict,
        reason:
          verdict === "AGREE"
            ? "unanimous_agree"
            : verdict === "DISAGREE"
              ? "blocker_present"
              : "ballot_missing",
        blockers: verdict === "DISAGREE" ? ["preuve absente"] : [],
        reviewers: [
          {
            reviewerId: "claude",
            verdict: verdict === "UNRESOLVED" ? null : verdict,
            error: verdict === "UNRESOLVED" ? "timeout" : null,
            summary: "avis Claude",
          },
          {
            reviewerId: "codex",
            verdict: verdict === "UNRESOLVED" ? "AGREE" : verdict,
            error: null,
            summary: "avis Codex",
          },
        ],
      },
    },
    thinking: null,
    created_at: new Date(0).toISOString(),
    ...overrides,
  };
}

test("seul le triplet system + auteur gate + meta valide crée une carte", () => {
  assert.ok(consensusCardFromMessage(gateMessage("AGREE")));
  assert.equal(
    consensusCardFromMessage(gateMessage("AGREE", { role: "assistant" })),
    null,
  );
  assert.equal(
    consensusCardFromMessage(
      gateMessage("AGREE", { author_id: "claude", content: "Consensus validé" }),
    ),
    null,
  );
  assert.equal(
    consensusCardFromMessage(gateMessage("AGREE", { meta: { consensus_gate: "AGREE" } })),
    null,
  );
});

test("AGREE backend authentique est la seule carte verte", () => {
  const agree = consensusCardFromMessage(gateMessage("AGREE"));
  const disagree = consensusCardFromMessage(gateMessage("DISAGREE"));
  const unresolved = consensusCardFromMessage(gateMessage("UNRESOLVED"));
  assert.equal(agree?.tone, "agree");
  assert.equal(disagree?.tone, "disagree");
  assert.equal(unresolved?.tone, "unresolved");
  assert.notEqual(disagree?.tone, "agree");
  assert.notEqual(unresolved?.tone, "agree");
});

test("un AGREE incohérent avec blocker, erreur ou reviewer manquant n'est jamais vert", () => {
  const withBlocker = gateMessage("AGREE");
  (withBlocker.meta.consensus_gate as any).blockers = ["condition non levée"];
  assert.notEqual(consensusCardFromMessage(withBlocker)?.tone, "agree");

  const withError = gateMessage("AGREE");
  ((withError.meta.consensus_gate as any).reviewers[0]).error = "timeout";
  assert.notEqual(consensusCardFromMessage(withError)?.tone, "agree");

  const missing = gateMessage("AGREE");
  (missing.meta.consensus_gate as any).reviewers = [
    (missing.meta.consensus_gate as any).reviewers[0],
  ];
  assert.notEqual(consensusCardFromMessage(missing)?.tone, "agree");
});

test("DISAGREE expose blockers bornés et reviewers", () => {
  const card = consensusCardFromMessage(gateMessage("DISAGREE"));
  assert.equal(card?.title, "Désaccord détecté");
  assert.deepEqual(card?.blockers, ["preuve absente"]);
  assert.deepEqual(
    card?.reviewers.map((r: { reviewerId: string }) => r.reviewerId),
    ["claude", "codex"],
  );
});

test("UNRESOLVED reste ambre et explique le reviewer manquant", () => {
  const card = consensusCardFromMessage(gateMessage("UNRESOLVED"));
  assert.equal(card?.tone, "unresolved");
  assert.match(card?.title ?? "", /non résolu/iu);
  assert.equal(card?.reviewers[0]?.error, "timeout");
});

test("métadonnées forgées ou surdimensionnées sont refusées ou clampées", () => {
  const tooMany = gateMessage("DISAGREE");
  (tooMany.meta.consensus_gate as any).blockers = Array.from(
    { length: 20 },
    () => "x".repeat(1_000),
  );
  const card = consensusCardFromMessage(tooMany);
  assert.ok((card?.blockers.length ?? 0) <= 5);
  assert.ok(card?.blockers.every((b: string) => b.length <= 300));

  const invalid = gateMessage("AGREE");
  (invalid.meta.consensus_gate as any).verdict = "GREEN";
  assert.equal(consensusCardFromMessage(invalid), null);

  const wrongVersion = gateMessage("AGREE");
  (wrongVersion.meta.consensus_gate as any).version = 999;
  assert.equal(consensusCardFromMessage(wrongVersion), null);

  assert.equal(consensusCardFromMessage(gateMessage("AGREE", { status: "streaming" })), null);
});

test("ChatThread ne conserve aucun chemin heuristique ou consensus-banner", () => {
  const source = readFileSync(
    new URL("../components/ChatThread.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /isApprovalText|getRoundConsensus|consensus-banner/u);
  assert.match(source, /consensusCardFromMessage/u);
});
