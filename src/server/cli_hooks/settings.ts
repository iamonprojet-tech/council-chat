// Spec 008 — fichier `--settings` injecté à chaque run `claude` piloté par boby.
//
// Le fichier déclare UNIQUEMENT des hooks `command` (chacun lance le shim Node)
// et une `statusLine`. Aucune clé `permissions`, `mcpServers`, `env` ou
// `disableAllHooks` : il n'élargit aucun droit. `--settings` se superpose aux
// settings de l'hôte pour la session ; les hooks des settings tournent en `-p`
// sans dialogue (doc hooks « Workspace trust »).
//
// Rien de volatil ici (ni run_id, ni jeton, ni horodatage) : le per-run passe par
// l'environnement (BOBY_HOOK_SOCK / BOBY_HOOK_RUN / BOBY_HOOK_TOKEN). Le prompt
// système reste donc cache-stable.

/** Les 11 frontières écoutées, dans l'ordre du cycle de vie d'une session. */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Notification",
  "Stop",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "SessionEnd",
] as const;

export type HookEventName = (typeof HOOK_EVENTS)[number];

/** Délai (secondes) accordé par le CLI à chaque hook ; le shim s'arrête bien avant (5 s). */
export const HOOK_TIMEOUT_S = 10;

const MATCHED_EVENTS: ReadonlySet<HookEventName> = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);

export interface ClaudeHookSettingsInput {
  /** Binaire Node qui exécute le shim (`process.execPath` sur l'hôte, `node` dans la cage). */
  nodePath: string;
  /** Chemin du shim tel que vu par le processus `claude`. */
  shimPath: string;
  /** Mode enforce : le shim répond `deny` quand le pont est injoignable (fail-closed). */
  enforce: boolean;
}

/**
 * Quote POSIX minimale pour un mot de commande. Les chemins viennent de boby
 * (racine de données, `process.execPath`) : un caractère de contrôle ou une
 * apostrophe n'y a aucune raison d'être, on refuse plutôt que d'échapper.
 */
export function shellQuote(word: string): string {
  if (word.length === 0) throw new Error("shellQuote : mot vide");
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(word)) throw new Error("shellQuote : caractère de contrôle refusé");
  if (word.includes("'")) throw new Error("shellQuote : apostrophe refusée");
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(word)) return word;
  return `'${word}'`;
}

/** Objet JSON prêt à être sérialisé dans `settings.json`. */
export function buildClaudeHookSettings(input: ClaudeHookSettingsInput): Record<string, unknown> {
  const base = `${shellQuote(input.nodePath)} ${shellQuote(input.shimPath)}`;
  const hookCommand = input.enforce ? `${base} --enforce` : base;
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    const entry: Record<string, unknown> = {};
    if (MATCHED_EVENTS.has(event)) entry.matcher = "*";
    entry.hooks = [{ type: "command", command: hookCommand, timeout: HOOK_TIMEOUT_S }];
    hooks[event] = [entry];
  }
  return {
    hooks,
    statusLine: { type: "command", command: `${base} --status`, padding: 0 },
  };
}
