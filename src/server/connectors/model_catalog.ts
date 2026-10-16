// Modèles réellement disponibles par IA (vérifiés le 2026-10-16 : `claude --model`,
// `codex debug models`, `agy models`, ~/.kimi/config.toml sur le VPS). Liste
// fermée : un modèle absent d'ici n'est jamais transmis au CLI (pas d'injection
// d'option par la commande WebSocket).
export interface ModelOption {
  id: string;
  label: string;
}
export interface ModelCatalogEntry {
  /** Modèle utilisé quand rien n'est choisi. */
  default: string;
  /** Proposé en mode Simple. */
  recommended: string;
  options: ModelOption[];
}

export const MODEL_CATALOG: Record<string, ModelCatalogEntry> = {
  claude: {
    default: "opus",
    recommended: "opus",
    options: [
      { id: "opus", label: "Claude Opus 5.5 (le plus capable)" },
      { id: "sonnet", label: "Claude Sonnet 5.5 (plus rapide)" },
      { id: "haiku", label: "Claude Haiku 5.5 (très rapide)" },
    ],
  },
  codex: {
    default: "gpt-6-astra",
    recommended: "gpt-6-astra",
    options: [
      { id: "gpt-6-astra", label: "GPT-6 Astra (le plus capable)" },
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
      { id: "gpt-6-sol", label: "GPT-6 Sol" },
      { id: "gpt-6-luna", label: "GPT-6 Luna" },
      { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
      { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
      { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
    ],
  },
  gemini: {
    default: "gemini-3.8-flash-low",
    recommended: "gemini-3.8-flash-low",
    options: [
      { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (rapide)" },
      { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (réflexion moyenne)" },
      { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (réflexion poussée)" },
      { id: "gemini-4-argon-low", label: "Gemini 4 Argon (rapide)" },
      { id: "gemini-4-argon-medium", label: "Gemini 4 Argon (réflexion moyenne)" },
      { id: "gemini-4-argon-high", label: "Gemini 4 Argon (réflexion poussée)" },
    ],
  },
  kimi: {
    default: "kimi-code/k3",
    recommended: "kimi-code/k3",
    options: [
      { id: "kimi-code/k3", label: "Kimi K3" },
      { id: "kimi-code/k3-256k", label: "Kimi K3 (long contexte)" },
      { id: "kimi-code/kimi-for-coding", label: "Kimi for Coding" },
      { id: "kimi-code/kimi-for-coding-highspeed", label: "Kimi for Coding (rapide)" },
    ],
  },
};

/** Le modèle demandé s'il est connu pour cette IA, sinon le repli (défaut du connecteur). */
export function resolveModel(connectorId: string, requested: string | undefined, fallback: string): string {
  if (requested && hasModel(connectorId, requested)) return requested;
  return fallback;
}

/** Vrai seulement pour une IA du catalogue (jamais une propriété héritée : `constructor`, `__proto__`) et un de ses modèles. */
export function hasModel(connectorId: string, model: string): boolean {
  return Object.hasOwn(MODEL_CATALOG, connectorId) && MODEL_CATALOG[connectorId].options.some((o) => o.id === model);
}

const ENV_MODEL: Record<string, string> = { claude: "CLAUDE_CLI_MODEL", codex: "CODEX_CLI_MODEL", gemini: "GEMINI_CLI_MODEL", kimi: "KIMI_CLI_MODEL" };

/** Catalogue d'une IA tel que le serveur l'utilise : le modèle par défaut suit la configuration du serveur. */
export function catalogFor(connectorId: string, env: NodeJS.ProcessEnv = process.env): ModelCatalogEntry | undefined {
  if (!Object.hasOwn(MODEL_CATALOG, connectorId)) return undefined;
  const base = MODEL_CATALOG[connectorId];
  const set = env[ENV_MODEL[connectorId]]?.trim();
  if (!set || set === base.default) return base;
  const options = base.options.some((o) => o.id === set) ? base.options : [{ id: set, label: `${set} (réglé sur le serveur)` }, ...base.options];
  return { default: set, recommended: set, options };
}

/** Libellé lisible d'un modèle ; l'identifiant brut si inconnu (jamais inventé). */
export function modelLabel(connectorId: string, id: string): string {
  return MODEL_CATALOG[connectorId]?.options.find((o) => o.id === id)?.label ?? id;
}
