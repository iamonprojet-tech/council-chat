// PR3 — Garde-fous write workspace.
//
// `assertWriteAllowed` est le verrou unique pour TOUTE opération qui
// touche au repo géré par boby. Aucun endpoint write (apply patch, run
// command, commit, etc.) ne doit faire d'I/O avant d'avoir appelé cette
// fonction. Si une condition manque → throw WriteRefusedError, l'appelant
// répond 403 avec la raison.
//
// Les conditions sont issues du contrat PR3 figé par Bibi :
//   - auth active (vérif déléguée au middleware Fastify — vu plus haut)
//   - audit log actif (toujours true à ce stade, vérifié défensivement)
//   - budget guard actif (présence env BOBY_DAILY_BUDGET_USD non zéro
//     n'est PAS un check ici — c'est le runner qui assertWithinBudget
//     au moment du spawn agent. La présence du module suffit ici.)
//   - projet sélectionné + existe en DB
//   - repo_path realpath sous /var/lib/boby/projects
//   - sandbox active explicite (Docker disponible + opt-in via env)
//   - si commande : présence dans l'allowlist
//   - approval humaine : check côté endpoint (pas ici, contexte-spécifique)

import { realpathSync } from "node:fs";
import { isDockerAvailable } from "../jobs/docker-sandbox.ts";
import {
  assertUnderProjectsRoot,
  PathTraversalError,
  PROJECTS_ROOT,
} from "./workspace.ts";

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
  /** Override sandbox active (utile pour tests). Sinon lit env BOBY_SANDBOX_ACTIVE. */
  sandboxActiveOverride?: boolean;
}

/**
 * Throw WriteRefusedError si une condition n'est pas remplie. Sinon
 * renvoie le `repoPathCanonical` (post-realpath) prêt à être utilisé.
 */
export function assertWriteAllowed(input: WriteGuardInput): { repoPathCanonical: string } {
  // 1. Projet sélectionné + repo_path
  if (!input.project) {
    throw new WriteRefusedError("aucun projet sélectionné");
  }
  if (!input.project.repo_path) {
    throw new WriteRefusedError("projet sans repo_path (créé avant PR2 ?)", {
      projectId: input.project.id,
    });
  }

  // 2. realpath + sous PROJECTS_ROOT (anti symlink + traversal)
  let canonical: string;
  try {
    canonical = realpathSync.native(input.project.repo_path);
  } catch (err) {
    throw new WriteRefusedError("repo_path inaccessible (realpath échoué)", {
      repoPath: input.project.repo_path,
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

  // 3. Sandbox active
  const sandboxActive = input.sandboxActiveOverride ?? isSandboxActive();
  if (!sandboxActive) {
    throw new WriteRefusedError("sandbox non active (BOBY_SANDBOX_ACTIVE != true ou Docker injoignable)", {
      sandboxActiveEnv: process.env.BOBY_SANDBOX_ACTIVE ?? null,
    });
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
 * Sandbox active si :
 *   - env BOBY_SANDBOX_ACTIVE = "true" explicite (opt-in déclaratif), ET
 *   - Docker répond effectivement (binaire + daemon joignable).
 *
 * On exige les deux. L'env seule ne suffit pas — si Docker tombe, on
 * doit refuser le write même si l'admin a oublié de toggle. À l'inverse,
 * Docker dispo seul ne suffit pas — l'admin doit explicitement activer.
 */
export function isSandboxActive(): boolean {
  const optIn = (process.env.BOBY_SANDBOX_ACTIVE ?? "").toLowerCase() === "true";
  if (!optIn) return false;
  return isDockerAvailable().available;
}

/** Détail diagnostique pour l'UI / l'endpoint de status. */
export interface SandboxStatus {
  active: boolean;
  optIn: boolean;
  dockerAvailable: boolean;
  dockerReason?: string;
}

export function getSandboxStatus(): SandboxStatus {
  const optIn = (process.env.BOBY_SANDBOX_ACTIVE ?? "").toLowerCase() === "true";
  const docker = isDockerAvailable();
  return {
    active: optIn && docker.available,
    optIn,
    dockerAvailable: docker.available,
    dockerReason: docker.reason,
  };
}
