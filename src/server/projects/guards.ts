// PR3 + PR5 — Garde-fous write workspace.
//
// `assertWriteAllowed` est le verrou unique pour TOUTE opération qui
// touche au repo géré par boby. Aucun endpoint write (apply patch, run
// command, commit, etc.) ne doit faire d'I/O avant d'avoir appelé cette
// fonction. Si une condition manque → throw WriteRefusedError, l'appelant
// répond 403 avec la raison.
//
// PR3 — verrou hardcodé `REAL_WORKSPACE_SANDBOX_WIRED = false` empêchait
// tout write tant que l'executor n'était pas câblé.
//
// L'executor workspace-sandbox.ts exige un bail et une disparition prouvée.
// Le runtime doit aussi être initialisé, prêt et lié au même epoch dédié.
// L'admission exige les 6 sous-checks
// cumulatifs :
//   1. optIn = BOBY_SANDBOX_ACTIVE === "true" (admin a explicitement opt-in)
//   2. dockerAvailable = `docker version` répond (sans sudo)
//   3. dockerRootless = le socket utilisé vit sous /run/user/<uid> ou ~/.docker/run/
//   4. workspaceImageAvailable = l'image `boby-workspace-executor:v1` est présente
//   5. realWorkspaceSandboxWired = true (raccordement code)
//   6. lifecycleReady = runtime initialisé, verrou détenu et epoch inchangé
//
// writeEnabled = optIn && dockerAvailable && dockerRootless && workspaceImageAvailable && wired && lifecycleReady.
//
// Tout faux → 403 avec message diagnostique.

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isDockerAvailable } from "../jobs/docker-sandbox.ts";
import { isSandboxLifecycleAbsent, isSandboxLifecycleReady, SANDBOX_ABSENT_MESSAGE } from "../jobs/sandbox_lifecycle.ts";
import {
  assertUnderProjectsRoot,
  PathTraversalError,
  PROJECTS_ROOT,
} from "./workspace.ts";

/**
 * Verrou code (TS hardcodé) : passe à true UNIQUEMENT quand l'executor
 * RÉEL workspace-sandbox.ts est câblé et que les sous-checks runtime
 * (rootless + image) sont en place. PR5 flip à true — toute désactivation
 * future doit redescendre à false.
 *
 * NB : ce verrou seul ne suffit pas. Le `writeEnabled` exige aussi
 * dockerRootless=true et workspaceImageAvailable=true à runtime.
 */
export const REAL_WORKSPACE_SANDBOX_WIRED = true;

/** Nom de l'image Docker du workspace executor. */
export const WORKSPACE_IMAGE_NAME = "boby-workspace-executor:v1";

