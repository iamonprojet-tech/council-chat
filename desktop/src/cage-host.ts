// Espace isolé : état, démarrage et préparation de la VM « boby-docker » (Lima) depuis l'app.
// La sécurité ne dépend pas de ce fichier : le serveur revérifie tout (daemon dédié, époque,
// rootless) avant chaque exécution confinée et refuse au moindre écart.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { CAGE_NAME, cageCreateSet, cageDirs, cageEpochFile, cageSocket, mountsMatch, parseCageVm, parseDockerRootDir, WORKSPACE_IMAGE, type CageReady } from "./cage.ts";
import { findOnPath } from "./local-server.ts";

export type CageState =
  | "sans-lima" // limactl introuvable
  | "sans-docker" // client docker introuvable
  | "a-preparer" // VM absente
  | "autre-dossier" // VM préparée pour d'autres dossiers
  | "arretee"
  | "a-terminer" // VM démarrée sans l'image de travail (préparation interrompue)
  | "demarree";

export interface CagePaths {
  path: string;
  home: string;
  dataRoot: string;
  projectsRoot: string;
  /** cage/boby-docker.yaml */
  template: string;
  /** deploy/sandbox du serveur (Dockerfile de l'image de travail). */
  sandboxDir: string;
  /** Arrêt de l'app : sous-processus tués, attente abandonnée. */
  signal?: AbortSignal;
}

function run(file: string, args: string[], p: CagePaths, timeoutMs: number, extraEnv: Record<string, string> = {}): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, signal: p.signal, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, env: { PATH: p.path, HOME: p.home, ...extraEnv } }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: stdout ?? "", stderr: stderr ?? "" }));
  });
}

const tools = (p: CagePaths): { lima: string | null; docker: string | null } => ({
  lima: findOnPath("limactl", p.path, existsSync),
  docker: findOnPath("docker", p.path, existsSync),
});

export async function cageState(p: CagePaths): Promise<CageState> {
  const { lima, docker } = tools(p);
  if (!lima) return "sans-lima";
  if (!docker) return "sans-docker";
  const r = await run(lima, ["list", CAGE_NAME, "--json"], p, 15_000);
  const { vm, mounts } = parseCageVm(r.ok ? r.stdout.split("\n")[0] : "");
  if (vm === "absente") return "a-preparer";
  if (!mountsMatch(mounts, p.dataRoot, p.projectsRoot)) return "autre-dossier";
  if (vm !== "demarree") return "arretee";
  const image = await run(docker, ["image", "inspect", "--format", "{{.Id}}", WORKSPACE_IMAGE], p, 15_000, { DOCKER_HOST: `unix://${cageSocket(p.home)}` });
  return image.ok ? "demarree" : "a-terminer";
}

/** Démarre la VM si besoin et attend son daemon ; `ready: false` (motif journalisé) sinon. */
export async function ensureCage(p: CagePaths, log: (line: string) => void): Promise<CageReady> {
  const state = await cageState(p);
  if (state !== "arretee" && state !== "demarree" && state !== "a-terminer") {
    log(`[boby] espace isolé indisponible (${state}) : actions confinées refusées`);
    return { ready: false };
  }
  const { lima, docker } = tools(p);
  if (state === "arretee") {
    log("[boby] démarrage de l'espace isolé (VM boby-docker)");
    const r = await run(lima!, ["start", "--tty=false", CAGE_NAME], p, 180_000);
    if (!r.ok) {
      log(`[boby] l'espace isolé n'a pas démarré : ${r.stderr.trim().split("\n").pop() ?? ""}`);
      return { ready: false };
    }
  }
  const host = { DOCKER_HOST: `unix://${cageSocket(p.home)}` };
  for (let i = 0; i < 60 && !p.signal?.aborted; i++) {
    const info = await run(docker!, ["info", "--format", "{{json .DockerRootDir}}"], p, 10_000, host);
    const dockerRootDir = info.ok ? parseDockerRootDir(info.stdout) : null;
    if (dockerRootDir && existsSync(cageEpochFile(p.dataRoot))) return { ready: true, home: p.home, dataRoot: p.dataRoot, dockerRootDir };
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!p.signal?.aborted) log("[boby] l'espace isolé ne répond pas (daemon ou époque absents)");
  return { ready: false };
}

/** Installe par Homebrew l'outil qui manque (Lima ou le client docker) ; faux si Homebrew manque aussi. */
export async function installCageTool(p: CagePaths, log: (line: string) => void): Promise<boolean> {
  const brew = findOnPath("brew", p.path, existsSync);
  const state = await cageState(p);
  const tool = state === "sans-lima" ? "lima" : state === "sans-docker" ? "docker" : null;
  if (!tool) return true;
  if (!brew) {
    log(`[boby] ${tool} manque et Homebrew aussi : installation impossible depuis l'app`);
    return false;
  }
  log(`[boby] installation de ${tool} par Homebrew`);
  const r = await run(brew, ["install", tool], p, 900_000);
  if (!r.ok) log(`[boby] ${tool} non installé : ${r.stderr.trim().split("\n").pop() ?? ""}`);
  return r.ok;
}

/** Crée la VM pour les dossiers de cette app, la démarre et construit l'image de travail (plusieurs minutes). */
export async function prepareCage(p: CagePaths, log: (line: string) => void): Promise<boolean> {
  let state = await cageState(p);
  if (state === "sans-lima" || state === "sans-docker") {
    log(`[boby] préparation impossible (${state})`);
    return false;
  }
  for (const dir of cageDirs(p.dataRoot, p.projectsRoot)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { lima, docker } = tools(p);
  // Préparée pour d'autres dossiers (« Refaire », demandé dans Réglages) : la VM de boby est recréée.
  if (state === "autre-dossier") {
    log("[boby] espace isolé recréé pour les dossiers de cette app");
    if (!(await run(lima!, ["delete", "--force", CAGE_NAME], p, 120_000)).ok) return false;
    state = "a-preparer";
  }
  if (state === "a-preparer") {
    log("[boby] création de l'espace isolé (téléchargement d'Ubuntu et de Docker)");
    const r = await run(lima!, ["create", "--name", CAGE_NAME, "--tty=false", "--set", cageCreateSet(p.home, p.dataRoot, p.projectsRoot), p.template], p, 900_000);
    if (!r.ok) {
      log(`[boby] création refusée : ${r.stderr.trim().split("\n").pop() ?? ""}`);
      return false;
    }
  }
  const cage = await ensureCage(p, log);
  if (!cage.ready) return false;
  log(`[boby] construction de l'image ${WORKSPACE_IMAGE}`);
  const b = await run(docker!, ["build", "-q", "-f", `${p.sandboxDir}/workspace-executor.Dockerfile`, "-t", WORKSPACE_IMAGE, p.sandboxDir], p, 1_200_000,
    { DOCKER_HOST: `unix://${cageSocket(p.home)}` });
  if (!b.ok) log(`[boby] image non construite : ${b.stderr.trim().split("\n").pop() ?? ""}`);
  return b.ok;
}
