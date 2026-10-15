// « boby sur ce Mac » : démarre, surveille et arrête le serveur boby local.
// Le serveur tourne dans un vrai Node (embarqué dans l'app, celui du PATH en
// développement), pas dans un utilityProcess d'Electron : il se relance
// lui-même par `process.execPath` (serveur MCP fichiers, hooks Claude), ce
// qu'un exécutable Electron ne sait pas faire sans RunAsNode, fusible coupé
// (voir desktop/README.md). S'il répond déjà sur le port (lancé à la main ou
// par launchd), l'app s'y connecte sans rien démarrer.

import { app } from "electron";
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, type WriteStream } from "node:fs";
import { join } from "node:path";
import { cageEnv } from "./cage.ts";
import { cageState, ensureCage, installCageTool, prepareCage, type CagePaths, type CageState } from "./cage-host.ts";
import { extractLoginPath, findOnPath, LOCAL_PORT, LOG_MAX_BYTES, mergePath, PATH_PROBE, planLogRotation, serverEnv } from "./local-server.ts";
import { createSupervisor, type ChildLike } from "./supervisor.ts";

const HEALTH = `http://127.0.0.1:${LOCAL_PORT}/api/health`;
const BOOT_TIMEOUT_MS = 90_000;
// Le serveur s'accorde 30 s pour vider ses travaux (gracefulShutdown) : marge pour son contrôle final.
const STOP_TIMEOUT_MS = 40_000;
/** Un serveur resté debout plus longtemps que ça repart avec un compteur d'échecs remis à zéro. */
const STABLE_MS = 120_000;

let log: WriteStream | null = null;
let logBytes = 0;
let loginPath: Promise<string> | null = null;
let cancelStartup: () => void = () => {};

/** Dossier du serveur : la copie embarquée dans l'app, ou le dépôt en développement. */
export function serverRoot(): string {
  return app.isPackaged ? join(process.resourcesPath, "server") : join(__dirname, "..", "..");
}

/** Node qui fait tourner le serveur : celui de l'app une fois empaquetée, sinon le premier du PATH. */
function nodeBinary(path: string): string | null {
  if (app.isPackaged) return join(process.resourcesPath, "node", "bin", "node");
  return findOnPath("node", path, existsSync);
}

export const logFile = (): string => join(app.getPath("userData"), "logs", "serveur.log");

export async function healthy(timeoutMs = 1500): Promise<boolean> {
  try {
    return (await fetch(HEALTH, { signal: AbortSignal.timeout(timeoutMs) })).status === 200;
  } catch {
    return false;
  }
}

function shellPath(): Promise<string> {
  loginPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    execFile(shell, ["-ilc", PATH_PROBE], { timeout: 5000, encoding: "utf8" }, (_err, stdout) => {
      // Un profil cassé ou lent ne doit pas empêcher boby de démarrer : on garde le PATH connu.
      resolve(mergePath(extractLoginPath(stdout ?? ""), process.env.PATH, "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"));
    }).stdin?.end();
  });
  return loginPath;
}

/** Ouvre le journal après rotation ; `written` = octets déjà confiés au flux courant (pas encore tous sur disque). */
function openLog(written?: number): void {
  const file = logFile();
  log?.end();
  log = null;
  try {
    mkdirSync(join(app.getPath("userData"), "logs"), { recursive: true });
  } catch {
    return; // dossier inaccessible : on perd le journal, jamais le serveur
  }
  let size = written ?? 0;
  if (written === undefined) {
    try {
      size = statSync(file).size;
    } catch {
      /* pas encore de journal */
    }
  }
  for (const op of planLogRotation(size, file)) {
    try {
      if (op[0] === "rm") rmSync(op[1], { force: true });
      else if (existsSync(op[1])) renameSync(op[1], op[2]);
    } catch {
      /* un maillon manquant n'arrête pas la rotation */
    }
  }
  log = createWriteStream(file, { flags: "a", mode: 0o600 });
  // Disque plein ou fichier inaccessible : on perd le journal, jamais l'app.
  log.on("error", () => (log = null));
  logBytes = size < LOG_MAX_BYTES ? size : 0;
}

