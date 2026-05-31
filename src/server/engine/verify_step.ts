// Moteur boby — étape VERIFY : exécute les tests/build du workspace APRÈS que
// l'agent a écrit le code, AVANT de produire le patch. But : « voir si erreur ou
// pas avant le réel » (Bibi 31-mai). Le résultat est affiché dans la bulle (le
// patch reste gaté par l'approbation humaine) et tracé.
//
// Sécurité : spawn args-list (jamais de shell), cwd = repo, env scrubbé
// (scrubbedEnv → aucune cred), timeout dur + SIGKILL. NB : exécute du code du
// repo sur le VPS — même niveau de confiance que l'agent qui vient d'y écrire.
// L'isolation host (E2B) est le backend alternatif (WS2).
//
// Limite assumée : `npm test` exige les deps installées → pertinent surtout pour
// un PROJET CIBLÉ (node_modules présents). Un workspace jetable sans test détecté
// se skippe proprement (ran:false, ok:true).

import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { scrubbedEnv } from "../services/env_scrub.ts";
import { getSetting } from "../db.ts";
import {
  isWorkspaceSandboxReady,
  runWorkspaceCommandInSandbox,
  type SandboxRunResult,
} from "../projects/workspace-sandbox.ts";
import { PROJECTS_ROOT } from "../projects/workspace.ts";

export interface VerifyResult {
  /** false = aucune commande détectée (skip propre). */
  ran: boolean;
  /** Commande lancée (affichable), ou null si skip. */
  command: string | null;
  /** true si exit 0 (ou skip). */
  ok: boolean;
  /** Sortie tronquée (stdout+stderr) ou raison du skip. */
  summary: string;
  /** true = exécuté dans un conteneur jetable isolé ; false = sur l'HÔTE. */
  isolated: boolean;
}

/** Mode d'isolation de l'exécution verify (2.2). */
export type VerifyIsolation = "auto" | "sandbox" | "host";

const TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT = 6000;

// Mapping commande détectée (jointe) → clé allowlistée de la sandbox Docker
// rootless (WORKSPACE_COMMAND_ARGV). Seules les commandes npm sont isolables ;
// make/pytest ne sont pas dans l'allowlist → pas d'exécution sandbox pour elles.
const SANDBOX_COMMAND_KEY: Record<string, string> = {
  "npm test --silent": "npm.test",
  "npm run build --silent": "npm.build",
  "npm run lint --silent": "npm.lint",
};

/** L'étape verify tourne si ce flag est ON (défaut ON). */
export function isVerifyEnabled(): boolean {
  const v = getSetting("engine.verify.enabled");
  return v === null ? true : v === "true";
}

/**
 * Mode d'isolation (2.2) — réglage `engine.verify.isolation`, défaut "auto" :
 *   - "auto"    : conteneur si la sandbox est prête ET la commande isolable,
 *                 sinon repli HÔTE explicitement signalé (jamais silencieux).
 *   - "sandbox" : conteneur obligatoire ; si indisponible/non isolable →
 *                 exécution REFUSÉE (aucun exec hôte). Voie produit/régulé.
 *   - "host"    : exécution hôte assumée (perso ; opt-out explicite).
 */
export function getVerifyIsolation(): VerifyIsolation {
  const v = getSetting("engine.verify.isolation");
  if (v === "sandbox" || v === "host") return v;
  return "auto";
}

/**
 * Détecte une commande de vérification adaptée au repo. Ordre : test > build >
 * lint (npm), puis Makefile:test, puis pytest. Renvoie null si rien de pertinent.
 */
export function detectVerifyCommand(repoPath: string): string[] | null {
  const pkgPath = join(repoPath, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const test = scripts.test;
      if (test && !/no test specified/i.test(test)) return ["npm", "test", "--silent"];
      if (scripts.build) return ["npm", "run", "build", "--silent"];
      if (scripts.lint) return ["npm", "run", "lint", "--silent"];
    } catch {
      /* package.json illisible → autres détecteurs */
    }
  }
  const makefile = join(repoPath, "Makefile");
  if (existsSync(makefile)) {
    try {
      if (/^test:/m.test(readFileSync(makefile, "utf8"))) return ["make", "test"];
    } catch {
      /* ignore */
    }
  }
  if (
    existsSync(join(repoPath, "pyproject.toml")) ||
    existsSync(join(repoPath, "pytest.ini")) ||
    existsSync(join(repoPath, "tests"))
  ) {
    return ["python3", "-m", "pytest", "-q"];
  }
  return null;
}

/** Canonicalise le repo + vérifie qu'il est sous PROJECTS_ROOT (anti symlink/
 *  traversal avant de monter le dossier dans un conteneur). null si KO. */
function defaultCanonicalize(repoPath: string): string | null {
  try {
    const canonical = realpathSync.native(repoPath);
    const root = realpathSync.native(PROJECTS_ROOT);
    if (canonical === root || canonical.startsWith(root + sep)) return canonical;
    return null;
  } catch {
    return null;
  }
}

/** Surface d'injection pour tester le routage sans Docker. */
export interface VerifyDeps {
  isolation?: VerifyIsolation;
  sandboxReady?: () => boolean;
  sandboxRunner?: (input: {
    repoPathCanonical: string;
    commandKey: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }) => Promise<SandboxRunResult>;
  canonicalize?: (repoPath: string) => string | null;
}

