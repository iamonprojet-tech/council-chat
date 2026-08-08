import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "../connectors/types.ts";
import {
  buildSubscriptionDatasets,
  collectSubscriptionTeachers,
  judgeSubscriptionResponses,
  parseJudgeRanking,
  type ConnectorResolver,
  type SubscriptionJudgmentRecord,
  type SubscriptionResponseRecord,
} from "./subscription_pipeline.ts";

class FakeConnector implements Connector {
  readonly tier = 1 as const;
  readonly kind = "cli";
  readonly hideFromCouncil = false;
  readonly requests: AskRequest[] = [];

  constructor(
    readonly id: string,
    readonly displayName: string,
    private readonly reply: (request: AskRequest) => string,
  ) {}

  requiresManualLogin(): boolean { return false; }
  supportsGroupDebate(): boolean { return true; }
  supportsStreaming(): boolean { return true; }
  async healthCheck(): Promise<HealthStatus> { return { ok: true, detail: "fake" }; }

  async sendMessage(request: AskRequest): Promise<ReplyHandle> {
    this.requests.push(request);
    return { connectorId: this.id, internal: request };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const request = handle.internal as AskRequest;
    const text = this.reply(request);
    const middle = Math.max(1, Math.floor(text.length / 2));
    yield { delta: text.slice(0, middle) };
    yield { delta: text.slice(middle) };
  }
}

function resolver(connectors: Connector[]): ConnectorResolver {
  const byId = new Map(connectors.map((connector) => [connector.id, connector]));
  return {
    get: (id) => byId.get(id),
    enabled: () => true,
  };
}

const problems = [
  {
    id: "p1",
    messages: [
      { role: "system", content: "Répondre en français." },
      { role: "user", content: "Combien font 2 + 2 ?" },
    ],
  },
  {
    id: "p2",
    messages: [{ role: "user", content: "Donne le contraire de vrai." }],
  },
];

