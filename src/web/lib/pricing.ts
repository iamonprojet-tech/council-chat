import type { Message } from "./types.ts";

export type CostMessage = Pick<
  Message,
  "conversation_id" | "role" | "author_id" | "content" | "status" | "created_at"
>;

interface RatePerToken {
  input: number;
  output: number;
}

// Tarifs USD par token (estimés à fin avril 2026).
// La table DOIT couvrir tout connecteur enregistré : une entrée manquante
// faisait silencieusement coûter 0 (audit UI 2026-08-10, P1 #8 — le conseil
// tourne à 7 agents, 3 d'entre eux n'étaient pas tarifés).
export const AGENT_RATES: Record<string, RatePerToken> = {
  claude: { input: 0.000003, output: 0.000015 },
  codex: { input: 0.0000025, output: 0.000010 },
  gemini: { input: 0.00000125, output: 0.000005 },
  kimi: { input: 0.000001, output: 0.000004 },
  opencode: { input: 0, output: 0 }, // modèles gratuits
  perplexity: { input: 0.000005, output: 0.000015 },
  deepseek_api: { input: 0.0000005, output: 0.0000015 },
  grok_api: { input: 0.000003, output: 0.000015 },
  minimax: { input: 0.0000004, output: 0.0000022 },
  mistral_api: { input: 0.000002, output: 0.000006 },
  qwen_api: { input: 0.0000004, output: 0.0000012 },
  glm_api: { input: 0.0000006, output: 0.0000022 },
  "boby-local": { input: 0, output: 0 },
  mock: { input: 0.0000001, output: 0.0000001 },
};

/**
 * Tarif de repli pour un connecteur absent de la table. Un nouvel agent doit
 * apparaître comme coûtant QUELQUE CHOSE : afficher 0 laisserait croire à une
 * session gratuite. Volontairement dans le bas de la fourchette observée.
 */
export const FALLBACK_RATE: RatePerToken = { input: 0.000001, output: 0.000004 };

const CHARS_PER_TOKEN_ESTIMATE = 4;
const LEGACY_FAKE_WEEK = [0.12, 0.45, 0.88, 0.35, 1.22, 0.64, 0];

export const EMPTY_COST_WEEK = [0, 0, 0, 0, 0, 0, 0] as const;

export interface EstimatedUsageDay {
  /** Jour civil UTC, format YYYY-MM-DD. */
  date: string;
  /** Valeur brute : aucun arrondi dans le contrat de données. */
  estimatedUsd: number;
}

export interface SevenDayUsageSummary {
  basis: "persisted_messages_estimate_v1";
  timezone: "UTC";
  days: EstimatedUsageDay[];
  totalEstimatedUsd: number;
}

/**
 * Charge uniquement des coûts réellement observés. L'ancienne maquette avait
 * persisté une semaine fictive à 3,66 $ dans le navigateur : elle est migrée
 * vers zéro pour ne jamais présenter une dépense inventée.
 */
export function loadHistoricalCosts(raw: string | null): number[] {
  if (!raw) return [...EMPTY_COST_WEEK];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 7) return [...EMPTY_COST_WEEK];
    const values = parsed.map(Number);
    if (values.some((value) => !Number.isFinite(value) || value < 0)) return [...EMPTY_COST_WEEK];
    if (values.every((value, index) => value === LEGACY_FAKE_WEEK[index])) return [...EMPTY_COST_WEEK];
    return values;
  } catch {
    return [...EMPTY_COST_WEEK];
  }
}

export function approxTokensFromContent(content: string): number {
  return Math.floor(content.length / CHARS_PER_TOKEN_ESTIMATE);
}

function ratesFor(authorId: string): RatePerToken {
  return AGENT_RATES[authorId] ?? FALLBACK_RATE;
}

interface PromptInputCharge {
  prompt: CostMessage;
  agents: string[];
  estimatedUsd: number;
}

/**
 * Un tour commence à chaque message utilisateur et se termine au suivant.
 * Seuls les agents observés dans ce tour ont lu ce prompt : un répondant ajouté
 * plus tard dans la conversation ne doit jamais renchérir les anciens tours.
 */