function write(chunk: Buffer | string): void {
  if (!log) return;
  logBytes += chunk.length;
  log.write(chunk);
  // Le flux fermé finit d'écrire dans le fichier renommé (.1) : rien n'est perdu ni compté de travers.
  if (logBytes >= LOG_MAX_BYTES) openLog(logBytes);
}

/** Prépare l'environnement puis lance `node src/server/index.ts` ; `null` (journalisé) si c'est impossible. */
async function spawnServer(): Promise<ChildLike | null> {
  // L'arrêt de l'app annule toute l'attente (PATH du shell, VM), et alors rien n'est lancé.
  const startup = new AbortController();
  cancelStartup = () => startup.abort();
  const root = serverRoot();
  const entry = join(root, "src", "server", "index.ts");
  openLog();
  if (!existsSync(entry)) {
    write(`[boby] serveur introuvable : ${entry}\n`);
    return null;
  }
  const path = await shellPath();
  const node = nodeBinary(path);
  if (!node || !existsSync(node)) {
    write("[boby] Node introuvable : il faut Node 22.18 ou plus récent pour le serveur boby\n");
    return null;
  }
  const env = serverEnv(process.env, { dataRoot: join(app.getPath("userData"), "data"), path });
  // Espace isolé prêt : la cage du VPS ; sinon poste sans cage (actions confinées refusées).
  if (startup.signal.aborted) return null;
  const cage = await ensureCage({ ...(await cagePaths()), signal: startup.signal }, (line) => write(`${line}\n`));
  if (startup.signal.aborted) return null;
  for (const [k, v] of Object.entries(cageEnv(cage))) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  write(`[boby] démarrage du serveur avec ${node} (${new Date().toISOString()})\n`);
  const c = spawn(node, [entry], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  c.stdout?.on("data", write);
  c.stderr?.on("data", write);
  // Lancement impossible (EACCES…) : « error » puis « close », sans « exit » ; le superviseur suit « close ».
  c.on("error", (err) => write(`[boby] lancement impossible : ${err.message}\n`));
  return c;
}

const supervisor = createSupervisor({
  spawn: spawnServer,
  healthy: () => healthy(),
  log: (line) => write(`${line}\n`),
  bootTimeoutMs: BOOT_TIMEOUT_MS,
  stopTimeoutMs: STOP_TIMEOUT_MS,
  pollMs: 500,
  stableMs: STABLE_MS,
});

async function cagePaths(): Promise<CagePaths> {
  const dataRoot = join(app.getPath("userData"), "data");
  return {
    path: await shellPath(),
    home: app.getPath("home"),
    dataRoot,
    projectsRoot: serverEnv(process.env, { dataRoot, path: "" }).BOBY_PROJECTS_ROOT,
    template: app.isPackaged ? join(process.resourcesPath, "cage", "boby-docker.yaml") : join(__dirname, "..", "cage", "boby-docker.yaml"),
    sandboxDir: join(serverRoot(), "deploy", "sandbox"),
  };
}

export const localCageState = async (): Promise<CageState> => cageState(await cagePaths());
/** Prépare l'espace isolé (plusieurs minutes, journalisé) ; le serveur l'utilise à son prochain démarrage. */
export const prepareLocalCage = async (signal: AbortSignal): Promise<boolean> => {
  if (!log) openLog();
  return prepareCage({ ...(await cagePaths()), signal }, (line) => write(`${line}\n`));
};

export const installLocalCageTool = async (signal: AbortSignal): Promise<boolean> => {
  if (!log) openLog();
  return installCageTool({ ...(await cagePaths()), signal }, (line) => write(`${line}\n`));
};

/** Vrai quand boby répond sur ce Mac (déjà lancé, ou démarré par l'app). */
export const ensureLocalServer = (onGiveUp: () => void): Promise<boolean> => supervisor.ensure(onGiveUp);
export const ownsServer = (): boolean => supervisor.owns();
export const stopLocalServer = (): Promise<void> => {
  cancelStartup();
  return supervisor.stop();
};
