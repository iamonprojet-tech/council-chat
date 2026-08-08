import { randomUUID } from "node:crypto";

import { getConnector, isEnabled } from "../connectors/registry.ts";
import type { ChatTurn, Connector } from "../connectors/types.ts";

export interface ClassroomProblemRecord {
  id: string;
  messages: unknown;
  meta?: Record<string, unknown>;
}

export interface SubscriptionResponseRecord {
  id: string;
  problem_id: string;
  teacher: string;
  model: string;
  answer: string;
  content: string;
  latency_ms: number;
  cost_usd: 0;
}

export interface SubscriptionJudgmentRecord {
  problem_id: string;
  response_id: string;
  teacher: string;
  judge: string;
  score: number;
  reasons: string;
  raw: Record<string, unknown>;
  latency_ms: number;
  cost_usd: 0;
}

export interface SubscriptionSftRow {
  id: string;
  problem_id: string;
  teacher: string;
  judge_scores: number[];
  messages: Array<{ role: string; content: string }>;
}

export interface SubscriptionPreferenceRow {
  id: string;
  problem_id: string;
  prompt: Array<{ role: string; content: string }>;
  chosen: string;
  rejected: string;
  chosen_teacher: string;
  rejected_teacher: string;
  chosen_scores: number[];
  rejected_scores: number[];
}

export interface PipelineEvent {
  level: "info" | "warn";
  message: string;
}

export interface ConnectorResolver {
  get(id: string): Connector | undefined;
  enabled(connector: Connector): boolean;
}

const DEFAULT_RESOLVER: ConnectorResolver = {
  get: getConnector,
  enabled: isEnabled,
};

interface NormalizedMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

function normalizeMessages(raw: unknown): NormalizedMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (role !== "system" && role !== "user" && role !== "assistant") continue;
    if (typeof content !== "string" || content.trim().length === 0) continue;
    out.push({ role, content: content.trim() });
  }
  return out;
}

function compactText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.max(256, Math.floor(maxChars * 0.68));
  const tail = Math.max(128, maxChars - head - 64);
  return `${text.slice(0, head)}\n\n[… tronqué …]\n\n${text.slice(-tail)}`;
}

function requestForProblem(
  problem: ClassroomProblemRecord,
  roleInstruction: string,
): { prompt: string; history: ChatTurn[]; system: string } {
  const messages = normalizeMessages(problem.messages);
  const systems = messages.filter((m) => m.role === "system").map((m) => m.content);
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.role === "user") {
      lastUser = index;
      break;
    }
  }

  const prompt = lastUser >= 0
    ? messages[lastUser]!.content
    : compactText(JSON.stringify(problem.messages), 12_000);
  const history: ChatTurn[] = messages
    .slice(0, lastUser >= 0 ? lastUser : messages.length)
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role,
      name: m.role === "assistant" ? "Assistant précédent" : "Utilisateur",
      content: m.content,
    }));
  const originalSystem = systems.length > 0
    ? `\n\nConsignes originales de l'exercice :\n${systems.join("\n\n")}`
    : "";

  return {
    prompt,
    history,
    system: `${roleInstruction}${originalSystem}`,
  };
}

async function invokeConnector(
  connector: Connector,
  request: { prompt: string; history: ChatTurn[]; system: string },
  signal?: AbortSignal,
): Promise<{ content: string; latencyMs: number }> {
  if (signal?.aborted) throw new Error("cancelled");
  const started = Date.now();
  const handle = await connector.sendMessage({ ...request, signal });
  let content = "";
  for await (const chunk of connector.fetchReply(handle)) {
    if (signal?.aborted) throw new Error("cancelled");
    content += chunk.delta;
  }
  const trimmed = content.trim();
  if (!trimmed) throw new Error("réponse vide");
  return { content: trimmed, latencyMs: Date.now() - started };
}

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