function promptInputCharges(messages: readonly CostMessage[]): PromptInputCharge[] {
  const charges: PromptInputCharge[] = [];
  const byConversation = new Map<string, CostMessage[]>();
  for (const message of messages) {
    const conversation = byConversation.get(message.conversation_id) ?? [];
    conversation.push(message);
    byConversation.set(message.conversation_id, conversation);
  }

  for (const conversation of byConversation.values()) {
    let prompt: CostMessage | null = null;
    let agents = new Set<string>();
    const flush = (): void => {
      if (!prompt) return;
      const ids = [...agents];
      const inputRate = ids.length > 0
        ? ids.reduce((total, id) => total + ratesFor(id).input, 0)
        : FALLBACK_RATE.input;
      charges.push({
        prompt,
        agents: ids,
        estimatedUsd: prompt.content.length / CHARS_PER_TOKEN_ESTIMATE * inputRate,
      });
    };

    for (const message of conversation) {
      if (message.role === "user") {
        flush();
        prompt = message;
        agents = new Set<string>();
      } else if (prompt && (message.role === "assistant" || message.role === "judge")) {
        agents.add(message.author_id);
      }
    }
    flush();
  }
  return charges;
}

/**
 * Coût de sortie d'un message d'agent. 0 pour un message utilisateur.
 *
 * `streaming` compte AUTANT que `done` : les tokens déjà reçus sont déjà
 * produits, donc déjà facturés. Ne compter que `done` figeait le compteur
 * pendant toute la génération, puis le faisait sauter d'un coup à la fin
 * (audit ticket unique 2026-08-10, P2 #39). `error` reste à 0.
 */
export function messageCost(m: CostMessage): number {
  if (m.status !== "done" && m.status !== "streaming") return 0;
  if (!m.content) return 0;
  if (m.role === "user" || m.role === "system") return 0;
  const tokens = m.content.length / CHARS_PER_TOKEN_ESTIMATE;
  return tokens * ratesFor(m.author_id).output;
}

/**
 * Coût d'entrée des messages utilisateur : le prompt est envoyé à chaque agent
 * qui répond. Sans ce terme, une conversation dont les réponses ne sont pas
 * encore arrivées affichait « TOKENS 15 / SESSION $0.000 ».
 */
export function promptCost(messages: readonly CostMessage[]): number {
  return promptInputCharges(messages)
    .reduce((total, charge) => total + charge.estimatedUsd, 0);
}

export function totalSessionCost(messages: readonly CostMessage[]): number {
  let total = promptCost(messages);
  for (const m of messages) total += messageCost(m);
  return total;
}

export function costsByAuthor(messages: readonly CostMessage[]): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const m of messages) {
    const c = messageCost(m);
    if (c > 0) acc[m.author_id] = (acc[m.author_id] ?? 0) + c;
  }
  // Chaque prompt est réparti uniquement sur les agents de son propre tour.
  for (const charge of promptInputCharges(messages)) {
    const tokens = charge.prompt.content.length / CHARS_PER_TOKEN_ESTIMATE;
    for (const id of charge.agents) {
      const cost = tokens * ratesFor(id).input;
      if (cost > 0) acc[id] = (acc[id] ?? 0) + cost;
    }
  }
  return acc;
}

export function totalTokenCount(messages: readonly CostMessage[]): number {
  let acc = 0;
  for (const m of messages) {
    if (m.status === "error" && m.role !== "user") continue;
    acc += approxTokensFromContent(m.content);
  }
  return acc;
}

const USAGE_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Agrège les messages persistés sur sept jours civils UTC. Chaque message est
 * attribué au jour de `created_at`; les conversations restent séparées pour
 * appliquer exactement la même estimation de fan-out que `totalSessionCost`.
 */
