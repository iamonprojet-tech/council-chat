// Espace isolé de boby sur ce Mac : la même cage que sur le VPS (daemon Docker rootless dédié,
// époque publiée), dans une VM Linux Lima « boby-docker » (cage/boby-docker.yaml). Ici la
// partie testable sans Electron : chemins, montages, environnement du serveur.
// Sans espace isolé prêt, le serveur démarre en « poste sans cage » : tout ce qui l'exige
// est refusé (BOBY_SANDBOX_ABSENT=1), rien ne s'exécute hors cage.

import { createHash } from "node:crypto";

export const CAGE_NAME = "boby-docker";
export const WORKSPACE_IMAGE = "boby-workspace-executor:v1";

/** Socket du daemon de la VM sur le Mac : propre à boby, jamais celui de Docker Desktop. */
export const cageSocket = (home: string): string => `${home}/.lima/${CAGE_NAME}/sock/docker.sock`;

export const cageEpochFile = (dataRoot: string): string => `${dataRoot}/boby-docker/epoch.ready`;

export const endpointSha256 = (socket: string): string => createHash("sha256").update(`unix://${socket}`).digest("hex");

/**
 * Seuls dossiers du Mac visibles dans la VM : ceux que les cages montent (projets, dossiers de
 * travail du runtime) et celui de l'époque. Ni la base, ni les journaux, ni le reste du Mac.
 */
export function cageDirs(dataRoot: string, projectsRoot: string): string[] {
  const sub = ["sandbox-gw-tmp", "sandbox-results", "egress-tmp", "agentic-inputs", "sandboxes", "editor-workspace", "boby-docker"];
  return [projectsRoot, ...sub.map((d) => `${dataRoot}/${d}`)];
}

/** Valeur de `limactl create --set` : montages en écriture au même chemin, et paramètres de l'époque. */
export function cageCreateSet(home: string, dataRoot: string, projectsRoot: string): string {
  const mounts = cageDirs(dataRoot, projectsRoot).map((location) => ({ location, writable: true }));
  return `.mounts=${JSON.stringify(mounts)} | .param.epochFile=${JSON.stringify(cageEpochFile(dataRoot))}` +
    ` | .param.endpointSha256=${JSON.stringify(endpointSha256(cageSocket(home)))}`;
}

export type CageVm = "absente" | "arretee" | "demarree" | "autre";

/** Ligne JSON de `limactl list boby-docker --json` → état de la VM et dossiers montés. */
export function parseCageVm(line: string): { vm: CageVm; mounts: string[] } {
  try {
    const d = JSON.parse(line) as { name?: unknown; status?: unknown; config?: { mounts?: { location?: unknown }[] } };
    if (d.name !== CAGE_NAME) return { vm: "absente", mounts: [] };
    const mounts = (d.config?.mounts ?? []).map((m) => m.location).filter((l): l is string => typeof l === "string");
    const vm = d.status === "Running" ? "demarree" : d.status === "Stopped" ? "arretee" : "autre";
    return { vm, mounts };
  } catch {
    return { vm: "absente", mounts: [] };
  }
}

/** La VM a été préparée pour ces dossiers-ci, et seulement eux. */
export function mountsMatch(actual: string[], dataRoot: string, projectsRoot: string): boolean {
  const want = cageDirs(dataRoot, projectsRoot);
  return actual.length === want.length && want.every((d) => actual.includes(d));
}

/** `docker info --format '{{json .DockerRootDir}}'` → dossier de données du daemon rootless dédié, ou `null`. */
export function parseDockerRootDir(stdout: string): string | null {
  try {
    const v = JSON.parse(stdout.trim()) as unknown;
    return typeof v === "string" && v.startsWith("/") && v.endsWith("/.local/share/boby-docker") ? v : null;
  } catch {
    return null;
  }
}

export type CageReady = { ready: true; home: string; dataRoot: string; dockerRootDir: string } | { ready: false };

/**
 * Variables de cage du serveur. Prête : la frontière du daemon dédié, comme sur le VPS, et
 * l'exécution confinée autorisée. Sinon : poste sans cage, et aucune variable héritée ne peut
 * faire passer un autre daemon pour la cage.
 */
export function cageEnv(cage: CageReady): Record<string, string | undefined> {
  if (!cage.ready) {
    return {
      BOBY_SANDBOX_ABSENT: "1",
      BOBY_DOCKER_REQUIRE_DEDICATED: undefined,
      DOCKER_HOST: undefined,
      BOBY_SANDBOX_ACTIVE: undefined,
      BOBY_ENABLE_SANDBOX: undefined,
    };
  }
  const socket = cageSocket(cage.home);
  return {
    BOBY_SANDBOX_ABSENT: undefined,
    BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    DOCKER_HOST: `unix://${socket}`,
    BOBY_DOCKER_SOCKET_PATH: socket,
    BOBY_DOCKER_EPOCH_FILE: cageEpochFile(cage.dataRoot),
    BOBY_DOCKER_DATA_ROOT: cage.dockerRootDir,
    BOBY_SANDBOX_ACTIVE: "true",
  };
}