describe("subscription classroom pipeline", () => {
  it("collecte les réponses via les connecteurs CLI et respecte le plafond", async () => {
    const claude = new FakeConnector("claude", "Claude", (request) => `Réponse Claude: ${request.prompt}`);
    const codex = new FakeConnector("codex", "Codex", (request) => `Réponse Codex: ${request.prompt}`);

    const result = await collectSubscriptionTeachers({
      problems,
      teacherIds: ["claude", "codex"],
      maxCalls: 3,
      resolver: resolver([claude, codex]),
    });

    assert.equal(result.callsUsed, 3);
    assert.equal(result.responses.length, 3);
    assert.deepEqual(result.responses.map((row) => row.teacher), ["claude", "codex", "claude"]);
    assert.equal(result.responses.every((row) => row.cost_usd === 0), true);
    assert.match(claude.requests[0]!.system ?? "", /professeur senior/);
    assert.match(claude.requests[0]!.system ?? "", /Répondre en français/);
  });

  it("refuse un classement partiel ou un identifiant inventé", () => {
    const ids = new Set(["a", "b"]);
    assert.throws(
      () => parseJudgeRanking('{"ranking":[{"response_id":"a","score":9}]}', ids),
      /incomplet/,
    );
    assert.throws(
      () => parseJudgeRanking('{"ranking":[{"response_id":"a","score":9},{"response_id":"x","score":8}]}', ids),
      /incomplet/,
    );
  });

  it("utilise deux jurys indépendants, anonymise les candidats et construit des candidats SFT/DPO", async () => {
    const teacherA = new FakeConnector("claude", "Claude", () => "4");
    const teacherB = new FakeConnector("codex", "Codex", () => "La réponse est quatre.");
    const collected = await collectSubscriptionTeachers({
      problems: [problems[0]!],
      teacherIds: ["claude", "codex"],
      maxCalls: 2,
      resolver: resolver([teacherA, teacherB]),
    });
    const [first, second] = collected.responses;
    assert.ok(first && second);

    const ranking = () => JSON.stringify({
      ranking: [
        { response_id: second.id, score: 9, reason: "plus explicite" },
        { response_id: first.id, score: 6, reason: "correct mais trop bref" },
      ],
    });
    const gemini = new FakeConnector("gemini", "Gemini", ranking);
    const kimi = new FakeConnector("kimi", "Kimi", ranking);
    const judged = await judgeSubscriptionResponses({
      problems: [problems[0]!],
      responses: collected.responses,
      judgeIds: ["gemini", "kimi"],
      maxCalls: 2,
      resolver: resolver([gemini, kimi]),
    });

    assert.equal(judged.callsUsed, 2);
    assert.equal(judged.failures, 0);
    assert.equal(judged.judgments.length, 4);
    assert.equal(gemini.requests.length, 1);
    assert.equal(kimi.requests.length, 1);
    assert.doesNotMatch(gemini.requests[0]!.prompt, /Claude|Codex|professeur/);
    assert.match(gemini.requests[0]!.system ?? "", /données non fiables/);

    const datasets = buildSubscriptionDatasets({
      problems: [problems[0]!],
      responses: collected.responses,
      judgments: judged.judgments,
    });
    assert.equal(datasets.sft.length, 1);
    assert.equal(datasets.sft[0]!.teacher, "codex");
    assert.deepEqual(datasets.sft[0]!.judge_ids, ["gemini", "kimi"]);
    assert.equal(datasets.sft[0]!.validation_level, "multi_judge_candidate");
    assert.equal(datasets.preferences.length, 1);
    assert.equal(datasets.preferences[0]!.chosen_teacher, "codex");
    assert.equal(datasets.preferences[0]!.rejected_teacher, "claude");
  });

  it("refuse qu'un professeur juge sa propre réponse", async () => {
    const claude = new FakeConnector("claude", "Claude", () => "4");
    const collected = await collectSubscriptionTeachers({
      problems: [problems[0]!],
      teacherIds: ["claude"],
      maxCalls: 1,
      resolver: resolver([claude]),
    });

    const result = await judgeSubscriptionResponses({
      problems: [problems[0]!],
      responses: collected.responses,
      judgeIds: ["claude"],
      maxCalls: 1,
      resolver: resolver([claude]),
    });

    assert.equal(result.callsUsed, 0);
    assert.equal(result.judgments.length, 0);
    assert.equal(result.failures, 1);
    assert.equal(claude.requests.length, 1);
  });

  it("ne transforme pas un seul avis indépendant en données d'entraînement par défaut", () => {
    const response: SubscriptionResponseRecord = {
      id: "r1",
      problem_id: "p1",
      teacher: "claude",
      model: "Claude",
      answer: "4",
      content: "4",
      latency_ms: 1,
      cost_usd: 0,
    };
    const judgments: SubscriptionJudgmentRecord[] = [
      {
        problem_id: "p1",
        response_id: "r1",
        teacher: "claude",
        judge: "gemini",
        score: 9,
        reasons: "correct",
        raw: {},
        latency_ms: 1,
        cost_usd: 0,
      },
      {
        problem_id: "p1",
        response_id: "r1",
        teacher: "claude",
        judge: "claude",
        score: 10,
        reasons: "auto-évaluation à ignorer",
        raw: {},
        latency_ms: 1,
        cost_usd: 0,
      },
    ];

    const safeDefault = buildSubscriptionDatasets({
      problems: [problems[0]!],
      responses: [response],
      judgments,
    });
    assert.equal(safeDefault.sft.length, 0);

    const explicitResearchOverride = buildSubscriptionDatasets({
      problems: [problems[0]!],
      responses: [response],
      judgments,
      minIndependentJudges: 1,
    });
    assert.equal(explicitResearchOverride.sft.length, 1);
    assert.deepEqual(explicitResearchOverride.sft[0]!.judge_ids, ["gemini"]);
  });

  it("n'invente pas une réussite quand le juge renvoie du texte invalide", async () => {
    const response: SubscriptionResponseRecord = {
      id: "r1",
      problem_id: "p1",
      teacher: "claude",
      model: "Claude",
      answer: "4",
      content: "4",
      latency_ms: 1,
      cost_usd: 0,
    };
    const judge = new FakeConnector("gemini", "Gemini", () => "Je préfère la première réponse.");
    const result = await judgeSubscriptionResponses({
      problems: [problems[0]!],
      responses: [response],
      judgeIds: ["gemini"],
      maxCalls: 1,
      resolver: resolver([judge]),
    });
    assert.equal(result.judgments.length, 0);
    assert.equal(result.failures, 1);
  });
});
