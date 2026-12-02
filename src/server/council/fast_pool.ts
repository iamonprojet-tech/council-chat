// "Council rapide" (option A, 11-juin) — réduit la latence perçue : un tour 8-IA
// est lent à cause des relais de RAISONNEMENT (mesuré : minimax ~56s, kimi ~60s,
// codex ~80s, deepseek ~93s, grok ~115s, claude/gemini pendent par intermittence
// jusqu'à 120s). Par défaut on n'interroge qu'un SOUS-POOL de modèles vifs ; le
// council 8-IA COMPLET reste accessible "sur demande" (l'utilisateur écrit
// « council complet », « tous les modèles », …).
//
// Gaté (`council.fast_pool.enabled`, défaut OFF → 0 régression). Membres
// configurables (`council.fast_pool.members`, CSV d'ids de connecteurs).

import { getSetting } from "../db.ts";
import type { Connector } from "../connectors/types.ts";
import type { SendCommand } from "../protocol.ts";

// Sous-pool par défaut = les relais qui répondent vite ET de façon fiable
// (pas de hang). grok (lent ~115s) et claude/gemini (hangs) exclus par défaut.
const DEFAULT_MEMBERS = ["codex", "kimi", "deepseek_api"];

// IA retirées du roster (soft-removed le 2026-09-08) : ignorées si une valeur
// stockée les cite encore, sans réécrire le réglage (migration douce).
const RETIRED_MEMBERS = new Set(["minimax"]);

// Marqueurs « je veux TOUT le council » → on désactive le sous-pool pour ce tour.
const FULL_COUNCIL_RE =
  /\b(council|conseil)\s+(complet|entier)\b|\b(tous|toutes)\s+les\s+(mod[èe]les|ias?|agents)\b|\bfull\s+council\b/i;

export function isFastPoolEnabled(): boolean {
  return getSetting("council.fast_pool.enabled") === "true";
}

export function getFastPoolMembers(): string[] {
  const raw = getSetting("council.fast_pool.members");
  if (!raw) return DEFAULT_MEMBERS;
  const ids = raw.split(",").map((s) => s.trim()).filter((id) => id && !RETIRED_MEMBERS.has(id));
  return ids.length > 0 ? ids : DEFAULT_MEMBERS;
}

export function wantsFullCouncil(text: string): boolean {
  return typeof text === "string" && FULL_COUNCIL_RE.test(text);
}

export interface FastPoolResult {
  participants: Connector[];
  /** true si le pool a EFFECTIVEMENT été réduit (pour l'observabilité). */
  reduced: boolean;
}

/** Phrase du fil quand le Conseil rapide a retiré des IA cochées (et, au passage, le juge choisi). */
export function fastPoolNotice(selected: Connector[], kept: Connector[], judgeId?: string): string {
  const keptIds = new Set(kept.map((c) => c.id));
  const removed = selected.filter((c) => !keptIds.has(c.id));
  const judge = removed.find((c) => c.id === judgeId);
  return `Conseil rapide : ${removed.map((c) => c.displayName).join(", ")} ne répond${removed.length > 1 ? "ent" : ""} pas à ce tour, seuls ${kept.map((c) => c.displayName).join(", ")} sont consultés.`
    + (judge ? ` ${judge.displayName} n'est donc pas le juge.` : "")
    + " Écrivez « conseil complet » pour consulter toute l'équipe, ou éteignez ce réglage (Réglages, Avancé).";
}

/**
 * Réduit les participants au sous-pool rapide si activé ET si l'utilisateur n'a
 * pas demandé le council complet. Filet de sécurité : si le filtre vide le pool
 * (membres absents des participants), on conserve TOUS les participants — jamais 0.
 */
export function applyFastPool(
  participants: Connector[],
  text: string,
  mode?: SendCommand["mode"],
): FastPoolResult {
  if (mode === "direct" || mode === "boby" || mode === "projet" || mode === "agentique") {
    return { participants, reduced: false };
  }
  if (!isFastPoolEnabled() || wantsFullCouncil(text)) {
    return { participants, reduced: false };
  }
  const members = new Set(getFastPoolMembers());
  const fast = participants.filter((c) => members.has(c.id));
  if (fast.length === 0) return { participants, reduced: false }; // filet anti-pool-vide
  return { participants: fast, reduced: fast.length < participants.length };
}