function sandboxResultToVerify(cmd: string[], r: SandboxRunResult): VerifyResult {
  const out = ((r.stdout ?? "") + (r.stderr ?? "")).slice(-MAX_OUTPUT);
  const prefix = r.timedOut ? "[timeout — conteneur tué]\n" : "";
  return {
    ran: true,
    command: cmd.join(" "),
    ok: r.exitCode === 0 && !r.timedOut,
    summary: (prefix + out) || "(aucune sortie)",
    isolated: true,
  };
}

/**
 * Lance la vérification dans le repo. Ne throw jamais (best-effort) : toute
 * erreur devient un VerifyResult.ok=false avec la raison.
 *
 * Isolation (2.2) : par défaut la commande tourne dans un conteneur Docker
 * rootless jetable (réseau coupé, cap-drop ALL, read-only, limites mémoire/cpu)
 * dès que la sandbox est prête. Sinon repli HÔTE (args-list + env scrubbé +
 * timeout dur), TOUJOURS signalé. Le mode "sandbox" interdit le repli hôte.
 */
export async function runWorkspaceVerify(
  repoPath: string,
  signal?: AbortSignal,
  deps: VerifyDeps = {},
): Promise<VerifyResult> {
  const cmd = detectVerifyCommand(repoPath);
  if (!cmd) {
    return {
      ran: false,
      command: null,
      ok: true,
      summary: "aucun test/build détecté (ni package.json:test, ni Makefile:test, ni pytest)",
      isolated: false,
    };
  }

  const isolation = deps.isolation ?? getVerifyIsolation();
  const sandboxReady = deps.sandboxReady ?? isWorkspaceSandboxReady;
  const sandboxRunner = deps.sandboxRunner ?? runWorkspaceCommandInSandbox;
  const canonicalize = deps.canonicalize ?? defaultCanonicalize;

  const commandKey = SANDBOX_COMMAND_KEY[cmd.join(" ")];
  const wantSandbox = isolation !== "host" && commandKey !== undefined && sandboxReady();
  const canonical = wantSandbox ? canonicalize(repoPath) : null;

  if (wantSandbox && canonical) {
    try {
      const r = await sandboxRunner({ repoPathCanonical: canonical, commandKey: commandKey!, timeoutMs: TIMEOUT_MS, signal });
      return sandboxResultToVerify(cmd, r);
    } catch (e) {
      if (isolation === "sandbox") {
        return {
          ran: false, command: cmd.join(" "), ok: false, isolated: false,
          summary: `⚠️ isolation requise (mode=sandbox) mais l'exécution conteneur a échoué : ${(e as Error).message}. Exécution sur l'hôte REFUSÉE.`,
        };
      }
      // mode "auto" → on retombe sur l'hôte (signalé) plus bas.
    }
  }

  // mode "sandbox" mais conteneur inutilisable → on REFUSE (jamais d'exec hôte
  // silencieux ; leçon 6.A.4 : pas de repli muet sur un chemin moins sûr).
  if (isolation === "sandbox") {
    const why =
      commandKey === undefined
        ? "commande non isolable (make/pytest hors allowlist sandbox)"
        : !sandboxReady()
          ? "sandbox indisponible (Docker rootless / image manquants)"
          : "chemin repo non canonique sous PROJECTS_ROOT";
    return {
      ran: false, command: cmd.join(" "), ok: false, isolated: false,
      summary: `⚠️ isolation requise (mode=sandbox) mais ${why}. Exécution sur l'hôte REFUSÉE — installe la sandbox, ou repasse en mode auto/host.`,
    };
  }

  // mode "host" (opt-out explicite) ou "auto" sans sandbox → exécution HÔTE.
  const hostResult = await runOnHost(cmd, repoPath, signal);
  if (isolation === "auto") {
    hostResult.summary = "⚠️ exécuté sur l'HÔTE (sandbox indisponible — non isolé)\n" + hostResult.summary;
  }
  return hostResult;
}

/** Exécution HÔTE : args-list (jamais de shell), env scrubbé, timeout dur + SIGKILL. */
function runOnHost(cmd: string[], repoPath: string, signal?: AbortSignal): Promise<VerifyResult> {
  const [file, ...args] = cmd;
  return new Promise<VerifyResult>((resolve) => {
    let out = "";
    let done = false;
    const finish = (ok: boolean, prefix = ""): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { signal?.removeEventListener("abort", onAbort); } catch { /* ignore */ }
      try { child.kill("SIGKILL"); } catch { /* déjà mort */ }
      resolve({ ran: true, command: cmd.join(" "), ok, summary: (prefix + out).slice(-MAX_OUTPUT), isolated: false });
    };
    const onAbort = (): void => finish(false, "[interrompu]\n");
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file!, args, {
        cwd: repoPath,
        env: scrubbedEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      return resolve({ ran: true, command: cmd.join(" "), ok: false, summary: `[spawn impossible: ${(e as Error).message}]`, isolated: false });
    }
    const timer = setTimeout(() => finish(false, `[timeout ${TIMEOUT_MS / 1000}s — tué]\n`), TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("error", (e: Error) => finish(false, `[erreur process: ${e.message}]\n`));
    child.on("close", (code: number | null) => finish(code === 0));
  });
}
