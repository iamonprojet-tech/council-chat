// Couche executor : délègue un work order VALIDÉ à `claude`, `codex` ou
// `gemini` sur un dossier projet local réel.
//
// Garde-fous :
//  - n'exécute QUE des work orders au statut "approved" (validation humaine) ;
//  - le project_path doit appartenir à l'allowlist, résolue via realpath
//    (les symlinks ne peuvent pas contourner l'allowlist) ;
//  - un seul run actif par work order et par dossier (anti-double-exécution) ;
//  - timeout dur + kill de l'arbre de processus ;
//  - environnement transmis filtré (safeEnv) ;
//  - claude en --permission-mode acceptEdits, codex en sandbox workspace-write,
//    gemini en --approval-mode auto_edit (auto-approuve EDITS uniquement,
//    pas le shell arbitraire). JAMAIS de --dangerously-skip-permissions,
//    JAMAIS de --yolo, JAMAIS de bypass de sandbox.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import {
  consumeAndCreateRun,
  finishRunAttempt,
  getRun,
  getSetting,
  getWorkOrder,
  heartbeatRunAttempt,
  insertAuditEvent,
  insertMessage,
  insertRunAttempt,
  setSetting,
  updateRun,
  type ExecutorRun,
} from "./db.ts";
import { log } from "./logger.ts";
import type { Emit } from "./protocol.ts";
import { ENV_PROFILES, killTree, runCli, safeEnv } from "./connectors/process.ts";
import { extractCodexAnswer } from "./connectors/codex-cli.ts";
import { redactText } from "./redact.ts";
import { registerCliRun } from "./cli_hooks/bridge.ts";
import type { CliRunHandle } from "./cli_hooks/server.ts";
import { buildExecutorPrompt, validateWorkOrder, type WorkOrder } from "./workorder.ts";
import {
  autoCommitWorktree,
  captureDiff,
  captureDiffStats,
  captureHeadSha,
  cleanupSandboxWorktree,
  createSandboxWorktree,
  listChangedFiles,
  mergeSandboxWorktree,
  preflightSandboxProject,
} from "./sandbox/git_sandbox.ts";
import type { SandboxBranch } from "./sandbox/types.ts";
import {
  preflightExecutorCage,
  runExecutorInCage,
  type ExecutorCagePreflight,
  type ExecutorCageRunOptions,
} from "./sandbox/executor_cage.ts";

export { buildExecutorPrompt } from "./workorder.ts";

const CLAUDE = process.env.CLAUDE_CLI || "claude";
const CODEX = process.env.CODEX_CLI || "codex";
// Même épinglage que connectors/codex-cli.ts : sans `-c model=…`, l'executor
// suivrait ~/.codex/config.toml, et l'UI (WorkOrderPanel) annoncerait un modèle
// qui n'est pas forcément celui qui a écrit le patch.
const CODEX_MODEL = process.env.CODEX_CLI_MODEL || "gpt-6-astra";
const EXEC_TIMEOUT_MS = Number(process.env.EXECUTOR_TIMEOUT_MS || 20 * 60_000);
// 240 s ne suffisaient pas : la relecture Codex d'un site de 2 fichiers a expiré (mesuré, 29 nov. 2026).
const HOST_REVIEW_TIMEOUT_MS = Number(process.env.EXECUTOR_REVIEW_TIMEOUT_MS || 10 * 60_000);
const now = (): string => new Date().toISOString();

export function isHostExecutorAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

/**
 * Exécution « copie isolée » : même worktree jetable, même diff soumis à accord que la cage,
 * mais le CLI de l'utilisateur tourne sur l'hôte avec son abonnement (la cage exige une clé
 * API). Pas de conteneur : la protection vient du worktree, du mode de permission du CLI
 * (mesuré le 29 novembre 2026 : écritures hors worktree refusées, voir HOST_WORKTREE_*_ARGS)
 * et de l'accord humain avant fusion. Décidé par le serveur seul, jamais par une requête, et
 * ignoré dès que le daemon dédié est exigé (VPS).
 */
export function hostWorktreeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!hostWorktreeAvailable(env)) return false;
  return env.BOBY_EXECUTOR_HOST_WORKTREE === "1" || getSetting("executor.host_worktree") === "1";
}
/** Le mode n'existe pas là où le daemon Docker dédié est exigé (VPS) : la cage y est la règle. */
export function hostWorktreeAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOBY_DOCKER_REQUIRE_DEDICATED !== "1";
}
/** Interrupteur de Réglages : choix du propriétaire connecté, tracé dans l'audit. */
export function setHostWorktree(on: boolean): void {
  setSetting("executor.host_worktree", on ? "1" : "0");
  insertAuditEvent("security.executor_host_worktree_setting", "user", { enabled: on });
}

/**
 * « Crée-moi un site » part souvent d'un dossier vide, et un worktree exige un dépôt avec un
 * commit. On n'initialise QUE un dossier vide : dans un dossier déjà rempli, les fichiers non
 * suivis seraient invisibles pour l'IA puis en conflit à la fusion.
 */
export function initEmptyProjectRepo(projectPath: string): boolean {
  if (existsSync(resolve(projectPath, ".git")) || readdirSync(projectPath).length > 0) return false;
  for (const args of [
    ["init", "-q"],
    ["-c", "user.name=boby", "-c", "user.email=boby@council-chat.local", "commit", "-q", "--allow-empty", "-m", "boby: dossier initial"],
  ]) {
    const r = spawnSync("git", args, { cwd: projectPath, encoding: "utf8", timeout: 10_000 });
    if (r.status !== 0) throw new Error(`git ${args[0]} : ${r.stderr.trim() || "échec"}`);
  }
  return true;
}

// Sans --safe-mode, les règles personnelles (~/.claude/settings.json, ex. Bash(python3:*))
// s'appliquent et le shell écrit hors worktree (mesuré). Sans shell : fichiers seulement.
export const HOST_WORKTREE_CLAUDE_ARGS = ["--safe-mode", "--strict-mcp-config", "--disallowedTools", "Bash,WebFetch,WebSearch"];
// workspace-write autorise aussi /tmp et $TMPDIR par défaut (mesuré) : on les retire.
export const HOST_WORKTREE_CODEX_ARGS = ["-c", "sandbox_workspace_write.exclude_slash_tmp=true", "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true"];
const HOST_WORKTREE_REVIEW_CLAUDE_ARGS = ["--safe-mode", "--strict-mcp-config", "--allowedTools", "Read,Glob,Grep", "--disallowedTools", "Bash,Edit,Write,WebSearch,WebFetch"];