export async function collectSubscriptionTeachers(options: {
  problems: ClassroomProblemRecord[];
  teacherIds: string[];
  maxCalls: number;
  signal?: AbortSignal;
  resolver?: ConnectorResolver;
  onEvent?: (event: PipelineEvent) => void;
}): Promise<{ responses: SubscriptionResponseRecord[]; callsUsed: number; failures: number }> {
  const resolver = options.resolver ?? DEFAULT_RESOLVER;
  const teacherIds = uniqueIds(options.teacherIds);
  const maxCalls = Math.max(0, Math.floor(options.maxCalls));
  const responses: SubscriptionResponseRecord[] = [];
  let callsUsed = 0;
  let failures = 0;

  for (const problem of options.problems) {
    for (const teacherId of teacherIds) {
      if (callsUsed >= maxCalls) {
        options.onEvent?.({ level: "warn", message: `plafond de ${maxCalls} appels atteint pendant les professeurs` });
        return { responses, callsUsed, failures };
      }
      const connector = resolver.get(teacherId);
      if (!connector || !resolver.enabled(connector) || connector.hideFromCouncil) {
        failures += 1;
        options.onEvent?.({ level: "warn", message: `professeur ${teacherId} indisponible — ignoré` });
        continue;
      }

      const request = requestForProblem(
        problem,
        "Tu es un professeur senior. Résous l'exercice toi-même avec exactitude. " +
          "Donne une réponse directement exploitable, sans prétendre avoir utilisé un outil non disponible.",
      );
      callsUsed += 1;
      try {
        const result = await invokeConnector(connector, request, options.signal);
        responses.push({
          id: `resp_${randomUUID()}`,
          problem_id: problem.id,
          teacher: connector.id,
          model: connector.displayName,
          answer: result.content,
          content: result.content,
          latency_ms: result.latencyMs,
          cost_usd: 0,
        });
        options.onEvent?.({ level: "info", message: `${connector.displayName} a répondu à ${problem.id}` });
      } catch (error) {
        failures += 1;
        const message = error instanceof Error ? error.message : String(error);
        if (message === "cancelled") throw error;
        options.onEvent?.({ level: "warn", message: `${connector.displayName} a échoué sur ${problem.id}: ${message}` });
      }
    }
  }

  return { responses, callsUsed, failures };
}

export function parseJudgeRanking(
  raw: string,
  candidateIds: ReadonlySet<string>,
): Array<{ response_id: string; score: number; reason: string }> {
  const unfenced = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("le juge n'a pas retourné d'objet JSON");
  const parsed = JSON.parse(unfenced.slice(start, end + 1)) as { ranking?: unknown };
  if (!Array.isArray(parsed.ranking)) throw new Error("champ ranking absent");

  const seen = new Set<string>();
  const ranking: Array<{ response_id: string; score: number; reason: string }> = [];
  for (const item of parsed.ranking) {
    if (!item || typeof item !== "object") continue;
    const responseId = (item as { response_id?: unknown }).response_id;
    const scoreRaw = (item as { score?: unknown }).score;
    const reasonRaw = (item as { reason?: unknown }).reason;
    if (typeof responseId !== "string" || !candidateIds.has(responseId) || seen.has(responseId)) continue;
    const score = typeof scoreRaw === "number" ? scoreRaw : Number(scoreRaw);
    if (!Number.isFinite(score) || score < 1 || score > 10) continue;
    seen.add(responseId);
    ranking.push({
      response_id: responseId,
      score: Math.round(score * 10) / 10,
      reason: typeof reasonRaw === "string" ? reasonRaw.slice(0, 1_500) : "",
    });
  }
  if (ranking.length !== candidateIds.size) {
    throw new Error(`classement incomplet (${ranking.length}/${candidateIds.size})`);
  }
  return ranking;
}

function judgePrompt(
  problem: ClassroomProblemRecord,
  candidates: SubscriptionResponseRecord[],
): { prompt: string; history: ChatTurn[]; system: string } {
  const base = requestForProblem(problem, "");
  const candidateBlock = candidates
    .map((candidate) =>
      `CANDIDAT ${candidate.id} — professeur ${candidate.teacher}\n${compactText(candidate.answer, 8_000)}`,
    )
    .join("\n\n---\n\n");
  return {
    history: base.history,
    system:
      "Tu es un jury indépendant. Compare les réponses uniquement sur leur exactitude, complétude, sécurité et utilité. " +
      "Ne favorise aucun fournisseur. Retourne uniquement un objet JSON valide, sans markdown.",
    prompt:
      `EXERCICE\n${compactText(base.prompt, 12_000)}\n\nRÉPONSES À COMPARER\n${candidateBlock}\n\n` +
      "Retourne exactement : {\"ranking\":[{\"response_id\":\"id exact\",\"score\":1-10,\"reason\":\"raison courte\"}]}. " +
      "Chaque response_id doit apparaître exactement une fois.",
  };
}

