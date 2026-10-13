// Moteur boby — étape VERIFY : exécute les tests/build du workspace APRÈS que
// l'agent a écrit le code, AVANT de produire le patch. But : « voir si erreur ou
// pas avant le réel » (Bibi 31-mai). Le résultat est affiché dans la bulle (le
// patch reste gaté par l'approbation humaine) et tracé.
//
// Sécurité : le code du repo n'est JAMAIS exécuté sur l'hôte. Toute commande
// passe par la sandbox Docker rootless (réseau coupé, sans secret, limites
// ressources). Si la sandbox est indisponible, l'étape échoue fermée.
//
// Limite assumée : `npm test` exige les deps installées → pertinent surtout pour
// un PROJET CIBLÉ (node_modules présents). Un workspace jetable sans test détecté
// se skippe proprement (ran:false, ok:true).

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
export { workspaceContentIdentity } from "../projects/workspace_identity.ts";

import { getSetting } from "../db.ts";
import {
  isWorkspaceSandboxReady,
  runWorkspaceCommandInSandbox,
  type SandboxRunResult,
  workspaceSandboxUnreadyReason,
} from "../projects/workspace-sandbox.ts";
import { PROJECTS_ROOT } from "../projects/workspace.ts";

export interface VerifyResult {
  /** false = aucune commande détectée (skip propre). */
  ran: boolean;
  /** Commande lancée (affichable), ou null si skip. */
  command: string | null;
  /** Répertoire canonique réellement transmis au runner, null si non exécuté. */
  cwd: string | null;
  /** true si exit 0 (ou skip). */
  ok: boolean;
  /** Sortie tronquée (stdout+stderr) ou raison du skip. */
  summary: string;
  /** true = exécuté dans un conteneur jetable isolé ; false = sur l'HÔTE. */
  isolated: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number | null;
  /** Identité de l'entrée privée attestée par le runner, jamais une mesure anticipée du workspace. */
  contentIdentity?: string | null;
}

const AUTHENTIC_VERIFY_RESULTS = new WeakSet<VerifyResult>();
const OBSERVED_SANDBOX_VERIFY_RESULTS = new WeakSet<VerifyResult>();

function authenticVerifyResult(result: VerifyResult, observedSandbox = false): VerifyResult {
  const frozen = Object.freeze(result);
  AUTHENTIC_VERIFY_RESULTS.add(frozen);
  if (observedSandbox) OBSERVED_SANDBOX_VERIFY_RESULTS.add(frozen);
  return frozen;
}

export function assertAuthenticVerifyResult(result: VerifyResult): void {
  if (!AUTHENTIC_VERIFY_RESULTS.has(result) || !Object.isFrozen(result)) {
    throw new Error("verify result: receipt runtime authentique requis");
  }
  if (result.ran && !OBSERVED_SANDBOX_VERIFY_RESULTS.has(result)) {
    throw new Error("verify result: exécution sandbox runtime observée requise");
  }
}

/** Mode d'isolation de l'exécution verify (2.2). */
export type VerifyIsolation = "auto" | "sandbox" | "host";

const TIMEOUT_MS = 15 * 60_000;
const MAX_OUTPUT = 6000;

// Mapping commande détectée (jointe) → clé allowlistée de la sandbox Docker
// rootless (WORKSPACE_COMMAND_ARGV). Aucune commande ne peut basculer sur l'hôte.
const SANDBOX_COMMAND_KEY: Record<string, string> = {
  "npm test --silent": "npm.test",
  "npm run build --silent": "npm.build",
  "npm run lint --silent": "npm.lint",
  "make test": "make.test",
  "python3 -m pytest -q": "python.pytest",
};

/** L'étape verify tourne si ce flag est ON (défaut ON). */
export function isVerifyEnabled(): boolean {
  const v = getSetting("engine.verify.enabled");
  return v === null ? true : v === "true";
}

/**
 * Mode d'isolation (2.2) — réglage historique conservé pour compatibilité de
 * lecture. Les trois anciennes valeurs sont désormais forcées vers la sandbox :
 * aucun opt-out ne permet d'exécuter le contenu d'un repo sur l'hôte.
 */
export function getVerifyIsolation(): VerifyIsolation {
  const v = getSetting("engine.verify.isolation");
  if (v === "sandbox" || v === "host") return v;
  return "sandbox";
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
  /** Raison exacte d'indisponibilité (injectable pour les tests). */
  sandboxUnreadyReason?: () => string | null;
  sandboxRunner?: (input: {
    repoPathCanonical: string;
    commandKey: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    verificationInput?: boolean;
  }) => Promise<SandboxRunResult>;
  canonicalize?: (repoPath: string) => string | null;
}

