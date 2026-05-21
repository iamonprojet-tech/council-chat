import type { Message } from "./types.ts";

interface RatePerToken {
  input: number;
  output: number;
}

// Tarifs USD par token (estimés à fin avril 2026).
export const AGENT_RATES: Record<string, RatePerToken> = {
  claude: { input: 0.000003, output: 0.000015 },
  codex: { input: 0.0000025, output: 0.000010 },
  gemini: { input: 0.00000125, output: 0.000005 },
  kimi: { input: 0.000001, output: 0.000004 },
  perplexity: { input: 0.000005, output: 0.000015 },
  mock: { input: 0.0000001, output: 0.0000001 },
};

const CHARS_PER_TOKEN_ESTIMATE = 4;

export function approxTokensFromContent(content: string): number {
  return Math.floor(content.length / CHARS_PER_TOKEN_ESTIMATE);
}

function rateFor(authorId: string, role: string): number {
  const r = AGENT_RATES[authorId];
  if (!r) return 0;
  return role === "user" ? r.input : r.output;
}

export function messageCost(m: Message): number {
  if (m.status !== "done" || !m.content) return 0;
  const tokens = m.content.length / CHARS_PER_TOKEN_ESTIMATE;
  return tokens * rateFor(m.author_id, m.role);
}

export function totalSessionCost(messages: Message[]): number {
  let total = 0;
  for (const m of messages) total += messageCost(m);
  return total;
}

export function costsByAuthor(messages: Message[]): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const m of messages) {
    const c = messageCost(m);
    if (c > 0) acc[m.author_id] = (acc[m.author_id] ?? 0) + c;
  }
  return acc;
}

export function totalTokenCount(messages: Message[]): number {
  let acc = 0;
  for (const m of messages) acc += approxTokensFromContent(m.content);
  return acc;
}
