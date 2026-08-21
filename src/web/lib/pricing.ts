import type { Message } from "./types.ts";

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

/**
 * Agents ayant réellement répondu dans la conversation. Le prompt de
 * l'utilisateur est lu par CHACUN d'eux (fan-out council), c'est donc autant
 * de tokens d'entrée facturés.
 */
function respondingAgents(messages: Message[]): string[] {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant" || m.role === "judge") ids.add(m.author_id);
  }
  return [...ids];
}

/**
 * Coût de sortie d'un message d'agent. 0 pour un message utilisateur.
 *
 * `streaming` compte AUTANT que `done` : les tokens déjà reçus sont déjà
 * produits, donc déjà facturés. Ne compter que `done` figeait le compteur
 * pendant toute la génération, puis le faisait sauter d'un coup à la fin
 * (audit ticket unique 2026-08-10, P2 #39). `error` reste à 0.
 */
export function messageCost(m: Message): number {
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
export function promptCost(messages: Message[]): number {
  const agents = respondingAgents(messages);
  // Aucun agent n'a encore répondu : on facture le prompt une fois, au tarif
  // de repli, plutôt que d'afficher zéro alors que l'appel est parti.
  const inputRates = agents.length > 0
    ? agents.map((id) => ratesFor(id).input)
    : [FALLBACK_RATE.input];
  const perToken = inputRates.reduce((a, b) => a + b, 0);

  let total = 0;
  for (const m of messages) {
    if (m.role !== "user" || !m.content) continue;
    total += (m.content.length / CHARS_PER_TOKEN_ESTIMATE) * perToken;
  }
  return total;
}

export function totalSessionCost(messages: Message[]): number {
  let total = promptCost(messages);
  for (const m of messages) total += messageCost(m);
  return total;
}

export function costsByAuthor(messages: Message[]): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const m of messages) {
    const c = messageCost(m);
    if (c > 0) acc[m.author_id] = (acc[m.author_id] ?? 0) + c;
  }
  // Le coût du prompt est réparti sur les agents qui l'ont lu, sinon la somme
  // par agent ne recompose pas le total de session.
  const agents = respondingAgents(messages);
  const userTokens = messages
    .filter((m) => m.role === "user")
    .reduce((a, m) => a + m.content.length / CHARS_PER_TOKEN_ESTIMATE, 0);
  for (const id of agents) {
    const c = userTokens * ratesFor(id).input;
    if (c > 0) acc[id] = (acc[id] ?? 0) + c;
  }
  return acc;
}

export function totalTokenCount(messages: Message[]): number {
  let acc = 0;
  for (const m of messages) {
    if (m.status === "error" && m.role !== "user") continue;
    acc += approxTokensFromContent(m.content);
  }
  return acc;
}
