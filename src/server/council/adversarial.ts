// Adversarial round — Phase 3 PR-B.
//
// Intègre l'Avocat du Diable (proposition Gemini #4 réintégrée comme
// round du débat, pas étape externe). Une IA reçoit explicitement la
// mission "trouve pourquoi ce plan va échouer".
//
// Le résultat est annoté pour que le juge sache que c'était un rôle
// adversarial (et non l'opinion authentique de l'IA). Sans ça,
// l'orchestrateur prendrait l'IA pour un dissident.

import { getExpertProfile } from "./expert_profiles.ts";

/** Une objection levée par l'Avocat du Diable. */
export interface AdversarialObjection {
  /** Identifiant de l'IA qui a joué le rôle. */
  playedBy: string;
  /** Catégorie : edge-case, regression, hypothesis, cascade, sad-path. */
  category: AdversarialCategory;
  /** Description courte. */
  summary: string;
  /** Détail. */
  detail: string;
  /** Sévérité estimée. */
  severity: "info" | "warn" | "block";
}

export type AdversarialCategory =
  | "edge-case"
  | "regression"
  | "hypothesis"
  | "cascade"
  | "sad-path"
  | "scope-creep"
  | "no-objection";

/** Résultat du round adversarial. */
export interface AdversarialRoundResult {
  /** L'IA qui a joué le rôle. */
  playedBy: string;
  /** Objections soulevées. */
  objections: AdversarialObjection[];
  /** Le rôle a-t-il identifié au moins une faille bloquante ? */
  hasBlockingObjection: boolean;
  /** Texte synthétique pour le juge. */
  summary: string;
}

/**
 * Construit le system prompt pour le tour adversarial, basé sur le
 * profil expert "devil-advocate". Inclut un format de sortie structuré
 * pour faciliter le parsing.
 */
export function buildAdversarialPrompt(planUnderReview: string): string {
  const profile = getExpertProfile("devil-advocate");
  if (!profile) {
    throw new Error("Profil devil-advocate introuvable");
  }
  return (
    profile.systemPrompt +
    "\n\n" +
    "---\n\n" +
    `PLAN À ATTAQUER :\n${planUnderReview}\n\n` +
    "---\n\n" +
    "FORMAT DE SORTIE — JSON strict, un objet par ligne :\n" +
    `{"category":"edge-case|regression|hypothesis|cascade|sad-path|scope-creep","severity":"info|warn|block","summary":"...","detail":"..."}\n\n` +
    "Si après réflexion sincère tu ne trouves aucune objection sérieuse :\n" +
    `{"category":"no-objection","severity":"info","summary":"Aucune objection technique majeure","detail":"..."}\n\n` +
    "Pas de markdown, pas de bullet points autour du JSON. Une ligne = un objet."
  );
}

/**
 * Parse la sortie de l'IA adversariale en objections structurées.
 * Tolérant : ignore les lignes non-JSON. Si rien ne parse, retourne
 * une seule objection "no-objection" (verdict implicite).
 */
export function parseAdversarialOutput(
  playedBy: string,
  rawOutput: string,
): AdversarialRoundResult {
  const lines = rawOutput.split("\n");
  const objections: AdversarialObjection[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed) as Partial<{
        category: AdversarialCategory;
        severity: "info" | "warn" | "block";
        summary: string;
        detail: string;
      }>;
      if (
        typeof obj.category === "string" &&
        typeof obj.severity === "string" &&
        typeof obj.summary === "string"
      ) {
        objections.push({
          playedBy,
          category: obj.category,
          severity: obj.severity,
          summary: obj.summary,
          detail: obj.detail ?? "",
        });
      }
    } catch {
      /* ligne non-JSON : ignorée */
    }
  }

  // Fallback : si rien n'a parsé mais le texte est non vide, on
  // considère qu'aucune objection structurée n'a été produite.
  if (objections.length === 0 && rawOutput.trim().length > 0) {
    objections.push({
      playedBy,
      category: "no-objection",
      severity: "info",
      summary: "(format inattendu — output non structuré)",
      detail: rawOutput.slice(0, 500),
    });
  }

  const hasBlockingObjection = objections.some((o) => o.severity === "block");
  return {
    playedBy,
    objections,
    hasBlockingObjection,
    summary: buildAdversarialSummary(playedBy, objections, hasBlockingObjection),
  };
}

function buildAdversarialSummary(
  playedBy: string,
  objections: AdversarialObjection[],
  hasBlocking: boolean,
): string {
  if (objections.length === 0) {
    return `${playedBy} (rôle Avocat du Diable) : pas d'objection émise.`;
  }
  if (objections.length === 1 && objections[0].category === "no-objection") {
    return `${playedBy} (rôle Avocat du Diable) : aucune objection technique majeure trouvée.`;
  }
  const byCategory: Record<string, number> = {};
  for (const o of objections) {
    byCategory[o.category] = (byCategory[o.category] ?? 0) + 1;
  }
  const dist = Object.entries(byCategory)
    .map(([c, n]) => `${c}:${n}`)
    .join(", ");
  return (
    `${playedBy} (rôle Avocat du Diable) : ${objections.length} objection(s) — ` +
    `${dist}. ${hasBlocking ? "⚠️ Au moins une objection BLOCK." : "Pas de blocage."}`
  );
}

/**
 * Indique si on peut continuer le débat malgré le round adversarial.
 * Règle simple : si une objection "block" → arrêt requis.
 */
export function adversarialAllowsContinuation(
  result: AdversarialRoundResult,
): boolean {
  return !result.hasBlockingObjection;
}
