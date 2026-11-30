// Modèles réellement disponibles par IA (vérifiés le 2026-10-16 : `claude --model`,
// `codex debug models`, `agy models`, ~/.kimi/config.toml sur le VPS ; complétés le 2026-11-30
// d'après `codex debug models`, `agy models` et `grok models`, chaque ajout essayé par un appel réel). Liste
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
      { id: "fable", label: "Claude Fable 5.2 (le plus avancé)" },
      { id: "opus", label: "Claude Opus 5.5 (très capable)" },
      { id: "sonnet", label: "Claude Sonnet 5.5 (plus rapide)" },
      { id: "haiku", label: "Claude Haiku 5.5 (très rapide)" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (version précise)" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (version précise)" },
    ],
  },
  codex: {
    default: "gpt-6-astra",
    recommended: "gpt-6-astra",
    options: [
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (le plus capable)" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (rapide, usage courant)" },
      { id: "gpt-6-astra", label: "GPT-6 Astra (génération précédente)" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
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
      { id: "gemini-4-neon-low", label: "Gemini 4 Neon (rapide)" },
      { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (réflexion moyenne)" },
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (réflexion poussée)" },
      { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (rapide)" },
      { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (réflexion moyenne)" },
      { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (réflexion poussée)" },
      { id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (rapide)" },
      { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (réflexion moyenne)" },
      { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (réflexion poussée)" },
    ],
  },
  // Grok : `grok models` donne grok-4.7 par défaut ; boby forçait l'ancien 4.6 sans laisser le choix.
  grok_api: {
    default: "grok-4.7",
    recommended: "grok-4.7",
    options: [
      { id: "grok-4.7", label: "Grok 4.7 (le plus récent)" },
      { id: "grok-4.7-build-fast", label: "Grok 4.7 (rapide)" },
      { id: "grok-4.6", label: "Grok 4.6" },
      { id: "grok-4.5", label: "Grok 4.5" },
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
  // Modèles gratuits d'OpenCode répondant en moins de 15 s, essayés le 2026-10-16 (opencode-ai 1.18.34).
  // La liste de `opencode models` change d'un jour à l'autre ; nemotron-3-ultra-free et
  // nemotron-3.5-lightning-free ne répondaient jamais : exclus.
  opencode: {
    default: "opencode/big-pickle",
    recommended: "opencode/big-pickle",
    options: [
      { id: "opencode/big-pickle", label: "Big Pickle (gratuit)" },
      { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash (gratuit)" },
      { id: "opencode/glm-5.3-flash-free", label: "GLM 5.3 Flash (gratuit)" },
      { id: "opencode/mimo-v2.6-flash-free", label: "MiMo V2.6 Flash (gratuit)" },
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
  return catalogFor(connectorId)?.options.some((o) => o.id === model) === true;
}

const ENV_MODEL: Record<string, string> = { claude: "CLAUDE_CLI_MODEL", codex: "CODEX_CLI_MODEL", gemini: "GEMINI_CLI_MODEL", kimi: "KIMI_CLI_MODEL", opencode: "OPENCODE_CLI_MODEL", grok_api: "GROK_CLI_MODEL" };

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