export function aggregateEstimatedCostsByUtcDay(
  messages: readonly CostMessage[],
  now?: Date,
): EstimatedUsageDay[] {
  if (now === undefined) now = new Date();
  const todayStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const start = todayStart - (USAGE_DAYS - 1) * DAY_MS;
  const end = todayStart + DAY_MS;
  const days = Array.from({ length: USAGE_DAYS }, (_, index) => ({
    date: new Date(start + index * DAY_MS).toISOString().slice(0, 10),
    estimatedUsd: 0,
  }));
  const dayIndex = new Map(days.map((day, index) => [day.date, index]));
  const byConversation = new Map<string, CostMessage[]>();
  for (const message of messages) {
    const conversation = byConversation.get(message.conversation_id) ?? [];
    conversation.push(message);
    byConversation.set(message.conversation_id, conversation);
  }

  const addToDay = (createdAt: string, cost: number): void => {
    const timestamp = Date.parse(createdAt);
    if (!Number.isFinite(timestamp) || timestamp < start || timestamp >= end) return;
    const key = new Date(timestamp).toISOString().slice(0, 10);
    const index = dayIndex.get(key);
    if (index !== undefined) days[index]!.estimatedUsd += cost;
  };

  for (const conversation of byConversation.values()) {
    for (const charge of promptInputCharges(conversation)) {
      addToDay(charge.prompt.created_at, charge.estimatedUsd);
    }
    for (const message of conversation) {
      addToDay(message.created_at, messageCost(message));
    }
  }
  return days;
}

/** Politique d'affichage commune : un coût positif ne devient jamais `$0.00`. */
export function formatEstimatedUsd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  if (value === 0) return "$0.00";
  if (value < 0.0001) return "<$0.0001";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

/** Plafond quotidien des agents (serveur) et dépense qu'il borne, jour par jour. */
export interface AgentBudget {
  capUsd: number;
  agentCostsUsd: number[];
}

const isUsd = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Plafond joint à la réponse Usage 7j ; null si absent ou invalide. */
export function parseAgentBudget(raw: unknown): AgentBudget | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { dailyBudgetUsd, agentCostsUsd } = raw as { dailyBudgetUsd?: unknown; agentCostsUsd?: unknown };
  if (!isUsd(dailyBudgetUsd)) return null;
  if (!Array.isArray(agentCostsUsd) || agentCostsUsd.length !== USAGE_DAYS || !agentCostsUsd.every(isUsd)) return null;
  return { capUsd: dailyBudgetUsd, agentCostsUsd };
}

/** Valide la réponse HTTP, considérée non fiable jusqu'à ce contrôle. */
export function parseSevenDayUsage(raw: unknown): SevenDayUsageSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Partial<SevenDayUsageSummary>;
  if (
    candidate.basis !== "persisted_messages_estimate_v1" ||
    candidate.timezone !== "UTC" ||
    !Array.isArray(candidate.days) ||
    candidate.days.length !== USAGE_DAYS ||
    typeof candidate.totalEstimatedUsd !== "number" ||
    !Number.isFinite(candidate.totalEstimatedUsd) ||
    candidate.totalEstimatedUsd < 0
  ) {
    return null;
  }
  const days = candidate.days.map((day) => {
    if (!day || typeof day !== "object" || Array.isArray(day)) return null;
    const value = day as { date?: unknown; estimatedUsd?: unknown };
    if (
      typeof value.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
      typeof value.estimatedUsd !== "number" ||
      !Number.isFinite(value.estimatedUsd) ||
      value.estimatedUsd < 0
    ) {
      return null;
    }
    return { date: value.date, estimatedUsd: value.estimatedUsd };
  });
  if (days.some((day) => day === null)) return null;
  const validDays = days as EstimatedUsageDay[];
  for (let index = 1; index < validDays.length; index += 1) {
    const previous = Date.parse(`${validDays[index - 1]!.date}T00:00:00.000Z`);
    const current = Date.parse(`${validDays[index]!.date}T00:00:00.000Z`);
    if (!Number.isFinite(previous) || current - previous !== DAY_MS) return null;
  }
  const sum = validDays.reduce((total, day) => total + day.estimatedUsd, 0);
  if (Math.abs(sum - candidate.totalEstimatedUsd) > 1e-12) return null;
  return {
    basis: candidate.basis,
    timezone: candidate.timezone,
    days: validDays,
    totalEstimatedUsd: candidate.totalEstimatedUsd,
  };
}
