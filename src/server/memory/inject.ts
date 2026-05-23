// PR4 — Injection mémoire dans les prompts agents.
//
// Quand une conversation a un project_id, on prepend un Project Memory
// Context Pack au system prompt envoyé aux connecteurs. Cap strict
// items/chars (cf context.ts).
//
// Si pas de project_id → pas d'injection. Aucun leak inter-projets.

import { buildContextPack } from "./context.ts";

/**
 * Préfixe `systemPrompt` avec le memory context pack du projet, si projet
 * fourni ET qu'il y a au moins un item actif. Sinon renvoie systemPrompt
 * tel quel.
 *
 * Marque les items inclus via touchMemoryItem (last_used_at) si touch=true.
 */
export function withMemoryPrefix(
  systemPrompt: string,
  projectId: string | null | undefined,
  opts: { maxItems?: number; maxChars?: number; touch?: boolean } = {},
): string {
  if (!projectId) return systemPrompt;
  const pack = buildContextPack({
    projectId,
    maxItems: opts.maxItems,
    maxChars: opts.maxChars,
    touch: opts.touch ?? true,
  });
  if (pack.text.length === 0) return systemPrompt;
  return `${pack.text}\n\n---\n\n${systemPrompt}`;
}

/**
 * Variante : retourne le bloc seul + métadonnées (utile pour l'UI /context).
 */
export function getMemoryContextForProject(
  projectId: string,
  opts: { maxItems?: number; maxChars?: number; query?: string; touch?: boolean } = {},
) {
  return buildContextPack({
    projectId,
    query: opts.query,
    maxItems: opts.maxItems,
    maxChars: opts.maxChars,
    touch: opts.touch ?? false,
  });
}