export class WriteRefusedError extends Error {
  readonly reason: string;
  readonly detail: Record<string, unknown>;
  constructor(reason: string, detail: Record<string, unknown> = {}) {
    super(`write refusé: ${reason}`);
    this.name = "WriteRefusedError";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface WriteGuardInput {
  /** Projet ciblé (id DB). Requis. */
  project: { id: string; repo_path: string | null; slug: string | null };
  /** Commande envisagée — si fournie, vérifie qu'elle est allowlistée. */
  commandKey?: string;
  /** Allowlist des command keys autorisées. */
  allowlist?: ReadonlySet<string>;
  /**
   * TESTS UNIQUEMENT : simule writeEnabled=true (= sandbox real ready).
   * NE PERMET PAS de bypasser un check isolé : cet override remplace
   * LE résultat agrégé de getSandboxStatus().writeEnabled.
   *
   * Aucun appel de prod ne doit jamais passer cette option.
   */
  writeEnabledOverride?: boolean;
}

/**
 * Valide l'identité et le confinement d'un dépôt Projet sans décider quel
 * lifecycle d'écriture l'utilisera ensuite.
 */
export function assertProjectRepoAllowed(
  project: WriteGuardInput["project"],
): { repoPathCanonical: string } {
  if (!project) {
    throw new WriteRefusedError("aucun projet sélectionné");
  }
  if (!project.repo_path) {
    throw new WriteRefusedError("projet sans repo_path (créé avant PR2 ?)", {
      projectId: project.id,
    });
  }

  // 2. realpath + sous PROJECTS_ROOT (anti symlink + traversal)
  let canonical: string;
  try {
    canonical = realpathSync.native(project.repo_path);
  } catch (err) {
    throw new WriteRefusedError("repo_path inaccessible (realpath échoué)", {
      repoPath: project.repo_path,
      err: String(err),
    });
  }
  try {
    assertUnderProjectsRoot(canonical);
  } catch (err) {
    if (err instanceof PathTraversalError) {
      throw new WriteRefusedError("repo_path hors PROJECTS_ROOT (traversal)", {
        canonical,
        projectsRoot: PROJECTS_ROOT,
      });
    }
    throw err;
  }

  return { repoPathCanonical: canonical };
}

/**
 * Throw WriteRefusedError si une condition n'est pas remplie. Sinon
 * renvoie le `repoPathCanonical` (post-realpath) prêt à être utilisé.
 */
export function assertWriteAllowed(input: WriteGuardInput): { repoPathCanonical: string } {
  const { repoPathCanonical: canonical } = assertProjectRepoAllowed(input.project);

  if (input.writeEnabledOverride !== undefined && process.env.NODE_ENV !== "test") {
    throw new WriteRefusedError("override write réservé aux tests");
  }

  // 3. writeEnabled — l'override TESTS bypasse l'agrégation d'un coup.
  const writeEnabled = input.writeEnabledOverride ?? isWriteEnabled();
  if (!writeEnabled) {
    if (isSandboxLifecycleAbsent()) throw new WriteRefusedError(SANDBOX_ABSENT_MESSAGE);
    const s = getSandboxStatus();
    // Ordonnance les messages du check le plus structurel au plus runtime.
    if (!s.realWorkspaceSandboxWired) {
      throw new WriteRefusedError("workspace write executor not wired yet", {
        realWorkspaceSandboxWired: false,
      });
    }
    if (!s.optIn) {
      throw new WriteRefusedError("sandbox non active (BOBY_SANDBOX_ACTIVE != true)", {
        sandboxActiveEnv: process.env.BOBY_SANDBOX_ACTIVE ?? null,
      });
    }
    if (!s.dockerAvailable) {
      throw new WriteRefusedError("Docker injoignable", {
        dockerReason: s.dockerReason ?? null,
      });
    }
    if (!s.dockerRootless) {
      throw new WriteRefusedError("Docker en mode rootful ou via sudo refusé (rootless requis)", {
        dockerEndpoint: s.dockerEndpoint ?? null,
      });
    }
    if (!s.workspaceImageAvailable) {
      throw new WriteRefusedError(`image workspace ${WORKSPACE_IMAGE_NAME} introuvable (build via deploy/sandbox/build-workspace-executor.sh)`, {
        imageName: WORKSPACE_IMAGE_NAME,
      });
    }
    if (!s.lifecycleReady) {
      throw new WriteRefusedError("runtime lifecycle non prêt ou identité daemon modifiée");
    }
    // Cas pathologique : writeEnabled false alors que tous les sous-checks sont true.
    throw new WriteRefusedError("write disabled (état incohérent — fail-closed)");
  }

  // 4. Allowlist si commande
  if (input.commandKey !== undefined) {
    if (!input.allowlist || input.allowlist.size === 0) {
      throw new WriteRefusedError("allowlist commandes vide");
    }
    if (!input.allowlist.has(input.commandKey)) {
      throw new WriteRefusedError("commande hors allowlist", {
        commandKey: input.commandKey,
        allowed: Array.from(input.allowlist),
      });
    }
  }

  return { repoPathCanonical: canonical };
}

/**
 * Status détaillé du gating write. Toujours exposé via
 * GET /api/sandbox/status pour que Bibi voit en clair pourquoi le write
 * est OFF.
 */
export interface SandboxStatus {
  /** BOBY_SANDBOX_ACTIVE === "true". */
  optIn: boolean;
  /** `docker version` répond sans sudo. */
  dockerAvailable: boolean;
  /** Détail si Docker indispo. */
  dockerReason?: string;
  /** Daemon en mode rootless (socket sous /run/user/<uid> ou ~/.docker/run/). */
  dockerRootless: boolean;
  /** Endpoint Docker (utile pour diagnostic). */
  dockerEndpoint?: string;
  /** Image workspace boby-workspace-executor:v1 présente. */
  workspaceImageAvailable: boolean;
  /** Constante hardcodée TS. */
  realWorkspaceSandboxWired: boolean;
  /** Runtime initialisé, verrou détenu, prêt et lié au même epoch. */
  lifecycleReady: boolean;
  /**
   * TRUE uniquement si TOUS les 6 sous-checks sont vrais. Seul indicateur
   * fiable pour la prod. Tout endpoint write doit gater là-dessus.
   */
  writeEnabled: boolean;
}

export function getSandboxStatus(): SandboxStatus {
  const optIn = (process.env.BOBY_SANDBOX_ACTIVE ?? "").toLowerCase() === "true";
  const docker = isDockerAvailable({ noSudo: true });
  const rootlessProbe = docker.available ? detectRootless() : { rootless: false, endpoint: undefined };
  const imageOk = docker.available && rootlessProbe.rootless ? isWorkspaceImageAvailable() : false;
  const wired = REAL_WORKSPACE_SANDBOX_WIRED;
  const lifecycleReady = isSandboxLifecycleReady();
  return {
    optIn,
    dockerAvailable: docker.available,
    dockerReason: docker.reason,
    dockerRootless: rootlessProbe.rootless,
    dockerEndpoint: rootlessProbe.endpoint,
    workspaceImageAvailable: imageOk,
    realWorkspaceSandboxWired: wired,
    lifecycleReady,
    writeEnabled:
      optIn &&
      docker.available &&
      rootlessProbe.rootless &&
      imageOk &&
      wired &&
      lifecycleReady,
  };
}

export function isWriteEnabled(): boolean {
  return getSandboxStatus().writeEnabled;
}

/**
 * Sniff rootless : on inspecte le context default. Rootless = socket
 * sous `/run/user/<uid>/...` ou `~/.docker/run/docker.sock`. Tout autre
 * endpoint (notamment `/var/run/docker.sock`) est considéré rootful et
 * refusé par PR5 (audit Bibi : pas de sudo, pas de rootful pour le write).
 */
function detectRootless(): { rootless: boolean; endpoint?: string } {
  // Si DOCKER_HOST est défini, on regarde sa valeur directement.
  const envHost = process.env.DOCKER_HOST;
  if (envHost && envHost.length > 0) {
    return { rootless: isRootlessEndpoint(envHost), endpoint: envHost };
  }
  // Sinon : inspect default context. `docker context inspect default` → JSON.
  const r = spawnSync(
    "docker",
    ["context", "inspect", "default", "--format", "{{.Endpoints.docker.Host}}"],
    { encoding: "utf8", timeout: 3000 },
  );
  if (r.status !== 0) {
    return { rootless: false, endpoint: undefined };
  }
  const endpoint = (r.stdout ?? "").trim();
  return { rootless: isRootlessEndpoint(endpoint), endpoint };
}

function isRootlessEndpoint(endpoint: string): boolean {
  if (!endpoint) return false;
  // unix:///run/user/<uid>/docker.sock (XDG_RUNTIME_DIR par défaut)
  if (/^unix:\/\/\/run\/user\/\d+\//.test(endpoint)) return true;
  // unix:///home/<user>/.docker/run/docker.sock (override courant)
  if (/^unix:\/\/.*\/\.docker\/run\/docker\.sock$/.test(endpoint)) return true;
  // tcp://localhost:... avec preuve rootless serait nécessaire (rare) →
  // on refuse pour fail-closed.
  return false;
}

/**
 * `docker image inspect <name>` → exit 0 si l'image est présente
 * localement. Pas de pull automatique (le pull est une opération réseau
 * dépendante du registry).
 */
function isWorkspaceImageAvailable(): boolean {
  const r = spawnSync(
    "docker",
    ["image", "inspect", WORKSPACE_IMAGE_NAME, "--format", "{{.Id}}"],
    { encoding: "utf8", timeout: 5000 },
  );
  return r.status === 0;
}
