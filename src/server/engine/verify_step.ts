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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scrubbedEnv } from "../services/env_scrub.ts";
import { getSetting } from "../db.ts";

export interface VerifyResult {
  /** false = aucune commande détectée (skip propre). */
  ran: boolean;
  /** Commande lancée (affichable), ou null si skip. */
  command: string | null;
  /** true si exit 0 (ou skip). */
  ok: boolean;
  /** Sortie tronquée (stdout+stderr) ou raison du skip. */
  summary: string;
}

const TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT = 6000;

/** L'étape verify tourne si ce flag est ON (défaut ON). */
export function isVerifyEnabled(): boolean {
  const v = getSetting("engine.verify.enabled");
  return v === null ? true : v === "true";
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

/**
 * Lance la vérification dans le repo. Ne throw jamais (best-effort) : toute
 * erreur devient un VerifyResult.ok=false avec la raison. Args-list + env scrubbé
 * + timeout dur.
 */
export async function runWorkspaceVerify(repoPath: string, signal?: AbortSignal): Promise<VerifyResult> {
  const cmd = detectVerifyCommand(repoPath);
  if (!cmd) {
    return {
      ran: false,
      command: null,
      ok: true,
      summary: "aucun test/build détecté (ni package.json:test, ni Makefile:test, ni pytest)",
    };
  }
  const [file, ...args] = cmd;
  return await new Promise<VerifyResult>((resolve) => {
    let out = "";
    let done = false;
    const finish = (ok: boolean, prefix = ""): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { signal?.removeEventListener("abort", onAbort); } catch { /* ignore */ }
      try { child.kill("SIGKILL"); } catch { /* déjà mort */ }
      resolve({ ran: true, command: cmd.join(" "), ok, summary: (prefix + out).slice(-MAX_OUTPUT) });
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
      return resolve({ ran: true, command: cmd.join(" "), ok: false, summary: `[spawn impossible: ${(e as Error).message}]` });
    }
    const timer = setTimeout(() => finish(false, `[timeout ${TIMEOUT_MS / 1000}s — tué]\n`), TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("error", (e: Error) => finish(false, `[erreur process: ${e.message}]\n`));
    child.on("close", (code: number | null) => finish(code === 0));
  });
}
