// Commande d'une IA lancée hors chat (routines, Telegram, council des jobs, revues).
// Avant : chemins du VPS écrits en dur dans quatre fichiers, donc « spawn /usr/bin/codex
// ENOENT » sur toute autre machine. Ordre : surcharge `BOBY_<IA>_BIN`, chemin historique du
// VPS s'il existe (le PATH de son service systemd ne contient pas ~/.local/bin), sinon le PATH.
import { existsSync } from "node:fs";

const VPS_BIN = {
  claude: "/home/ubuntu/.local/bin/claude",
  codex: "/usr/bin/codex",
  gemini: "/usr/bin/gemini",
  kimi: "/home/ubuntu/.local/bin/kimi",
} as const;

export function cliBin(
  id: keyof typeof VPS_BIN,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string {
  return env[`BOBY_${id.toUpperCase()}_BIN`] || (exists(VPS_BIN[id]) ? VPS_BIN[id] : id);
}

/**
 * Vrai si la commande est installée : chemin absolu existant, ou nom trouvé dans le PATH.
 * `existsSync("claude")` est toujours faux : hors VPS, aucune IA relectrice n'était jugée
 * installée et la revue croisée sortait en ERROR sans vote.
 */
export function cliInstalled(
  bin: string,
  exists: (path: string) => boolean = existsSync,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (bin.includes("/")) return exists(bin);
  return (env.PATH ?? "").split(":").filter(Boolean).some((dir) => exists(`${dir}/${bin}`));
}