/**
 * Où doit tourner ce work order.
 *
 * Un work order antérieur au champ `isolation` n'en porte pas : en production
 * on le bascule en sandbox plutôt que de le refuser, sinon l'exécution reste
 * inaccessible — c'était exactement l'impasse signalée (« utilise le runner
 * sandbox » alors qu'aucun runner sandbox n'était câblé). Hors production, on
 * conserve le comportement historique (hôte direct).
 */
export function resolveIsolation(
  wo: Pick<WorkOrder, "isolation">,
  env: NodeJS.ProcessEnv = process.env,
): "host" | "sandbox" {
  if (wo.isolation) return wo.isolation;
  return env.NODE_ENV === "production" ? "sandbox" : "host";
}

/** Chemin unique que la revue read-only est autorisée à inspecter. */
export function verificationPath(wo: Pick<WorkOrder, "project_path">, sandboxPath: string | null): string {
  return sandboxPath ?? wo.project_path;
}

/** État sérialisé dans `executor_runs.sandbox_json`. */
export interface SandboxRunState {
  branch: SandboxBranch;
  headSha: string | null;
  diff: string;
  truncated: boolean;
  stats: { additions: number; deletions: number; filesChanged: number };
  files: string[];
  decidedAt: string | null;
  decision: "applied" | "discarded" | null;
  quarantined?: boolean;
  quarantineReason?: string | null;
}

export interface ExecutorSpawnCommand {
  cmd: string;
  args: string[];
  sleepProtected: boolean;
}

export function buildExecutorSpawnCommand(
  cmd: string,
  args: string[],
  opts: { platform?: NodeJS.Platform; caffeinateExists?: boolean } = {},
): ExecutorSpawnCommand {
  const platform = opts.platform ?? process.platform;
  const caffeinateExists = opts.caffeinateExists ?? existsSync("/usr/bin/caffeinate");
  if (platform === "darwin" && caffeinateExists) {
    return {
      cmd: "/usr/bin/caffeinate",
      args: ["-dimsu", cmd, ...args],
      sleepProtected: true,
    };
  }
  return { cmd, args, sleepProtected: false };
}

// --- Allowlist des dossiers projets ----------------------------------------

/**
 * Tokenise une liste de racines stockée. Séparateurs acceptés : `:` (convention
 * env) ou newline (convention setting). UNE seule source de tokenisation pour
 * read (allowedRoots) ET write (add/remove/prune) : sinon une entrée vue par la
 * validation peut être impossible à retirer (mismatch de séparateur).
 */
