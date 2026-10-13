// Spec 009 — Invocation manuelle `$nom` depuis le composer.
//
// Les jetons ne proviennent QUE de `SendCommand.text` (le message de Bibi), jamais
// d'une sortie de modèle ni d'un résultat d'outil réinjecté comme prompt : le tour
// est enveloppé par `runWithSkillInvocations` (orchestrator.runTurn) et chaque
// injection lit les jetons dans ce contexte asynchrone. Le message stocké garde
// ses jetons tels quels (aucun changement de protocole).

import { AsyncLocalStorage } from "node:async_hooks";

/** Regex de la spec : `$nom` isolé par des blancs ou les bords du texte. */
export const SKILL_TOKEN_RE = /(?:^|\s)\$([a-z0-9][a-z0-9-]{0,63})(?=\s|$)/g;
export const MAX_INVOCATIONS = 3;

export function extractSkillTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(SKILL_TOKEN_RE)) {
    const name = m[1]!;
    // `$5`, `$100` : un montant, pas une skill (un nom purement numérique n'est
    // jamais apparié — il n'en existe pas d'utile et le bruit d'audit serait constant).
    if (/^\d+$/.test(name)) continue;
    if (out.includes(name)) continue;
    out.push(name);
    if (out.length >= MAX_INVOCATIONS) break;
  }
  return out;
}

export interface SkillInvocationStore {
  tokens: string[];
  /** Jetons déjà comptés (télémétrie + audit) pour ce tour : un seul décompte
   *  par message malgré le fan-out vers N connecteurs. */
  counted: Set<string>;
}

const invocations = new AsyncLocalStorage<SkillInvocationStore>();

export function runWithSkillInvocations<T>(text: string, fn: () => Promise<T>): Promise<T> {
  return invocations.run({ tokens: extractSkillTokens(text), counted: new Set() }, fn);
}

export function currentSkillInvocations(): SkillInvocationStore | undefined {
  return invocations.getStore();
}
