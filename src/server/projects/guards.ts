// PR3 — Garde-fous write workspace.
//
// `assertWriteAllowed` est le verrou unique pour TOUTE opération qui
// touche au repo géré par boby. Aucun endpoint write (apply patch, run
// command, commit, etc.) ne doit faire d'I/O avant d'avoir appelé cette
// fonction. Si une condition manque → throw WriteRefusedError, l'appelant
// répond 403 avec la raison.
//
// CRITIQUE (audit Bibi post-PR3) :
//   En PR3, l'executor réel workspace-write N'EST PAS câblé dans Docker
//   rootless / bwrap. L'exécution est sur le host avec cwd forcé. Pour
//   éviter de présenter du write host comme sandboxé dès que Docker
//   sera installé + opt-in fait, on impose un troisième gate explicite :
//   REAL_WORKSPACE_SANDBOX_WIRED. Tant que cette constante est false,
//   AUCUN write ne peut transiter, même si BOBY_SANDBOX_ACTIVE=true et
//   Docker est dispo. PR4+ flippera cette constante à true UNIQUEMENT
//   quand git apply / npm test tourneront réellement dans Docker
//   rootless avec mount du repo.
//
// Conditions cumulatives pour write :
//   - auth active (middleware Fastify, hors de ce module)
//   - audit log actif (triggers SQL append-only, hors de ce module)
//   - budget guard actif (assertWithinBudget côté runner, hors de ce module)
//   - projet sélectionné + existe en DB
//   - repo_path realpath sous PROJECTS_ROOT
//   - writeEnabled = optIn (env) && dockerAvailable && realWorkspaceSandboxWired
//   - si commande : présence dans l'allowlist
//   - approval humaine (gérée côté endpoint, contexte-spécifique)

import { realpathSync } from "node:fs";
import { isDockerAvailable } from "../jobs/docker-sandbox.ts";
import {
  assertUnderProjectsRoot,
  PathTraversalError,
  PROJECTS_ROOT,
} from "./workspace.ts";

/**
 * Verrou hardcodé : tant que le workspace executor (git apply, npm test,
 * etc.) n'exécute pas réellement dans Docker rootless avec mount du repo,
 * cette constante reste false. PR4+ la passera à true APRÈS audit du
 * câblage Docker. Ne pas modifier sans validation explicite.
 *
 * NB : intentionnellement NON contrôlable par env — un flip env ne doit
 * pas suffire à autoriser le write.
 */
export const REAL_WORKSPACE_SANDBOX_WIRED = false;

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
   * TESTS UNIQUEMENT : simule writeEnabled=true (= futur câblage Docker
   * complet). NE PERMET PAS de bypasser un check isolé : cet override
   * remplace LE résultat agrégé de getSandboxStatus().writeEnabled, et
   * doit donc être utilisé UNIQUEMENT par les tests qui veulent vérifier
   * le happy path post-câblage (PR4+).
   *
   * Aucun appel de prod ne doit jamais passer cette option.
   */
  writeEnabledOverride?: boolean;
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

  // 3. writeEnabled = (opt-in env) ET (docker dispo) ET (wired).
  // L'override TESTS bypasse les 3 d'un coup pour simuler le futur état.
  const writeEnabled = input.writeEnabledOverride ?? isWriteEnabled();
  if (!writeEnabled) {
    const s = getSandboxStatus();
    // Priorité du message : wired d'abord, car c'est le check NOUVEAU
    // (audit Bibi). Même si optIn et docker sont OK, tant que wired=false,
    // on doit dire la vérité : l'executor n'est pas câblé.
    if (!s.realWorkspaceSandboxWired) {
      throw new WriteRefusedError("workspace write executor not wired yet", {
        realWorkspaceSandboxWired: false,
        sandboxOptIn: s.optIn,
        dockerAvailable: s.dockerAvailable,
        note: "PR3 ne câble PAS l'executor Docker — flip REAL_WORKSPACE_SANDBOX_WIRED en PR4+ uniquement après audit du mount Docker rootless.",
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
    // Cas pathologique : writeEnabled false alors que les 3 sont true.
    // Ne devrait jamais arriver (writeEnabled = AND des 3). On refuse
    // par défaut pour fail-closed.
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
  /** `docker version` répond. */
  dockerAvailable: boolean;
  /** Détail si Docker indispo. */
  dockerReason?: string;
  /** Constante hardcodée — false tant que PR4+ n'a pas câblé l'executor. */
  realWorkspaceSandboxWired: boolean;
  /**
   * TRUE uniquement si les 3 conditions sont réunies. Seul indicateur
   * fiable pour la prod. Tout endpoint write doit gater là-dessus.
   */
  writeEnabled: boolean;
}

export function getSandboxStatus(): SandboxStatus {
  const optIn = (process.env.BOBY_SANDBOX_ACTIVE ?? "").toLowerCase() === "true";
  const docker = isDockerAvailable();
  const wired = REAL_WORKSPACE_SANDBOX_WIRED;
  return {
    optIn,
    dockerAvailable: docker.available,
    dockerReason: docker.reason,
    realWorkspaceSandboxWired: wired,
    writeEnabled: optIn && docker.available && wired,
  };
}

/** Shortcut. Équivalent à `getSandboxStatus().writeEnabled`. */
export function isWriteEnabled(): boolean {
  return getSandboxStatus().writeEnabled;
}