function parseRoots(raw: string | null | undefined): string[] {
  return (raw || "")
    .split(/[:\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Enveloppe de CONFINEMENT des racines de l'executor.
 *
 * L'allowlist `executor_allowed_roots` est modifiable à chaud par
 * `POST /api/settings/allowed-root`. Le correctif du 2026-08-21 a fermé les
 * contournements de validation de cette route, mais rien n'empêchait encore une
 * racine validée de désigner n'importe quel dossier de la machine : l'état sain
 * du jour (`/home/ubuntu/council-chat`, une seule racine) ne tenait qu'à
 * l'usage, pas à une règle.
 *
 * `BOBY_ALLOWED_ROOTS_CONFINEMENT` — posée dans Doppler, donc hors de portée
 * d'une route — énumère les seuls sous-arbres à l'intérieur desquels une racine
 * peut vivre. Toute racine, quelle que soit sa provenance (env ou réglage en
 * base), est filtrée par cette enveloppe AVANT d'accorder quoi que ce soit.
 *
 * Séparateur `:` ou saut de ligne, comme `parseRoots` : une seule convention de
 * tokenisation dans tout le fichier.
 */
export interface Confinement {
  /** Sous-arbres admissibles, canoniques (symlinks résolus). */
  racines: string[];
  /** Entrées écartées et leur motif — c'est ce que lit le refus de démarrage. */
  refus: { entree: string; motif: string }[];
}

export function lireConfinement(
  brut: string | undefined = process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT,
): Confinement {
  const racines: string[] = [];
  const refus: { entree: string; motif: string }[] = [];
  for (const entree of parseRoots(brut)) {
    if (!isAbsolute(entree)) {
      refus.push({ entree, motif: "chemin relatif" });
      continue;
    }
    // Normalisation LEXICALE d'abord : `/srv/boby/` et `/srv/./boby` désignent
    // le même dossier que `/srv/boby` sans qu'aucun lien ne soit en jeu.
    // Comparer l'entrée brute au résultat de `realpath` les prendrait pour des
    // liens et les refuserait — avec, en production, un refus de démarrer sur un
    // simple slash final, et un motif trompeur pour le diagnostiquer.
    const normalise = resolve(entree);
    const canonique = realPath(normalise);
    if (canonique === null) {
      refus.push({ entree, motif: "chemin inexistant" });
      continue;
    }
    if (canonique !== normalise) {
      // L'enveloppe est relue à CHAQUE contrôle d'autorisation. Si une entrée
      // passe par un lien symbolique, il suffit de re-pointer ce lien après le
      // démarrage pour redéfinir l'enveloppe vers un autre sous-arbre — sans
      // toucher à la variable protégée, donc sans que rien ne le signale.
      // L'invariant de boot ne garantirait alors plus rien une seconde après.
      // On exige donc que l'entrée soit DÉJÀ canonique : `realpath` résolvant
      // toute la chaîne, cette égalité interdit aussi un lien sur un parent.
      refus.push({ entree, motif: `lien symbolique interdit (résout vers ${canonique})` });
      continue;
    }
    if (canonique === sep) {
      // Confiner à « / », c'est ne pas confiner : autant dire que l'enveloppe
      // est absente, mais en le disant au lieu de le laisser croire.
      refus.push({ entree, motif: "la racine du système ne confine rien" });
      continue;
    }
    if (!racines.includes(canonique)) racines.push(canonique);
  }
  return { racines, refus };
}

/**
 * Vrai si `root` (résolu) est le sous-arbre confiné lui-même ou un de ses
 * descendants. Un ANCÊTRE est refusé : confiner à `/home/ubuntu/council-chat`
 * puis autoriser `/home/ubuntu` rendrait l'enveloppe décorative.
 */
export function racineConfinee(root: string, confinement: string[]): boolean {
  const cible = realPath(root);
  if (cible === null) return false;
  return confinement.some((c) => cible === c || cible.startsWith(c + sep));
}

/**
 * Vrai si l'enveloppe est DÉCLARÉE, quelle que soit la validité de son contenu.
 *
 * La distinction est la clé du sens de la panne. « Absente » veut dire « pas
 * configurée » : c'est le cas des tests et du dev, où l'on garde le comportement
 * d'avant. « Déclarée mais inexploitable » veut dire « configuration cassée » —
 * la variable existe, donc quelqu'un a voulu confiner, mais plus rien n'est
 * résoluble. Le second cas doit fermer, pas ouvrir : sinon il suffirait que le
 * dossier de l'enveloppe disparaisse EN COURS D'EXÉCUTION pour que l'allowlist
 * se rouvre en silence, alors même que l'invariant de démarrage était passé.
 */
function enveloppeDeclaree(): boolean {
  return parseRoots(process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT).length > 0;
}

export function allowedRoots(): string[] {
  const fromEnv = parseRoots(process.env.EXECUTOR_ALLOWED_ROOTS);
  const fromSettings = parseRoots(getSetting("executor_allowed_roots"));
  const brutes = [...new Set([...fromEnv, ...fromSettings])];
  const confinement = lireConfinement().racines;
  if (confinement.length === 0) {
    // Déclarée mais plus rien de résoluble : FERMÉ. `index.ts` refuse de
    // démarrer en production dans cet état, mais l'état peut apparaître APRÈS
    // le démarrage — un dossier d'enveloppe supprimé, un montage tombé.
    if (enveloppeDeclaree()) return [];
    return brutes;
  }
  return brutes.filter((r) => racineConfinee(r, confinement));
}

// Vérification croisée automatique après exécution (activée par défaut).
export function autoVerifyEnabled(): boolean {
  const s = getSetting("auto_verify");
  return s === null ? true : s === "1";
}
export function setAutoVerify(on: boolean): void {
  setSetting("auto_verify", on ? "1" : "0");
}

/**
 * Motif de refus d'une racine par l'enveloppe de confinement, ou `null` si elle
 * est admissible. Séparé d'`addAllowedRoot` pour que la route puisse REFUSER en
 * expliquant, au lieu d'accepter une racine que `allowedRoots()` filtrerait
 * ensuite en silence — une allowlist qui accepte puis ignore est pire qu'un
 * refus franc.
 */
export function motifRefusConfinement(path: string): string | null {
  const confinement = lireConfinement().racines;
  if (confinement.length === 0) {
    // Même asymétrie que dans `allowedRoots` : non déclarée = rien à refuser ;
    // déclarée et inexploitable = tout est refusé, plutôt que tout accepté.
    return enveloppeDeclaree()
      ? "enveloppe de confinement déclarée mais inexploitable : aucune racine n'est admissible"
      : null;
  }
  if (racineConfinee(path, confinement)) return null;
  return `hors de l'enveloppe de confinement (${confinement.join(", ")})`;
}

export function addAllowedRoot(path: string): void {
  const motif = motifRefusConfinement(path);
  if (motif !== null) throw new Error(`racine refusée : ${motif}`);
  const current = parseRoots(getSetting("executor_allowed_roots"));
  const next = [...new Set([...current, resolve(path)])];
  setSetting("executor_allowed_roots", next.join("\n"));
}

/**
 * Retire un chemin de l'allowlist (symétrique d'addAllowedRoot). Match sur le
 * chemin résolu, donc passer la même valeur qu'à l'ajout. No-op si absent.
 * Indispensable au nettoyage : un appelant qui ajoute une racine éphémère
 * (smoke/test, sandbox jetable) DOIT la retirer après usage, sinon l'entrée
 * morte fuit dans le setting persistant `executor_allowed_roots`.
 */
export function removeAllowedRoot(path: string): void {
  const target = resolve(path);
  const current = parseRoots(getSetting("executor_allowed_roots"));
  const next = current.filter((r) => r !== target);
  if (next.length !== current.length) {
    setSetting("executor_allowed_roots", next.join("\n"));
  }
}

/**
 * True si le chemin est DÉFINITIVEMENT absent (ENOENT/ENOTDIR). Une erreur
 * d'accès transitoire (EACCES, EIO, mount lent/démonté) renvoie false : on ne
 * purge JAMAIS une racine qui pourrait revenir — sinon un incident FS passager
 * effacerait une racine légitime de l'allowlist.
 */
function pathDefinitelyGone(p: string): boolean {
  try {
    realpathSync.native(p);
    return false;
  } catch (e) {
    const code = (e as { code?: string }).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/**
 * Élague les racines DÉFINITIVEMENT disparues (ENOENT/ENOTDIR) : elles ne
 * peuvent plus jamais valider (isPathAllowed les rejette déjà) mais polluent
 * l'allowlist persistante. Conserve les racines temporairement inaccessibles
 * (perms, mount) — voir pathDefinitelyGone. Renvoie la liste retirée.
 * Maintenance manuelle (non câblée au boot) ; sûr car strictement réducteur et
 * ne retire que ce qui n'apportait déjà aucune capacité.
 */
export function pruneMissingAllowedRoots(): string[] {
  const current = parseRoots(getSetting("executor_allowed_roots"));
  const kept: string[] = [];
  const removed: string[] = [];
  for (const r of current) {
    if (pathDefinitelyGone(r)) removed.push(r);
    else kept.push(r);
  }
  if (removed.length > 0) {
    setSetting("executor_allowed_roots", kept.join("\n"));
  }
  return removed;
}

/**
 * Amorce l'allowlist au boot quand elle est VIDE. Sans ça, une installation
 * fraîche (ou une base dont le setting a été vidé) présente un formulaire
 * d'ordre de travail pré-rempli sur le dossier boby, laisse générer le work
 * order, puis échoue au run sur « Aucun dossier autorisé » — audit UI
 * 2026-08-10, P0 #1.
 *
 * Strictement additif et non destructif :
 *  - no-op dès qu'une racine existe (env ou setting) : on n'écrase jamais une
 *    configuration posée par un humain ;
 *  - la racine amorcée est le dossier d'exécution du serveur, c'est-à-dire
 *    exactement le chemin que l'UI pré-remplit ;
 *  - n'ouvre aucune capacité nouvelle : `startExecution` exige toujours un work
 *    order au statut `approved` (validation humaine) et, en production,
 *    l'executor hôte reste refusé sans override explicite.
 *
 * Désactivable par `BOBY_EXECUTOR_SEED_ROOTS=0`.
 */
export function seedAllowedRootsAtBoot(cwd: string = process.cwd()): string[] {
  if (process.env.BOBY_EXECUTOR_SEED_ROOTS === "0") return [];
  if (allowedRoots().length > 0) return [];
  const root = realPath(cwd);
  if (!root) return [];
  // L'amorçage est une COMMODITÉ, jamais une fatalité. `addAllowedRoot` lève
  // désormais quand la racine sort de l'enveloppe de confinement ; appelé au
  // boot, ce throw remonterait en `uncaughtException` et abattrait le service
  // — mesuré le 2026-08-22 sur `index_boot_agent.test.ts`. Si le dossier
  // d'exécution est hors enveloppe, on ne sème rien et on le DIT, plutôt que de
  // refuser de démarrer pour une opération qui n'ouvre aucune capacité.
  const motif = motifRefusConfinement(root);
  if (motif !== null) {
    insertAuditEvent("executor.allowlist.seed_refuse", "system", { motif });
    return [];
  }
  addAllowedRoot(root);
  insertAuditEvent("executor.allowlist.seed", "system", { path: root });
  return [root];
}

/** realpath (résout les symlinks) ; null si le chemin n'existe pas. */
function realPath(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/** Vrai si projectPath (résolu) est contenu dans une racine autorisée (résolue). */
export function isPathAllowed(projectPath: string): boolean {
  const target = realPath(projectPath);
  if (!target) return false;
  return allowedRoots().some((root) => {
    const r = realPath(root);
    return r !== null && (target === r || target.startsWith(r + sep));
  });
}

// --- Registre des exécutions en cours --------------------------------------
interface ActiveRun {
  run: ExecutorRun;
  cancel: () => void;
}
const activeRuns = new Map<string, ActiveRun>();
let executionAdmissionsOpen = true;

export function getActiveRunCount(): number {
  return activeRuns.size;
}

export function closeExecutionAdmissions(): void {
  executionAdmissionsOpen = false;
}

export async function awaitActiveRunsDrain(): Promise<void> {
  while (activeRuns.size > 0) {
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
  }
}

/**
 * Tue tous les runs actifs. Appelé sur SIGINT/SIGTERM/SIGHUP pour ne pas
 * laisser de processus orphelins après un arrêt du serveur (audit Codex v0.2.1).
 */
export function killAllActiveRuns(): void {
  for (const { cancel } of activeRuns.values()) cancel();
}

export function cancelExecution(runId: string): { ok: boolean; error?: string } {
  const active = activeRuns.get(runId);
  if (!active) return { ok: false, error: "Aucune exécution active pour ce run." };
  active.cancel();
  log("executor", { run: runId, cancelled: true });
  insertAuditEvent("executor.run.cancel", "user", { runId });
  return { ok: true };
}

/** État sandbox d'un run, ou null (run hôte, ou sandbox sans changement). */
export function getSandboxState(runId: string): SandboxRunState | null {
  const run = getRun(runId);
  if (!run?.sandbox_json) return null;
  try {
    return JSON.parse(run.sandbox_json) as SandboxRunState;
  } catch {
    return null;
  }
}

/**
 * Tranche le sort d'un run sandbox : fusionner le worktree dans la branche
 * d'origine, ou le jeter. Aucun écrit n'a lieu hors de cette fonction — c'est
 * le seul point où le travail d'un agent atteint le dépôt de Bibi.
 *
 * `mergeSandboxWorktree` porte ses propres gardes (SHA attendu contre TOCTOU,
 * refus si le worktree principal est sale) et nettoie après un merge réussi.
 */
export function decideSandboxRun(
  runId: string,
  decision: "apply" | "discard",
): { ok: boolean; error?: string } {
  const run = getRun(runId);
  if (!run) return { ok: false, error: "Run introuvable." };
  if (activeRuns.has(runId)) {
    return { ok: false, error: "La contre-revue isolée est encore en cours." };
  }
  if (run.status !== "review") {
    return { ok: false, error: `Ce run n'attend pas de décision (statut : ${run.status}).` };
  }
  const state = getSandboxState(runId);
  if (!state) return { ok: false, error: "État sandbox illisible ou absent." };
  if (state.decision) {
    return { ok: false, error: `Décision déjà prise (${state.decision}).` };
  }
  // Le chemin est revalidé ici : l'allowlist a pu changer entre le lancement
  // et la décision, et c'est ce clic-ci qui écrit dans le dépôt.
  if (!isPathAllowed(run.project_path)) {
    return { ok: false, error: `Chemin « ${run.project_path} » hors allowlist.` };
  }

  if (decision === "apply") {
    // Sans SHA connu, on refuse plutôt que de fusionner sans garde TOCTOU.
    if (!state.headSha) {
      return {
        ok: false,
        error: "État sandbox sans SHA de référence : fusion refusée (garde anti-TOCTOU).",
      };
    }
    const r = mergeSandboxWorktree(run.project_path, state.branch, {
      expectedHeadSha: state.headSha,
      message: `Merge sandbox ${state.branch.name} (run ${runId})`,
    });
    if (!r.merged) {
      insertAuditEvent("executor.sandbox.apply_failed", "user", { runId, error: r.error });
      return { ok: false, error: r.error ?? "Merge refusé." };
    }
    if (r.error) {
      insertAuditEvent("executor.sandbox.apply_cleanup_pending", "user", { runId, error: r.error });
    }
  } else {
    const cleanup = cleanupSandboxWorktree(run.project_path, state.branch, state.headSha ?? state.branch.baseSha);
    if (!cleanup.cleaned) {
      insertAuditEvent("executor.sandbox.discard_cleanup_failed", "user", { runId, error: cleanup.error });
      let cleanupError = cleanup.error;
      if (cleanupError === undefined || cleanupError === null) cleanupError = "Nettoyage sandbox non prouvé.";
      return { ok: false, error: cleanupError };
    }
  }

  updateRun(runId, {
    status: decision === "apply" ? "done" : "error",
    sandbox_json: JSON.stringify({
      ...state,
      decidedAt: now(),
      decision: decision === "apply" ? "applied" : "discarded",
    } satisfies SandboxRunState),
  });
  insertAuditEvent(
    decision === "apply" ? "executor.sandbox.applied" : "executor.sandbox.discarded",
    "user",
    { runId, branch: state.branch.name, files: state.files.length },
  );
  return { ok: true };
}

// --- Formatage de la sortie claude stream-json -----------------------------
function formatClaudeLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith("{")) return trimmed;
  try {
    const ev = JSON.parse(trimmed) as Record<string, unknown>;
    if (ev.type === "assistant" || ev.type === "user") {
      const message = ev.message as { content?: unknown[] } | undefined;
      const out: string[] = [];
      for (const block of message?.content ?? []) {
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") out.push(b.text);
        else if (b.type === "tool_use") out.push(`→ outil : ${String(b.name)}`);
        else if (b.type === "tool_result") out.push("← résultat d'outil");
      }
      return out.join("\n") || null;
    }
    if (ev.type === "result" && typeof ev.result === "string") {
      return `=== Résultat ===\n${ev.result}`;
    }
    return null;
  } catch {
    return trimmed;
  }
}

export interface StartResult {
  ok: boolean;
  run?: ExecutorRun;
  error?: string;
}

/** Injection interne réservée aux tests : aucune route ne relaie ces valeurs. */
export interface ExecutorInternalDeps {
  preflightCage?: (
    executor: WorkOrder["executor"],
    options: { autoReview: boolean },
  ) => ExecutorCagePreflight | Promise<ExecutorCagePreflight>;
  runCage?: (options: ExecutorCageRunOptions) => ReturnType<typeof runExecutorInCage>;
}

/**
 * Démarre l'exécution d'un work order approuvé. L'exécutant est celui
 * inscrit dans le work order approuvé (aucun override après approbation).
 */
export async function startExecution(
  workOrderId: string,
  emit: Emit,
  internalDeps: ExecutorInternalDeps = {},
): Promise<StartResult> {
  if ((internalDeps.preflightCage || internalDeps.runCage) && process.env.NODE_ENV !== "test") {
    throw new Error("Injection executor interne interdite hors tests.");
  }
  if (!executionAdmissionsOpen) {
    return { ok: false, error: "Runtime en arrêt de sécurité : nouvelle exécution refusée." };
  }
  const row = getWorkOrder(workOrderId);
  if (!row) return { ok: false, error: "Work order introuvable." };
  if (row.status !== "approved") {
    return {
      ok: false,
      error: `Work order non approuvé (statut : ${row.status}). Validation humaine requise.`,
    };
  }

  let wo: WorkOrder;
  try {
    wo = JSON.parse(row.payload) as WorkOrder;
  } catch {
    return { ok: false, error: "Payload du work order illisible." };
  }
  const valid = validateWorkOrder(wo);
  if (!valid.ok) {
    return { ok: false, error: `Work order invalide : ${valid.errors.join("; ")}` };
  }

  if (!existsSync(wo.project_path)) {
    return { ok: false, error: `Le dossier « ${wo.project_path} » n'existe pas.` };
  }
  if (!isPathAllowed(wo.project_path)) {
    return {
      ok: false,
      error:
        `Chemin « ${wo.project_path} » hors allowlist (vérification realpath). ` +
        `Ajoute-le dans l'écran Settings avant d'exécuter.`,
    };
  }

  // La porte ne concerne QUE l'exécution directe sur l'hôte : l'isolation
  // sandbox tourne dans un worktree jetable et reste donc ouverte en
  // production. Avant, elle bloquait tout et renvoyait vers un « runner
  // sandbox » qui n'existait pas — les ordres de travail s'arrêtaient là.
  const isolation = resolveIsolation(wo);
  if (isolation === "host" && !isHostExecutorAllowed()) {
    insertAuditEvent("security.host_executor_blocked", "system", {
      workOrderId,
      executor: wo.executor,
      project_path: wo.project_path,
    });
    return {
      ok: false,
      error:
        "Exécution directe sur l'hôte désactivée en production. Choisis " +
        "l'exécution « Cage rootless » (Docker isolé, diff soumis à ton " +
        "approbation). Aucun override hôte n'est accepté hors développement ou test.",
    };
  }

  const autoReview = autoVerifyEnabled();
  const hostWorktree = isolation === "sandbox" && hostWorktreeEnabled();
  if (hostWorktree) {
    try {
      if (initEmptyProjectRepo(wo.project_path)) {
        insertAuditEvent("executor.project_repo_initialized", "system", { workOrderId, project_path: wo.project_path });
      }
      preflightSandboxProject(wo.project_path);
    } catch (error) {
      return {
        ok: false,
        error: `Copie isolée impossible : préflight Git refusé (${error instanceof Error ? error.message : String(error)})`,
      };
    }
    insertAuditEvent("security.executor_host_worktree", "system", { workOrderId, executor: wo.executor });
  } else if (isolation === "sandbox") {
    const cage = internalDeps.preflightCage
      ? await internalDeps.preflightCage(wo.executor, { autoReview })
      : await preflightExecutorCage(wo.executor, { autoReview });
    if (!cage.ok) {
      insertAuditEvent("security.executor_cage_blocked", "system", {
        workOrderId,
        executor: wo.executor,
        codes: cage.probes.map((probe) => probe.code),
      });
      return {
        ok: false,
        error: `Cage WorkOrder indisponible avant consommation de l'approbation : ${cage.error}`,
      };
    }
    try {
      preflightSandboxProject(wo.project_path);
    } catch (error) {
      insertAuditEvent("security.executor_cage_blocked", "system", {
        workOrderId,
        executor: wo.executor,
        codes: ["project_preflight_failed"],
      });
      return {
        ok: false,
        error:
          "Cage WorkOrder indisponible avant consommation de l'approbation : " +
          `préflight Git refusé (${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }

  // Anti-double-exécution : un seul run par work order et par dossier réel.
  const realTarget = realPath(wo.project_path);
  for (const a of activeRuns.values()) {
    if (a.run.work_order_id === workOrderId) {
      return { ok: false, error: "Ce work order est déjà en cours d'exécution." };
    }
    if (realTarget && realPath(a.run.project_path) === realTarget) {
      return { ok: false, error: "Une exécution est déjà en cours dans ce dossier." };
    }
  }

  // Approval one-shot atomique : consomme le WO ET crée le run dans la même
  // transaction. Si déjà consommé (ou non approuvé), on refuse net.
  const run = consumeAndCreateRun(workOrderId, wo.executor, wo.project_path);
  if (!run) {
    return {
      ok: false,
      error: "Work order déjà consommé (one-shot) ou plus au statut « approved ».",
    };
  }
  insertAuditEvent("workorder.consumed", "user", {
    workOrderId,
    runId: run.id,
    executor: wo.executor,
  });
  insertAuditEvent("executor.run.start", "user", {
    runId: run.id,
    executor: wo.executor,
    project_path: wo.project_path,
  });
  log("executor", { run: run.id, executor: wo.executor, path: wo.project_path });
  emit({ type: "executor.status", runId: run.id, status: "queued", exitCode: null });

  void execute(run, wo, emit, autoReview, isolation, internalDeps, hostWorktree); // asynchrone : les logs arrivent via emit
  return { ok: true, run };
}

async function execute(
  run: ExecutorRun,
  wo: WorkOrder,
  emit: Emit,
  autoReview: boolean,
  isolation: "host" | "sandbox",
  internalDeps: ExecutorInternalDeps,
  hostWorktree = false,
): Promise<void> {
  updateRun(run.id, { status: "running", started_at: now() });
  emit({ type: "executor.status", runId: run.id, status: "running", exitCode: null });

  const logLines: string[] = [];
  let agentLogBytes = 0;
  let agentLogTruncated = false;
  const AGENT_LOG_BUDGET = 512 * 1024;
  const LOG_LINE_CAP = 8 * 1024;
  // Redaction AVANT diffusion WS et écriture JSONL — sorties d'agent
  // peuvent contenir des secrets d'env ou de fichiers lus.
  const emitLog = (stream: "stdout" | "stderr" | "sys", line: string): void => {
    if (stream !== "sys") {
      if (agentLogBytes >= AGENT_LOG_BUDGET) {
        if (!agentLogTruncated) {
          agentLogTruncated = true;
          emitLog("sys", "Sortie agent tronquée après 512 Kio (budget mémoire/journal atteint). ");
        }
        return;
      }
      agentLogBytes += Buffer.byteLength(line, "utf8");
    }
    const clipped = line.length > LOG_LINE_CAP
      ? `${line.slice(0, LOG_LINE_CAP)}\n[… ligne tronquée …]`
      : line;
    const safe = redactText(clipped);
    emit({ type: "executor.log", runId: run.id, stream, line: safe });
    log("executor", { run: run.id, stream, line: safe });
    logLines.push(safe);
    if (logLines.length > 240) logLines.shift();
  };

  // Sans cage, ne pas appeler « Sandbox » ce qui n'est qu'une copie de travail.
  const zone = hostWorktree ? "Copie isolée" : "Sandbox";
  let sandbox: SandboxBranch | null = null;
  let cwd = wo.project_path;
  let cageController: AbortController | null = null;
  if (isolation === "sandbox") {
    try {
      sandbox = createSandboxWorktree(wo.project_path, run.work_order_id);
      cwd = sandbox.worktreePath;
      updateRun(run.id, {
        sandbox_json: JSON.stringify({
          branch: sandbox,
          headSha: null,
          diff: "",
          truncated: false,
          stats: { additions: 0, deletions: 0, filesChanged: 0 },
          files: [],
          decidedAt: null,
          decision: null,
        } satisfies SandboxRunState),
      });
      cageController = new AbortController();
      const controller = cageController;
      activeRuns.set(run.id, {
        run,
        cancel: () => controller.abort(new Error("annulation WorkOrder")),
      });
    } catch (error) {
      emitLog("sys", `${zone} impossible : ${String(error)}`);
      updateRun(run.id, { status: "error", finished_at: now() });
      emit({ type: "executor.status", runId: run.id, status: "error", exitCode: null });
      return;
    }
  }

  let activeRegistered = isolation === "sandbox";
  // Spec 008 — pont hooks CLI : null tant que `cli_hooks.enabled` est OFF (argv/env inchangés).
  let hooks: CliRunHandle | null = null;
  try {
    if (sandbox) emitLog("sys", `${zone} : worktree isolé sur la branche ${sandbox.name}`);
    if (hostWorktree) emitLog("sys", "Copie isolée sans conteneur : l'IA tourne sur cette machine avec votre abonnement, fichiers seulement.");
    emitLog("sys", `Exécution via ${wo.executor} dans ${cwd}`);

  // Le prompt doit désigner le même cwd que le processus.
  const prompt = buildExecutorPrompt(wo, isolation === "sandbox" && !hostWorktree ? "/workspace" : cwd);
  const isClaude = wo.executor === "claude-code";
  hooks = isClaude
    ? registerCliRun({ runId: run.id, kind: "executor", agent: "claude", billing: { agent: "claude", kind: "pipeline" } })
    : null;
  if (hooks) emitLog("sys", `Hooks CLI : pont actif${hooks.enforce ? " (enforce)" : " (observation)"}.`);
  const buffers = { stdout: "", stderr: "" };
  const pump = (stream: "stdout" | "stderr") => (data: Buffer | string): void => {
    buffers[stream] += data.toString();
    let nl: number;
    while ((nl = buffers[stream].indexOf("\n")) >= 0) {
      const raw = buffers[stream].slice(0, nl);
      buffers[stream] = buffers[stream].slice(nl + 1);
      // Spec 008 — `result` stream-json : session_id et coût réel vers le pont.
      if (isClaude && stream === "stdout") hooks?.observeOutputLine(raw);
      const line = isClaude && stream === "stdout" ? formatClaudeLine(raw) : raw;
      if (line && line.trim()) emitLog(stream, line);
    }
    if (buffers[stream].length > LOG_LINE_CAP) {
      emitLog(stream, `${buffers[stream].slice(0, LOG_LINE_CAP)}\n[… flux sans retour ligne tronqué …]`);
      buffers[stream] = "";
    }
  };
  let code: number | null = null;
  let timedOut = false;
  let cancelled = false;
  let cageFailed = false;
  let attempt: ReturnType<typeof insertRunAttempt>;

  if (sandbox && cageController && !hostWorktree) {
    attempt = insertRunAttempt(run.id, 0);
    const heartbeat = setInterval(() => heartbeatRunAttempt(attempt.id), 5000);
    heartbeat.unref();
    let sawStdout = false;
    let sawStderr = false;
    try {
      const result = await (internalDeps.runCage ?? runExecutorInCage)({
        executor: wo.executor,
        workOrderId: run.work_order_id,
        worktreePath: sandbox.worktreePath,
        intent: prompt,
        kind: "agent",
        timeoutMs: EXEC_TIMEOUT_MS,
        signal: cageController.signal,
        onStdout: (chunk) => { sawStdout = true; pump("stdout")(chunk); },
        onStderr: (chunk) => { sawStderr = true; pump("stderr")(chunk); },
        ...(hooks ? { hookBridge: hooks.cage } : {}),
      });
      code = result.exitCode;
      timedOut = result.timedOut;
      cancelled = result.cancelled;
      cageFailed = result.error !== null || result.signal !== null || result.transportUnknown;
      if (!sawStdout && result.stdout) pump("stdout")(result.stdout);
      if (!sawStderr && result.stderr) pump("stderr")(result.stderr);
      if (result.error) emitLog("sys", `Erreur cage : ${result.error.message}`);
    } catch (error) {
      cageFailed = true;
      emitLog("sys", `Échec de la cage : ${String(error)}`);
    } finally {
      clearInterval(heartbeat);
    }
  } else {
    let cmd: string;
    let args: string[];
    let envProfile: typeof ENV_PROFILES.claude | typeof ENV_PROFILES.codex;
    if (isClaude) {
      cmd = CLAUDE;
      args = ["-p", "--permission-mode", "acceptEdits", "--output-format", "stream-json", "--verbose",
        ...(hostWorktree ? HOST_WORKTREE_CLAUDE_ARGS : []), ...(hooks?.host.args ?? [])];
      envProfile = ENV_PROFILES.claude;
    } else {
      cmd = CODEX;
      args = ["exec", "-c", `model=${CODEX_MODEL}`, "--sandbox", "workspace-write",
        ...(hostWorktree ? HOST_WORKTREE_CODEX_ARGS : []), "--skip-git-repo-check", "-C", cwd, "--color", "never"];
      envProfile = ENV_PROFILES.codex;
    }
    const execEnv = hooks ? { ...safeEnv(envProfile), ...hooks.host.env } : safeEnv(envProfile);
    const spawnCommand = buildExecutorSpawnCommand(cmd, args);
    const child: ChildProcess = spawn(
      spawnCommand.cmd,
      spawnCommand.args,
      { cwd, env: execEnv, detached: true },
    );
    activeRuns.set(run.id, { run, cancel: () => killTree(child.pid) });
    activeRegistered = true;
    if (spawnCommand.sleepProtected) emitLog("sys", "Sleep protection active (caffeinate).");
    attempt = insertRunAttempt(run.id, child.pid ?? 0);
    const heartbeat = setInterval(() => heartbeatRunAttempt(attempt.id), 5000);
    heartbeat.unref();
    const timer = setTimeout(() => {
      timedOut = true;
      emitLog("sys", `Délai dépassé (${EXEC_TIMEOUT_MS} ms) — arrêt forcé.`);
      killTree(child.pid);
    }, EXEC_TIMEOUT_MS);
    child.stdout?.on("data", pump("stdout"));
    child.stderr?.on("data", pump("stderr"));
    child.stdin?.on("error", () => {}); // EPIPE : la CLI a quitté sans lire ; le code de sortie dit l'échec
    child.stdin?.end(prompt);
    code = await new Promise((res) => {
      child.on("error", (err) => {
        emitLog("sys", `Erreur processus : ${String(err)}`);
        res(null);
      });
      child.on("close", res);
    });
    clearTimeout(timer);
    clearInterval(heartbeat);
  }
  // `close` du processus = fin autoritaire du run côté pont (trames tardives rejetées).
  hooks?.finish(code);

  for (const stream of ["stdout", "stderr"] as const) {
    if (buffers[stream].trim()) emitLog(stream, buffers[stream]);
  }
  let status: "done" | "error" | "review" =
    !cageFailed && !timedOut && !cancelled && code === 0 ? "done" : "error";
  let sandboxReviewPath: string | null = null;

  if (sandbox) {
    try {
      if (status === "error") {
        const cleanup = cleanupSandboxWorktree(wo.project_path, sandbox, sandbox.baseSha);
        if (!cleanup.cleaned) throw new Error(cleanup.error ?? "nettoyage sandbox non prouvé");
        updateRun(run.id, { sandbox_json: null });
        emitLog("sys", `${zone} : résultat non fiable rejeté, worktree nettoyé.`);
      } else {
        const headSha = autoCommitWorktree(sandbox, `sandbox: ${wo.goal}`) ??
          captureHeadSha(sandbox.worktreePath);
        const { diff, truncated } = captureDiff(sandbox.worktreePath, sandbox.baseSha);
        const stats = captureDiffStats(sandbox.worktreePath, sandbox.baseSha);
        const files = listChangedFiles(sandbox.worktreePath, sandbox.baseSha);
        if (files.length === 0) {
          const cleanup = cleanupSandboxWorktree(wo.project_path, sandbox, headSha ?? sandbox.baseSha);
          if (!cleanup.cleaned) throw new Error(cleanup.error ?? "nettoyage sandbox non prouvé");
          updateRun(run.id, { sandbox_json: null });
          emitLog("sys", `${zone} : aucun changement produit, worktree nettoyé.`);
        } else {
          status = "review";
          sandboxReviewPath = sandbox.worktreePath;
          updateRun(run.id, {
            sandbox_json: JSON.stringify({
              branch: { ...sandbox, headSha },
              headSha,
              diff,
              truncated,
              stats,
              files,
              decidedAt: null,
              decision: null,
            } satisfies SandboxRunState),
          });
          emitLog(
            "sys",
            `${zone} : ${stats.filesChanged} fichier(s), +${stats.additions}/-${stats.deletions} — ` +
              "en attente de ta décision (appliquer ou jeter).",
          );
        }
      }
    } catch (error) {
      const reason = redactText(error instanceof Error ? error.message : String(error));
      const cleanup = cleanupSandboxWorktree(
        wo.project_path,
        sandbox,
        sandbox.headSha ?? sandbox.baseSha,
      );
      updateRun(run.id, {
        sandbox_json: cleanup.cleaned ? null : JSON.stringify({
          branch: sandbox,
          headSha: sandbox.headSha,
          diff: "",
          truncated: false,
          stats: { additions: 0, deletions: 0, filesChanged: 0 },
          files: [],
          decidedAt: null,
          decision: null,
          quarantined: true,
          quarantineReason: `${reason}; ${cleanup.error ?? "nettoyage non prouvé"}`,
        } satisfies SandboxRunState),
      });
      emitLog("sys", `${zone} : capture refusée — ${reason}`);
      status = "error";
    }
  }

    // Une contre-revue sandbox ne passe jamais par un CLI hôte : elle reprend
    // le même lifecycle, avec un mount strictement RO.
    if (autoReview && (isolation === "host" || sandboxReviewPath !== null)) {
      try {
        await verifyRun(
          run,
          wo,
          logLines,
          emit,
          verificationPath(wo, sandboxReviewPath),
          hostWorktree ? "host" : isolation,
          cageController?.signal,
          internalDeps,
        );
      } catch (error) {
        const reason = redactText(error instanceof Error ? error.message : String(error));
        emitLog("sys", `Vérification non aboutie : ${reason}`);
        if (sandbox && sandboxReviewPath !== null) {
          const state = getSandboxState(run.id);
          const cleanup = cleanupSandboxWorktree(
            wo.project_path,
            sandbox,
            state?.headSha ?? sandbox.headSha ?? sandbox.baseSha,
          );
          updateRun(run.id, {
            sandbox_json: cleanup.cleaned ? null : JSON.stringify({
              ...(state ?? {
                branch: sandbox,
                headSha: sandbox.headSha,
                diff: "",
                truncated: false,
                stats: { additions: 0, deletions: 0, filesChanged: 0 },
                files: [],
                decidedAt: null,
                decision: null,
              }),
              quarantined: true,
              quarantineReason: `${reason}; ${cleanup.error ?? "nettoyage non prouvé"}`,
            } satisfies SandboxRunState),
          });
          insertAuditEvent("security.executor_reviewer_blocked", "system", {
            runId: run.id,
            reason,
            cleanupProved: cleanup.cleaned,
          });
          status = "error";
          sandboxReviewPath = null;
        }
      }
    }

    finishRunAttempt(attempt.id, status === "review" ? "done" : status, code);
    updateRun(run.id, { status, exit_code: code, finished_at: now() });
    emitLog(
      "sys",
      `Terminé — code ${code}${timedOut ? " (timeout)" : ""}${cancelled ? " (annulé)" : ""}`,
    );
    emit({ type: "executor.status", runId: run.id, status, exitCode: code });
    log("executor", { run: run.id, status, code });
    insertAuditEvent("executor.run.finish", "system", {
      runId: run.id,
      status,
      exitCode: code,
      timedOut,
    });
  } finally {
    hooks?.finish(null); // idempotent : couvre une sortie par exception avant la fin normale
    if (activeRegistered) activeRuns.delete(run.id);
  }
}

/**
 * Vérification croisée : un agent DIFFÉRENT de l'exécutant relit les fichiers
 * réels du projet (lecture seule) et juge si les critères d'acceptation sont
 * remplis. Le verdict est posté comme message dans la conversation.
 */
async function verifyRun(
  run: ExecutorRun,
  wo: WorkOrder,
  logLines: string[],
  emit: Emit,
  targetPath: string,
  isolation: "host" | "sandbox",
  signal: AbortSignal | undefined,
  internalDeps: ExecutorInternalDeps,
): Promise<void> {
  const verifier = wo.executor === "claude-code" ? "codex" : "claude";
  const vName = verifier === "codex" ? "Codex" : "Claude";
  emit({
    type: "executor.log",
    runId: run.id,
    stream: "sys",
    line: `Vérification croisée par ${vName} (lecture seule)…`,
  });

  const prompt =
    "Un agent vient d'exécuter un work order dans CE dossier. Vérifie le " +
    "résultat en lisant les fichiers RÉELS du projet. Lecture seule : ne " +
    "modifie rien.\n\n" +
    `OBJECTIF : ${wo.goal}\n\n` +
    `CRITÈRES D'ACCEPTATION :\n${wo.acceptance_criteria.map((c) => `- ${c}`).join("\n")}\n\n` +
    `JOURNAL D'EXÉCUTION (ce que l'agent dit avoir fait) :\n` +
    `${logLines.slice(-120).join("\n").slice(-6000)}\n\n` +
    "Pour CHAQUE critère, indique MET ou NON MET avec une justification " +
    "courte fondée sur les fichiers réels. Termine par une ligne " +
    "« VERDICT: PASS » si tous les critères sont remplis, sinon " +
    "« VERDICT: FAIL » suivi de ce qui manque.";

  let verdict: string;
  try {
    if (isolation === "sandbox") {
      if (signal?.aborted) throw new Error("cage reviewer annulée avant démarrage");
      // Spec 008 — kind reviewer (lecture seule) ; null tant que le pont est OFF ou si le reviewer est codex.
      const reviewHooks = verifier === "claude"
        ? registerCliRun({ runId: `${run.id}-review`, kind: "reviewer", agent: "claude" })
        : null;
      let result: Awaited<ReturnType<typeof runExecutorInCage>>;
      try {
        result = await (internalDeps.runCage ?? runExecutorInCage)({
          executor: verifier === "codex" ? "codex" : "claude-code",
          workOrderId: `${run.work_order_id}-review`,
          worktreePath: targetPath,
          intent: prompt,
          kind: "reviewer",
          timeoutMs: 240_000,
          signal,
          ...(reviewHooks ? { hookBridge: reviewHooks.cage } : {}),
        });
      } finally {
        reviewHooks?.finish(null);
      }
      if (signal?.aborted || result.exitCode !== 0 || result.signal !== null || result.timedOut || result.cancelled ||
          result.error || result.transportUnknown) {
        throw new Error(
          `cage reviewer sortie=${String(result.exitCode)}` +
          `${result.timedOut ? " timeout" : ""}` +
          `${result.cancelled || signal?.aborted ? " annulée" : ""}` +
          `${result.transportUnknown ? " transport inconnu" : ""}` +
          `${result.error ? ` erreur=${result.error.message}` : ""}`,
        );
      }
      verdict = result.stdout.trim();
    } else if (verifier === "claude") {
      // Spec 008 — kind reviewer (lecture seule) ; null tant que le pont est OFF.
      const reviewHooks = registerCliRun({ runId: `${run.id}-review`, kind: "reviewer", agent: "claude" });
      let r: Awaited<ReturnType<typeof runCli>>;
      try {
        r = await runCli(CLAUDE, ["-p", "--output-format", "json", ...(hostWorktreeEnabled() ? HOST_WORKTREE_REVIEW_CLAUDE_ARGS : []), ...(reviewHooks?.host.args ?? [])], {
          cwd: targetPath,
          input: prompt,
          timeoutMs: HOST_REVIEW_TIMEOUT_MS,
          env: reviewHooks ? { ...safeEnv(ENV_PROFILES.claude), ...reviewHooks.host.env } : safeEnv(ENV_PROFILES.claude),
        });
        reviewHooks?.observeOutput(r.stdout);
      } finally {
        reviewHooks?.finish(null);
      }
      try {
        verdict = (JSON.parse(r.stdout) as { result?: string }).result ?? r.stdout.trim();
      } catch {
        verdict = r.stdout.trim();
      }
    } else {
      const r = await runCli(
        CODEX,
        // Prompt via stdin (input), pas en positionnel — fix audit F5 (cf exec).
        ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "-C",
         targetPath, "--color", "never", "--json"],
        { input: prompt, timeoutMs: HOST_REVIEW_TIMEOUT_MS, env: safeEnv(ENV_PROFILES.codex) },
      );
      verdict = extractCodexAnswer(r.stdout);
    }
  } catch (err) {
    if (isolation === "sandbox") throw err;
    verdict = `Vérification indisponible via ${vName} : ${String(err)}`;
  }

  const tag = /VERDICT:\s*PASS/i.test(verdict)
    ? "PASS ✓"
    : /VERDICT:\s*FAIL/i.test(verdict)
      ? "FAIL ✗"
      : "indéterminé";
  emit({ type: "executor.log", runId: run.id, stream: "sys", line: `Verdict : ${tag}` });

  const conversationId = getWorkOrder(run.work_order_id)?.conversation_id;
  if (conversationId) {
    // Redaction du verdict avant persistance + diffusion UI : un vérificateur
    // lit les fichiers réels du projet, son rapport peut quoter des secrets
    // découverts (audit Codex v0.2.0).
    const safeVerdict = redactText(verdict);
    const msg = insertMessage({
      conversation_id: conversationId,
      role: "judge",
      author_id: `verify-${verifier}`,
      author_name: `Vérification — ${vName} [${tag}]`,
      tier: 1,
      content: safeVerdict,
      status: "done",
      meta: { runId: run.id, verdict: tag },
    });
    emit({ type: "message.created", message: msg });
  }
  log("executor", { run: run.id, verification: tag });
}
