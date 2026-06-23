// Brief 1 v0.89.4 — Codex P1 audit fix: whitelist env for spawned agents.
//
// Symptôme: `runner.ts` spawnait les agents avec `env: { ...process.env, ...opts.env }`
// → tous les secrets boby (BOBY_GATEWAY_KEY, OPENROUTER_API_KEY, DOPPLER_*,
// MOONSHOT_API_KEY, ANTHROPIC_API_KEY...) étaient visibles dans le `process.env`
// de l'agent spawné. Un agent compromis pouvait lire / exfiltrer.
//
// Fix: whitelist explicite par profil. Aucun fallback "tout process.env".
// Profil inconnu → refuser (lance une erreur, pas une silent leak).
//
// Note: ce fichier reproduit volontairement la logique de
// `src/server/connectors/process.ts:safeEnv` sans la réutiliser directement,
// parce que la signature est différente (RunAgentOptions vs RunOptions)
// et qu'on veut un set de profils orienté agents (claude-code / codex /
// gemini / kimi / shell) plutôt que connectors.

export type AgentProfile = "claude-code" | "codex" | "gemini" | "kimi" | "shell";

// Variables système toujours autorisées (PATH, HOME, locale, etc.).
// AUCUN secret applicatif ici.
const BASE_EXACT: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TERM",
  "TMPDIR",
  "PWD",
  "NODE_ENV",
]);
const BASE_PREFIXES: readonly string[] = ["LC_", "XDG_"];
// Clés API réservées au runner sandboxé (gateway souverain) — jamais à un agent
// host, qui utilise son abo/auth. Matche les prefixes ANTHROPIC_/OPENAI_ sinon.
// (Source unique : src/server/connectors/process.ts:GATEWAY_ONLY_KEYS — dupliqué
// volontairement ici comme le reste de ce module, cf en-tête.)
const GATEWAY_ONLY_KEYS: ReadonlySet<string> = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);

// Variables propres à chaque agent. Format: { exact, prefixes }.
// Tout secret boby interne (BOBY_*, DOPPLER_*, OPENROUTER_*, etc.) est
// EXCLU partout — les agents n'ont aucune raison légitime de les voir.
const PROFILES: Record<AgentProfile, { exact: readonly string[]; prefixes: readonly string[] }> = {
  "claude-code": {
    // PAS la clé API : l'agent host s'authentifie via l'abo Max (~/.claude). La clé
    // API est RÉSERVÉE au runner sandboxé (gateway souverain) — cf GATEWAY_ONLY_KEYS.
    exact: [],
    prefixes: ["CLAUDE_", "ANTHROPIC_"],
  },
  codex: {
    // PAS la clé API (idem : abo/auth ~/.codex ; clé OpenAI réservée au gateway).
    exact: [],
    prefixes: ["CODEX_", "OPENAI_"],
  },
  gemini: {
    exact: ["GOOGLE_APPLICATION_CREDENTIALS"],
    prefixes: ["GEMINI_", "GOOGLE_"],
  },
  kimi: {
    exact: ["MOONSHOT_API_KEY"],
    prefixes: ["KIMI_", "MOONSHOT_"],
  },
  shell: {
    // Aucun secret — uniquement la base système.
    exact: [],
    prefixes: [],
  },
};

/**
 * Construit l'env passé à un agent spawné. Aucune variable de boby
 * (gateway key, doppler, openrouter, etc.) ne fuit. Le PATH est étendu
 * avec ~/.local/bin pour résoudre les CLIs installés via uv/pip user.
 *
 * @throws Error si le profil n'est pas reconnu (pas de fallback permissif).
 */
export function safeAgentEnv(profile: AgentProfile): NodeJS.ProcessEnv {
  const spec = PROFILES[profile];
  if (!spec) {
    throw new Error(
      `safeAgentEnv: profil agent inconnu \`${profile}\`. ` +
        `Profils supportés: ${Object.keys(PROFILES).join(", ")}.`,
    );
  }
  const exactSet = new Set([...BASE_EXACT, ...spec.exact]);
  const prefixes = [...BASE_PREFIXES, ...spec.prefixes];

  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (GATEWAY_ONLY_KEYS.has(k)) continue; // clé API réservée au gateway, jamais à l'agent host
    if (exactSet.has(k) || prefixes.some((p) => k.startsWith(p))) {
      out[k] = v;
    }
  }

  // Ajoute ~/.local/bin pour les CLIs installés via uv tool / pip --user.
  const home = out.HOME;
  if (home) {
    const userBin = `${home}/.local/bin`;
    const currentPath = out.PATH ?? "";
    if (!currentPath.split(":").includes(userBin)) {
      out.PATH = currentPath ? `${currentPath}:${userBin}` : userBin;
    }
  }
  return out;
}

/**
 * Heuristique simple pour détecter le profil agent depuis la commande.
 * Si la commande n'est pas reconnue, on retourne `shell` (le profil le
 * plus restrictif : aucun secret).
 */
export function detectAgentProfile(command: string): AgentProfile {
  const lower = command.toLowerCase();
  if (lower.includes("codex")) return "codex";
  if (lower.includes("claude")) return "claude-code";
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("kimi")) return "kimi";
  return "shell";
}
