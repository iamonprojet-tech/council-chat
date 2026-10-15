// Adapté de Hermes Desktop (Nous Research), apps/desktop/electron/shell-path.ts, log-rotation.ts et backend-child.ts @ d923a5eb, licence MIT — voir THIRD_PARTY_NOTICES.md.
//
// « boby sur ce Mac » : l'app démarre elle-même le serveur boby quand rien ne
// répond sur 127.0.0.1:8787. Ici la partie testable sans Electron :
// environnement du serveur, PATH du shell de connexion, délais de redémarrage,
// rotation du journal.

export const LOCAL_PORT = 8787;
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_BACKUPS = 3;
/** Au-delà de ce nombre d'arrêts inattendus rapprochés, on cesse de relancer et on le dit. */
export const MAX_RESTARTS = 5;

// Une app lancée depuis le Finder hérite d'un PATH minimal (/usr/bin:/bin…) : sans le
// PATH du shell de l'utilisateur, le serveur ne trouverait ni claude, ni codex, ni docker.
export const PATH_START = "__BOBY_PATH_START__";
export const PATH_END = "__BOBY_PATH_END__";
export const PATH_PROBE = `printf '%s' "${PATH_START}\${PATH}${PATH_END}"`;

/** PATH lu entre les marqueurs (le dernier, au cas où le profil afficherait des choses). */
export function extractLoginPath(stdout: string): string | null {
  const start = stdout.lastIndexOf(PATH_START);
  if (start === -1) return null;
  const from = start + PATH_START.length;
  const end = stdout.indexOf(PATH_END, from);
  return end === -1 ? null : stdout.slice(from, end).trim() || null;
}

/** Entrées du shell de connexion d'abord, puis celles qui manquaient ; sans doublon ni vide. */
export function mergePath(...paths: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  for (const p of paths) for (const e of (p ?? "").split(":")) if (e) seen.add(e);
  return [...seen].join(":");
}

/**
 * Environnement du serveur : celui de l'utilisateur, sans les variables propres à
 * Electron (ELECTRON_RUN_AS_NODE ferait d'un sous-processus Electron un Node), ni
 * NODE_OPTIONS, ni NODE_ENV de développement ou de test, avec ses données dans le dossier de l'app (jamais `<cwd>/data`).
 */
export function serverEnv(base: Record<string, string | undefined>, opts: { dataRoot: string; path: string }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    // NODE_ENV=development|test autoriserait l'exécution directe sur le Mac (executor hôte) ;
    // production, elle, garde ses protections.
    if (v === undefined || k.startsWith("ELECTRON_") || k === "NODE_OPTIONS" || (k === "NODE_ENV" && v !== "production")) continue;
    env[k] = v;
  }
  env.PATH = opts.path;
  env.BOBY_DATA_ROOT = opts.dataRoot;
  // Défaut serveur Linux (/var/lib/boby/projects) inaccessible sur un Mac : les projets vont avec les données.
  env.BOBY_PROJECTS_ROOT ??= `${opts.dataRoot}/projects`;
  // Sans elle, le connecteur fichiers écrit dans `./data/workspaces` du bundle : perdu à chaque mise à jour.
  env.BOBY_WORKSPACES_ROOT ??= `${opts.dataRoot}/workspaces`;
  env.COUNCIL_PORT = String(LOCAL_PORT);
  return env;
}

/** Premier exécutable `name` du PATH, ou `null`. */
export function findOnPath(name: string, path: string, exists: (p: string) => boolean): string | null {
  for (const dir of path.split(":")) if (dir && exists(`${dir}/${name}`)) return `${dir}/${name}`;
  return null;
}

/** Délai avant la relance n° `failures` (1, 2, 4, 8… s, plafonné à 30 s) ; `null` = on abandonne. */
export function restartDelay(failures: number): number | null {
  if (failures > MAX_RESTARTS) return null;
  return Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1));
}

export type LogOp = ["rm", string] | ["mv", string, string];

/** Opérations pour borner le journal : live → .1 → .2 → .3, le plus vieux supprimé. */
export function planLogRotation(size: number, base: string): LogOp[] {
  if (size < LOG_MAX_BYTES) return [];
  const ops: LogOp[] = [["rm", `${base}.${LOG_BACKUPS}`]];
  for (let i = LOG_BACKUPS - 1; i >= 1; i--) ops.push(["mv", `${base}.${i}`, `${base}.${i + 1}`]);
  ops.push(["mv", base, `${base}.1`]);
  return ops;
}
