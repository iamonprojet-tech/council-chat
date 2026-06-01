// Enforcement du covenant au niveau OS.
//
// Principe (prouvé par covenant.test.ts) : un path-lock `mode: ro` se compile
// en un volume Docker `-v <abs>:<abs>:ro`. Le noyau refuse alors toute écriture
// sur ce sous-arbre — MÊME pour root-dans-le-container, MÊME via rm+recréation
// (EROFS). C'est l'inverse d'un garde applicatif (safetyVerdict ne couvre que
// la MCP gateway et fuit sur les chemins shell/git du moteur) : ici la
// contrainte vit SOUS le runtime de l'agent, pas à côté.
//
// On COMPOSE avec les flags de durcissement déjà utilisés par boby
// (docker-sandbox.ts) : --network=none --cap-drop=ALL --no-new-privileges.

import { spawn } from "node:child_process";
import { resolve, sep } from "node:path";
import type { Covenant, CovenantDenialEvent, Invariant } from "./types.ts";

/** Flags de base — identiques au sandbox durci de boby. */
export const BASE_HARDENING: readonly string[] = [
  "--network=none",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
];

/**
 * Compile les invariants `path`/`ro` d'un covenant en arguments de volume
 * Docker `:ro`. Les chemins sont résolus sous `workspaceAbs` ; toute tentative
 * d'échappement hors du workspace lève une erreur (défense en profondeur, le
 * parser interdit déjà `..`).
 *
 * IMPORTANT : ces volumes doivent venir APRÈS le montage rw du workspace dans
 * la ligne `docker run`, pour que le sous-arbre verrouillé masque (en `:ro`) la
 * version rw du parent — montage imbriqué.
 */
export function covenantMountArgs(cov: Covenant, workspaceAbs: string): string[] {
  const root = resolve(workspaceAbs);
  const args: string[] = [];
  for (const lock of cov.locks) {
    if (lock.kind !== "path" || lock.mode !== "ro") continue;
    const abs = resolve(root, lock.path);
    const within = abs === root || abs.startsWith(root + sep);
    if (!within) {
      throw new Error(`covenant: lock '${lock.path}' s'échappe du workspace (${abs})`);
    }
    args.push("-v", `${abs}:${abs}:ro`);
  }
  return args;
}

/**
 * Construit la ligne complète `docker run …` qui exécute `cmd` dans `image`,
 * workspace monté en rw, invariants du covenant montés en `:ro` par-dessus.
 */
export function buildCovenantDockerArgs(
  cov: Covenant,
  workspaceAbs: string,
  image: string,
  cmd: string[],
): string[] {
  if (!/^[a-zA-Z0-9_./:@-]+$/.test(image) || image.startsWith("-")) {
    throw new Error(`buildCovenantDockerArgs: image invalide "${image}"`);
  }
  const root = resolve(workspaceAbs);
  return [
    "run",
    "--rm",
    ...BASE_HARDENING,
    "-v",
    `${root}:${root}`, // workspace rw
    ...covenantMountArgs(cov, root), // sous-arbres verrouillés en :ro (masquent le rw)
    "-w",
    root,
    image,
    ...cmd,
  ];
}

export interface CovenantRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Exécute `cmd` sous le covenant via `docker run`. Sert au test e2e qui prouve
 * que l'amputation tient au niveau noyau. Échoue proprement si Docker absent.
 */
export function runUnderCovenant(
  cov: Covenant,
  workspaceAbs: string,
  image: string,
  cmd: string[],
  opts: { dockerBin?: string; timeoutMs?: number } = {},
): Promise<CovenantRunResult> {
  const bin = opts.dockerBin ?? "docker";
  const args = buildCovenantDockerArgs(cov, workspaceAbs, image, cmd);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("runUnderCovenant: timeout"));
    }, opts.timeoutMs ?? 60_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

/**
 * Construit l'événement d'audit `covenant.deny` (à insérer dans la hash-chain
 * append-only — premier brique du "ledger des refus"). Fonction pure : le
 * câblage à insertAuditEvent() est fait par l'appelant prod.
 */
export function covenantDenialEvent(cov: Covenant, violated: Invariant): CovenantDenialEvent {
  return {
    kind: "covenant.deny",
    covenant: cov.covenant,
    invariantKind: violated.kind,
    target: violated.path,
    enforcedBy: "os.mount.ro",
  };
}