function sandboxResultToVerify(
  cmd: string[],
  cwd: string,
  r: SandboxRunResult,
  observedSandbox: boolean,
): VerifyResult {
  const out = ((r.stdout ?? "") + (r.stderr ?? "")).slice(-MAX_OUTPUT);
  const prefix = r.timedOut ? "[timeout — conteneur tué]\n" : "";
  return authenticVerifyResult({
    ran: true,
    command: cmd.join(" "),
    cwd,
    ok: r.exitCode === 0 && !r.timedOut,
    summary: (prefix + out) || "(aucune sortie)",
    isolated: true,
    exitCode: r.exitCode,
    signal: r.signal,
    timedOut: r.timedOut,
    stdout: r.stdout,
    stderr: r.stderr,
    stdoutTruncated: r.stdoutTruncated,
    stderrTruncated: r.stderrTruncated,
    durationMs: r.durationMs,
    contentIdentity: r.contentIdentity ?? null,
  }, observedSandbox);
}

/**
 * Lance la vérification dans le repo. Ne throw jamais (best-effort) : toute
 * erreur devient un VerifyResult.ok=false avec la raison.
 *
 * Isolation (2.2) : la commande tourne exclusivement dans un conteneur Docker
 * rootless jetable. Indisponibilité, course de démarrage, chemin non canonique
 * ou commande inconnue => refus fail-closed, sans aucun fallback hôte.
 */
export async function runWorkspaceVerify(
  repoPath: string,
  signal?: AbortSignal,
  deps: VerifyDeps = {},
): Promise<VerifyResult> {
  if (Object.keys(deps).length > 0 && process.env.NODE_ENV !== "test") {
    return authenticVerifyResult({
      ran: false,
      command: null,
      cwd: null,
      ok: false,
      summary: "injection de dépendances VERIFY refusée hors test",
      isolated: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "injection de dépendances VERIFY refusée hors test",
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: null,
    });
  }
  const cmd = detectVerifyCommand(repoPath);
  if (!cmd) {
    return authenticVerifyResult({
      ran: false,
      command: null,
      cwd: null,
      ok: true,
      summary: "aucun test/build détecté (ni package.json:test, ni Makefile:test, ni pytest)",
      isolated: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      durationMs: null,
    });
  }

  // La valeur reste lue pour compatibilité/observabilité, mais "auto" et "host"
  // ne changent plus la politique : sandbox obligatoire.
  const isolation = deps.isolation ?? getVerifyIsolation();
  const sandboxReady = deps.sandboxReady ?? isWorkspaceSandboxReady;
  const sandboxRunner = deps.sandboxRunner ?? runWorkspaceCommandInSandbox;
  const observedSandbox = deps.sandboxRunner === undefined;
  const canonicalize = deps.canonicalize ?? defaultCanonicalize;

  const commandKey = SANDBOX_COMMAND_KEY[cmd.join(" ")];
  const ready = sandboxReady();
  const canonical = commandKey !== undefined && ready ? canonicalize(repoPath) : null;

  if (commandKey && ready && canonical) {
    try {
      const r = await sandboxRunner({
        repoPathCanonical: canonical,
        commandKey,
        timeoutMs: TIMEOUT_MS,
        signal,
        verificationInput: true,
      });
      return sandboxResultToVerify(cmd, canonical, r, observedSandbox);
    } catch (e) {
      return authenticVerifyResult({
        ran: false,
        command: cmd.join(" "),
        cwd: null,
        ok: false,
        isolated: false,
        summary:
          `⚠️ isolation obligatoire : l'exécution conteneur a échoué : ${(e as Error).message}. ` +
          `Exécution sur l'hôte REFUSÉE (réglage demandé=${isolation}).`,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
        stdoutTruncated: false,
        stderrTruncated: false,
        durationMs: null,
      });
    }
  }

  // BOBY-AUDIT — message HONNÊTE : la cause dominante en production est un
  // verrou de code, pas un environnement cassé. Agréger les deux envoyait
  // l'utilisateur réparer un Docker qui fonctionnait très bien.
  const why =
    commandKey === undefined
      ? "commande hors allowlist sandbox"
      : !ready
        ? (deps.sandboxUnreadyReason ?? workspaceSandboxUnreadyReason)() ??
          "sandbox indisponible"
        : "chemin repo non canonique sous PROJECTS_ROOT";
  return authenticVerifyResult({
    ran: false,
    command: cmd.join(" "),
    cwd: null,
    ok: false,
    isolated: false,
    summary:
      `⚠️ isolation obligatoire mais ${why}. Exécution sur l'hôte REFUSÉE ` +
      `(réglage demandé=${isolation}).`,
    exitCode: null,
    signal: null,
    timedOut: false,
    stdout: "",
    stderr: why,
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: null,
  });
}


/** Statut de vérification d'un travail, dérivé du résultat de la boucle. */
export type WorkVerification = "verified" | "unverified" | "failed";

/**
 * Fail-closed. `ok` seul ne suffit pas : `runWorkspaceVerify` rend
 * `ran:false, ok:true` quand AUCUNE commande de test n'est détectée. Sans le
 * `ran`, un projet sans tests passait pour vérifié. Une cage indisponible, une
 * interruption ou un verify jamais lancé donnent également « non vérifié » —
 * jamais « vérifié ».
 */
export function verificationFromVerify(verify: VerifyResult | null | undefined): WorkVerification {
  if (!verify || verify.ran !== true) return "unverified";
  return verify.ok === true ? "verified" : "failed";
}
