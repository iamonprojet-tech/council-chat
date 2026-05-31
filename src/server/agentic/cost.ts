// Comptabilité coût + plafond $/run pour la boucle agentique (6.A.1).
//
// Trou fermé : maxIterations/maxToolCalls bornaient le NOMBRE de tours, jamais
// la DÉPENSE. Un run agentique pouvait brûler de l'argent sans kill-switch $.
// Ici on estime le coût de chaque appel modèle et on expose le plafond $/run ;
// la boucle s'arrête (statut cost_exceeded) dès qu'il est atteint.
//
// Estimation : usage réel (input/output tokens) si l'API le fournit ; sinon
// approximation par caractères (~4 chars/token) × prix $/Mtok du modèle.
// Conservateur (modèle inconnu → tarif cher) : on préfère sur-estimer et
// couper trop tôt que laisser filer la facture.

import { getSetting } from "../db.ts";

interface Price {
  /** USD par million de tokens d'entrée. */
  in: number;
  /** USD par million de tokens de sortie. */
  out: number;
}

// Prix indicatifs $/Mtok (mai 2026, ordre de grandeur). Affinables sans risque :
// l'estimation sert au garde-fou, pas à la facturation exacte.
const PRICES: Array<{ match: RegExp; price: Price }> = [
  { match: /opus/i, price: { in: 15, out: 75 } },
  { match: /sonnet/i, price: { in: 3, out: 15 } },
  { match: /haiku/i, price: { in: 0.8, out: 4 } },
  { match: /gpt-?5|o3|gpt-?4/i, price: { in: 5, out: 15 } },
  { match: /gemini/i, price: { in: 2.5, out: 10 } },
];
// Modèle inconnu → tarif élevé (sur-estimation = sûr).
const DEFAULT_PRICE: Price = { in: 5, out: 15 };

export function priceForModel(model: string): Price {
  for (const p of PRICES) if (p.match.test(model)) return p.price;
  return DEFAULT_PRICE;
}

function estTokensFromChars(chars: number): number {
  return Math.ceil(chars / 4);
}

function messagesChars(messages: Array<Record<string, unknown>>): number {
  let n = 0;
  for (const m of messages) {
    try {
      n += JSON.stringify(m).length;
    } catch {
      /* message non sérialisable : ignoré dans l'estimation */
    }
  }
  return n;
}

export interface UsageLike {
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
}

/**
 * Estime le coût USD d'UN appel modèle. Utilise `usage` réel si fourni
 * (input/output ou prompt/completion tokens) ; sinon estimation par chars.
 * Ne throw jamais.
 */
export function estimateCallCostUsd(
  model: string,
  inputMessages: Array<Record<string, unknown>>,
  output?: { content?: string; tool_calls?: unknown[] } | null,
  usage?: UsageLike | null,
): number {
  const price = priceForModel(model);
  const u = usage ?? {};
  const inTok = u.input_tokens ?? u.prompt_tokens ?? estTokensFromChars(messagesChars(inputMessages));
  const outFromUsage = u.output_tokens ?? u.completion_tokens;
  let outTok: number;
  if (typeof outFromUsage === "number") {
    outTok = outFromUsage;
  } else {
    const outChars =
      (output?.content?.length ?? 0) +
      (output?.tool_calls ? JSON.stringify(output.tool_calls).length : 0);
    outTok = estTokensFromChars(outChars);
  }
  return (inTok * price.in + outTok * price.out) / 1_000_000;
}

const DEFAULT_RUN_CAP_USD = 2.0;

/**
 * Plafond $ par run agentique (kill-switch). Réglage
 * `agentic.cost.max_usd_per_run`, défaut 2.0 USD. 0 = désactivé (illimité).
 */
export function getRunCostCapUsd(): number {
  const v = getSetting("agentic.cost.max_usd_per_run");
  if (v === null) return DEFAULT_RUN_CAP_USD;
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_RUN_CAP_USD;
}
