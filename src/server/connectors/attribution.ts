// Attribution réelle : quelles IA (identifiants du registre de connecteurs)
// exécutent une mission, un workflow ou un run agentique. Liste sans doublon,
// dans l'ordre d'entrée ; vide = « sans IA identifiée », jamais devinée.

import type { DriverIdentity } from "../agentic/identity.ts";

/** Préfixe fournisseur d'un modèle OpenRouter → IA du registre. */
const OPENROUTER_VENDOR: Record<string, string> = {
  anthropic: "claude",
  openai: "codex",
  google: "gemini",
  moonshotai: "kimi",
  deepseek: "deepseek_api",
  "x-ai": "grok_api",
  "z-ai": "glm_api",
};

/** IA qui pilote un run agentique ; `null` pour une simulation ou un fournisseur inconnu. */
export function agentIdForDriver(identity: DriverIdentity | undefined): string | null {
  if (!identity) return null;
  // Le seul pilote CLI est celui de Claude (`ClaudeCliToolDriver`).
  if (identity.provider === "cli") return "claude";
  if (identity.provider === "openrouter") return OPENROUTER_VENDOR[identity.model.split("/")[0]] ?? null;
  return null;
}

/** Ajoute `more` à `ids` sans doublon ni valeur vide, ordre d'entrée conservé. */
export function mergeAgentIds(ids: readonly string[], more: ReadonlyArray<string | null>): string[] {
  return [...new Set([...ids, ...more.filter((id): id is string => typeof id === "string" && id !== "")])];
}

/** Colonne `agent_ids_json` → liste ; illisible = vide. */
export function parseAgentIds(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? mergeAgentIds([], v.filter((x): x is string => typeof x === "string")) : [];
  } catch {
    return [];
  }
}
