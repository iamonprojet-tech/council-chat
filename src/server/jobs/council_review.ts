// 2.3 — Revue DÉCORRÉLÉE : garantir qu'au moins un reviewer est d'une LIGNÉE
// absente du planner, pour casser les angles morts communs (« revue corrélée »).
// Les 4 reviewers sont dispo en CLI sur l'hôte (vérifié live) :
//   claude=Anthropic, codex=OpenAI, gemini=Google, kimi=Moonshot.

import { cliBin, cliInstalled } from "../cli_bins.ts";
import { existsSync } from "node:fs";
import { getSetting } from "../db.ts";
import { connectorKnownDisconnected } from "../connectors/registry.ts";
import type { CouncilAgent } from "./council-runner.ts";

/** Lignée (famille d'entraînement) de chaque reviewer. */
export const LINEAGE: Record<CouncilAgent, string> = {
  claude: "anthropic",
  codex: "openai",
  gemini: "google",
  kimi: "moonshot",
};

const ALL_AGENTS: CouncilAgent[] = ["claude", "codex", "gemini", "kimi"];
// Préférence d'INJECTION d'une lignée disjointe : gemini (sortie propre, rapide)
// avant kimi (lignée la plus éloignée mais plus lent).
const DISJOINT_PREFERENCE: CouncilAgent[] = ["gemini", "kimi", "codex", "claude"];

/**
 * Lignée d'un id de connecteur council (planner) — best-effort. Permet de savoir
 * quelles familles le PLAN a déjà couvertes. Un id inconnu retourne l'id lui-même
 * (traité comme une lignée propre → on ne le compte pas comme « déjà couvert »
 * par Anthropic/OpenAI/Google/Moonshot).
 */
export function connectorLineage(id: string): string {
  const s = id.toLowerCase();
  // Alias modèles INCLUS (audit Codex HIGH) : sinon "sonnet"/"opus" → lignée
  // "propre" et un reviewer claude paraît disjoint d'un planner Anthropic = faux.
  if (/claude|anthropic|sonnet|opus|haiku/.test(s)) return "anthropic";
  if (/codex|openai|gpt|chatgpt|\bo[134]\b|4o/.test(s)) return "openai";
  if (/gemini|google|antigravity|^agy$|gemma|bard|palm/.test(s)) return "google";
  if (/kimi|moonshot/.test(s)) return "moonshot";
  // id réellement inconnu = sa propre lignée distincte (grok/deepseek/qwen/
  // mistral/minimax/glm/llama… SONT des familles différentes des 4 reviewers).
  return s;
}

export interface ReviewerResolution {
  reviewers: CouncilAgent[];
  /** true si AUCUNE lignée disjointe du planner n'a pu être garantie → escalade
   *  humaine/oracle conseillée (cf. brief 2.3). */
  correlated: boolean;
  /** Lignées finales du set de reviewers (audit/debug). */
  lineages: string[];
}

/**
 * Choisit un set de reviewers contenant ≥1 lignée ABSENTE du planner.
 * - `configured`      : pool voulu (réglage). Défaut claude+codex (prod inchangé).
 * - `available`       : reviewers réellement installés (CLI). Défaut : les 4.
 * - `plannerLineages` : lignées déjà couvertes par le plan (à éviter de répéter).
 *
 * Si le pool configuré ne contient aucune lignée disjointe, on INJECTE le premier
 * reviewer disponible d'une lignée absente. Si aucune n'est dispo → correlated:true.
 */
export function resolveReviewers(opts: {
  plannerLineages?: string[];
  configured?: CouncilAgent[];
  available?: CouncilAgent[];
} = {}): ReviewerResolution {
  const available = opts.available ?? ALL_AGENTS;
  const configured = (opts.configured ?? ["claude", "codex"]).filter((a) => available.includes(a));
  const planner = new Set(opts.plannerLineages ?? []);

  let reviewers = configured.length > 0 ? [...configured] : available.slice();

  const hasDisjoint = (): boolean => reviewers.some((a) => !planner.has(LINEAGE[a]));
  if (planner.size > 0 && !hasDisjoint()) {
    const inject = DISJOINT_PREFERENCE.find(
      (a) => available.includes(a) && !planner.has(LINEAGE[a]) && !reviewers.includes(a),
    );
    if (inject) reviewers.push(inject);
  }
  reviewers = [...new Set(reviewers)];
  const correlated = planner.size > 0 && !hasDisjoint();
  return { reviewers, correlated, lineages: [...new Set(reviewers.map((a) => LINEAGE[a]))] };
}

/**
 * Reviewers réellement INSTALLÉS (CLI présent) et non déconnectés de leur compte. Évite d'« injecter » une lignée
 * disjointe via un binaire absent qui ne ferait qu'ERROR (audit Codex MEDIUM).
 * `exists` injectable pour les tests.
 */
export function availableReviewers(exists: (p: string) => boolean = existsSync): CouncilAgent[] {
  const bins: Record<CouncilAgent, string> = {
    claude: cliBin("claude"),
    codex: cliBin("codex"),
    gemini: cliBin("gemini"),
    kimi: cliBin("kimi"),
  };
  return ALL_AGENTS.filter((a) => {
    if (getSetting(`killswitch:${a}`) === "1") return false;
    // Installé mais déconnecté de son compte (abonnement arrêté) : il ne rendrait qu'une erreur.
    if (connectorKnownDisconnected(a)) return false;
    try {
      return cliInstalled(bins[a], exists);
    } catch {
      return false;
    }
  });
}

/** Reviewers configurés (réglage `council.review.agents`, défaut claude+codex). */
export function getConfiguredReviewers(): CouncilAgent[] {
  const v = getSetting("council.review.agents");
  if (!v) return ["claude", "codex"];
  const parsed = v
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is CouncilAgent => (ALL_AGENTS as string[]).includes(s));
  return parsed.length > 0 ? parsed : ["claude", "codex"];
}