export async function judgeSubscriptionResponses(options: {
  problems: ClassroomProblemRecord[];
  responses: SubscriptionResponseRecord[];
  judgeIds: string[];
  maxCalls: number;
  signal?: AbortSignal;
  resolver?: ConnectorResolver;
  onEvent?: (event: PipelineEvent) => void;
}): Promise<{ judgments: SubscriptionJudgmentRecord[]; callsUsed: number; failures: number }> {
  const resolver = options.resolver ?? DEFAULT_RESOLVER;
  const judgeIds = uniqueIds(options.judgeIds);
  const maxCalls = Math.max(0, Math.floor(options.maxCalls));
  const problems = new Map(options.problems.map((problem) => [problem.id, problem]));
  const byProblem = new Map<string, SubscriptionResponseRecord[]>();
  for (const response of options.responses) {
    const list = byProblem.get(response.problem_id) ?? [];
    list.push(response);
    byProblem.set(response.problem_id, list);
  }

  const judgments: SubscriptionJudgmentRecord[] = [];
  let callsUsed = 0;
  let failures = 0;

  for (const [problemId, candidates] of byProblem) {
    const problem = problems.get(problemId);
    if (!problem || candidates.length === 0) continue;
    const candidateIds = new Set(candidates.map((candidate) => candidate.id));

    for (const judgeId of judgeIds) {
      if (callsUsed >= maxCalls) {
        options.onEvent?.({ level: "warn", message: `plafond de ${maxCalls} appels atteint pendant le jury` });
        return { judgments, callsUsed, failures };
      }
      const connector = resolver.get(judgeId);
      if (!connector || !resolver.enabled(connector) || connector.hideFromCouncil) {
        failures += 1;
        options.onEvent?.({ level: "warn", message: `juge ${judgeId} indisponible — ignoré` });
        continue;
      }

      callsUsed += 1;
      const started = Date.now();
      try {
        const result = await invokeConnector(connector, judgePrompt(problem, candidates), options.signal);
        const ranking = parseJudgeRanking(result.content, candidateIds);
        for (const item of ranking) {
          const candidate = candidates.find((entry) => entry.id === item.response_id)!;
          judgments.push({
            problem_id: problemId,
            response_id: candidate.id,
            teacher: candidate.teacher,
            judge: connector.id,
            score: item.score,
            reasons: item.reason,
            raw: { ranking, judge_output: result.content.slice(0, 16_000) },
            latency_ms: Date.now() - started,
            cost_usd: 0,
          });
        }
        options.onEvent?.({ level: "info", message: `${connector.displayName} a classé ${candidates.length} réponse(s) pour ${problemId}` });
      } catch (error) {
        failures += 1;
        const message = error instanceof Error ? error.message : String(error);
        if (message === "cancelled") throw error;
        options.onEvent?.({ level: "warn", message: `${connector.displayName} n'a pas produit un classement valide pour ${problemId}: ${message}` });
      }
    }
  }

  return { judgments, callsUsed, failures };
}

export function buildSubscriptionDatasets(options: {
  problems: ClassroomProblemRecord[];
  responses: SubscriptionResponseRecord[];
  judgments: SubscriptionJudgmentRecord[];
  minSftScore?: number;
  minPreferenceGap?: number;
}): { sft: SubscriptionSftRow[]; preferences: SubscriptionPreferenceRow[] } {
  const minSftScore = options.minSftScore ?? 7;
  const minPreferenceGap = options.minPreferenceGap ?? 1;
  const problems = new Map(options.problems.map((problem) => [problem.id, problem]));
  const scores = new Map<string, number[]>();
  for (const judgment of options.judgments) {
    const list = scores.get(judgment.response_id) ?? [];
    list.push(judgment.score);
    scores.set(judgment.response_id, list);
  }

  const byProblem = new Map<string, Array<SubscriptionResponseRecord & { scores: number[]; average: number }>>();
  for (const response of options.responses) {
    const responseScores = scores.get(response.id) ?? [];
    if (responseScores.length === 0) continue;
    const average = responseScores.reduce((sum, score) => sum + score, 0) / responseScores.length;
    const list = byProblem.get(response.problem_id) ?? [];
    list.push({ ...response, scores: responseScores, average });
    byProblem.set(response.problem_id, list);
  }

  const sft: SubscriptionSftRow[] = [];
  const preferences: SubscriptionPreferenceRow[] = [];
  for (const [problemId, candidates] of byProblem) {
    const problem = problems.get(problemId);
    if (!problem || candidates.length === 0) continue;
    const ordered = [...candidates].sort((a, b) => b.average - a.average);
    const best = ordered[0]!;
    if (best.average >= minSftScore) {
      sft.push({
        id: `sft_${problemId}_${best.teacher}`,
        problem_id: problemId,
        teacher: best.teacher,
        judge_scores: best.scores,
        messages: [
          ...normalizeMessages(problem.messages),
          { role: "assistant", content: best.answer },
        ],
      });
    }
    if (ordered.length >= 2) {
      const worst = ordered[ordered.length - 1]!;
      if (best.average - worst.average >= minPreferenceGap) {
        preferences.push({
          id: `dpo_${problemId}`,
          problem_id: problemId,
          prompt: normalizeMessages(problem.messages).filter((message) => message.role !== "assistant"),
          chosen: best.answer,
          rejected: worst.answer,
          chosen_teacher: best.teacher,
          rejected_teacher: worst.teacher,
          chosen_scores: best.scores,
          rejected_scores: worst.scores,
        });
      }
    }
  }
  return { sft, preferences };
}

export function toJsonl(rows: readonly unknown[]): string {
  return rows.length === 0 ? "" : `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}
