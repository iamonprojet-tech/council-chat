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
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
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
import { buildExecutorPrompt, validateWorkOrder, type WorkOrder } from "./workorder.ts";
import {
  autoCommitWorktree,
  captureDiff,
  captureHeadSha,
  captureDiffStats,
  cleanupSandboxWorktree,
  createSandboxWorktree,
  listChangedFiles,
  mergeSandboxWorktree,
} from "./sandbox/git_sandbox.ts";
import type { SandboxBranch } from "./sandbox/types.ts";

const CLAUDE = process.env.CLAUDE_CLI || "claude";
const CODEX = process.env.CODEX_CLI || "codex";
// Même épinglage que connectors/codex-cli.ts : sans `-c model=…`, l'executor
// suivrait ~/.codex/config.toml, et l'UI (WorkOrderPanel) annoncerait un modèle
// qui n'est pas forcément celui qui a écrit le patch.
const CODEX_MODEL = process.env.CODEX_CLI_MODEL || "gpt-5.6-sol";
// Défaut "agy" (Antigravity CLI) — fix audit : aligné sur connectors/gemini-cli.ts
// après la migration 2026-06-24 (Google a déprécié `gemini` pour les comptes
// individuels). L'ancien défaut "gemini" cassait l'executor si GEMINI_CLI absent.
const GEMINI = process.env.GEMINI_CLI || "agy";
const EXEC_TIMEOUT_MS = Number(process.env.EXECUTOR_TIMEOUT_MS || 20 * 60_000);
const HOST_EXECUTOR_PROD_OVERRIDE = "BOBY_EXECUTOR_ALLOW_HOST_IN_PROD";

const now = (): string => new Date().toISOString();

export function isHostExecutorAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== "production" || env[HOST_EXECUTOR_PROD_OVERRIDE] === "1";
}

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

export function allowedRoots(): string[] {
  const fromEnv = parseRoots(process.env.EXECUTOR_ALLOWED_ROOTS);
  const fromSettings = parseRoots(getSetting("executor_allowed_roots"));
  return [...new Set([...fromEnv, ...fromSettings])];
}

// Vérification croisée automatique après exécution (activée par défaut).
export function autoVerifyEnabled(): boolean {
  const s = getSetting("auto_verify");
  return s === null ? true : s === "1";
}
export function setAutoVerify(on: boolean): void {
  setSetting("auto_verify", on ? "1" : "0");
}

export function addAllowedRoot(path: string): void {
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
  child: ChildProcess;
}
const activeRuns = new Map<string, ActiveRun>();

export function getActiveRunCount(): number {
  return activeRuns.size;
}

/**
 * Tue tous les runs actifs. Appelé sur SIGINT/SIGTERM/SIGHUP pour ne pas
 * laisser de processus orphelins après un arrêt du serveur (audit Codex v0.2.1).
 */
export function killAllActiveRuns(): void {
  for (const { child } of activeRuns.values()) {
    killTree(child.pid);
  }
}

export function cancelExecution(runId: string): { ok: boolean; error?: string } {
  const active = activeRuns.get(runId);
  if (!active) return { ok: false, error: "Aucune exécution active pour ce run." };
  killTree(active.child.pid);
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
  } else {
    cleanupSandboxWorktree(run.project_path, state.branch);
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

/**
 * Démarre l'exécution d'un work order approuvé. L'exécutant est celui
 * inscrit dans le work order approuvé (aucun override après approbation).
 */
export async function startExecution(
  workOrderId: string,
  emit: Emit,
): Promise<StartResult> {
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
      override: HOST_EXECUTOR_PROD_OVERRIDE,
    });
    return {
      ok: false,
      error:
        "Exécution directe sur l'hôte désactivée en production. Choisis " +
        "l'exécution « Sandbox » (worktree isolé, diff soumis à ton " +
        `approbation), ou définis ${HOST_EXECUTOR_PROD_OVERRIDE}=1 pour un ` +
        "override explicite.",
    };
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

  void execute(run, wo, emit, isolation); // asynchrone : les logs arrivent via emit
  return { ok: true, run };
}

async function execute(
  run: ExecutorRun,
  wo: WorkOrder,
  emit: Emit,
  isolation: "host" | "sandbox" = "host",
): Promise<void> {
  updateRun(run.id, { status: "running", started_at: now() });
  emit({ type: "executor.status", runId: run.id, status: "running", exitCode: null });

  const logLines: string[] = [];
  // Redaction AVANT diffusion WS et écriture JSONL — sorties d'agent
  // peuvent contenir des secrets d'env ou de fichiers lus.
  const emitLog = (stream: "stdout" | "stderr" | "sys", line: string): void => {
    const safe = redactText(line);
    emit({ type: "executor.log", runId: run.id, stream, line: safe });
    log("executor", { run: run.id, stream, line: safe });
    logLines.push(safe);
  };
  // Isolation sandbox : l'agent ne voit qu'un worktree jetable dérivé de HEAD.
  // Le worktree principal de Bibi n'est jamais touché — ni pendant le run, ni
  // si le run échoue, ni si le diff est refusé.
  let sandbox: SandboxBranch | null = null;
  let cwd = wo.project_path;
  if (isolation === "sandbox") {
    try {
      sandbox = createSandboxWorktree(wo.project_path, run.work_order_id);
      cwd = sandbox.worktreePath;
      updateRun(run.id, {
        sandbox_json: JSON.stringify({
          branch: sandbox, headSha: null, diff: "", truncated: false,
          stats: { additions: 0, deletions: 0, filesChanged: 0 },
          files: [], decidedAt: null, decision: null,
        } satisfies SandboxRunState),
      });
      emitLog("sys", `Sandbox : worktree isolé sur la branche ${sandbox.name}`);
    } catch (err) {
      emitLog("sys", `Sandbox impossible : ${String(err)}`);
      updateRun(run.id, { status: "error", finished_at: now() });
      emit({ type: "executor.status", runId: run.id, status: "error", exitCode: null });
      return;
    }
  }

  emitLog("sys", `Exécution via ${wo.executor} dans ${cwd}`);

  const prompt = buildExecutorPrompt(wo);
  const isClaude = wo.executor === "claude-code";
  const isGemini = wo.executor === "gemini";
  let cmd: string;
  let args: string[];
  let envProfile: typeof ENV_PROFILES.claude | typeof ENV_PROFILES.codex | typeof ENV_PROFILES.gemini;
  if (isClaude) {
    cmd = CLAUDE;
    args = ["-p", "--permission-mode", "acceptEdits", "--output-format", "stream-json", "--verbose"];
    envProfile = ENV_PROFILES.claude;
  } else if (isGemini) {
    cmd = GEMINI;
    // --approval-mode auto_edit : auto-approuve UNIQUEMENT les outils
    // d'édition (write/replace), pas le shell arbitraire. Équivalent
    // sémantique du --permission-mode acceptEdits de claude.
    // --skip-trust : autorise le CLI à opérer dans le cwd sans prompt
    // de trust (le cwd est déjà validé par l'allowlist isPathAllowed).
    // TERM=dumb / NO_COLOR / CI=1 dans l'env pour éviter les séquences
    // ANSI parasites (voir gemini-cli.ts pour la justification).
    args = ["--approval-mode", "auto_edit", "--skip-trust", "-o", "text", "-p", prompt];
    envProfile = ENV_PROFILES.gemini;
  } else {
    cmd = CODEX;
    // Prompt via STDIN (pas en argument positionnel) — fix audit F5 : un prompt
    // positionnel après les flags peut, selon le parseur, être interprété comme
    // un flag s'il commence par "--". `codex exec` sans positionnel lit stdin.
    // Claude fait déjà ça ; gemini passe par `-p <val>` (consommé, donc sûr).
    // `-C` DOIT valoir `cwd`, pas `wo.project_path` : ce flag redéfinit le
    // dossier de travail de codex et écrasait donc le worktree sandbox — en
    // isolation sandbox, l'agent écrivait droit dans le dépôt principal, avant
    // toute approbation (cross-review Codex, défaut critique).
    args = ["exec", "-c", `model=${CODEX_MODEL}`, "--sandbox", "workspace-write",
       "--skip-git-repo-check", "-C", cwd, "--color", "never"];
    envProfile = ENV_PROFILES.codex;
  }
  // codex lit aussi son prompt sur stdin (comme claude) → arg-injection éliminée.
  const promptViaStdin = isClaude || (!isClaude && !isGemini);

  // Env scoppé : claude voit ANTHROPIC_/CLAUDE_, codex voit OPENAI_/CODEX_,
  // gemini voit GEMINI_/GOOGLE_. Pas de fuite croisée entre fournisseurs.
  const execEnv = safeEnv(envProfile);
  if (isGemini) {
    // Désactive les séquences ANSI / warnings 256-color du CLI gemini.
    execEnv.TERM = "dumb";
    execEnv.NO_COLOR = "1";
    execEnv.CI = "1";
  }
  const spawnCommand = buildExecutorSpawnCommand(cmd, args);
  let child: ChildProcess;
  try {
    child = spawn(spawnCommand.cmd, spawnCommand.args, {
      cwd,
      env: execEnv,
      detached: true,
    });
  } catch (err) {
    emitLog("sys", `Échec du lancement : ${String(err)}`);
    updateRun(run.id, { status: "error", finished_at: now() });
    emit({ type: "executor.status", runId: run.id, status: "error", exitCode: null });
    return;
  }
  activeRuns.set(run.id, { run, child });
  if (spawnCommand.sleepProtected) {
    emitLog("sys", "Sleep protection active (caffeinate).");
  }

  // v0.2.0b : enregistrement d'une tentative + heartbeat toutes les 5s.
  // Un kill -9 du Node coupe le heartbeat → reconciliation au prochain boot.
  const attempt = insertRunAttempt(run.id, child.pid ?? 0);
  const heartbeat = setInterval(() => heartbeatRunAttempt(attempt.id), 5000);
  heartbeat.unref();

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    emitLog("sys", `Délai dépassé (${EXEC_TIMEOUT_MS} ms) — arrêt forcé.`);
    killTree(child.pid);
  }, EXEC_TIMEOUT_MS);

  const buffers = { stdout: "", stderr: "" };
  const pump = (stream: "stdout" | "stderr") => (data: Buffer): void => {
    buffers[stream] += data.toString();
    let nl: number;
    while ((nl = buffers[stream].indexOf("\n")) >= 0) {
      const raw = buffers[stream].slice(0, nl);
      buffers[stream] = buffers[stream].slice(nl + 1);
      const line = isClaude && stream === "stdout" ? formatClaudeLine(raw) : raw;
      if (line && line.trim()) emitLog(stream, line);
    }
  };
  child.stdout?.on("data", pump("stdout"));
  child.stderr?.on("data", pump("stderr"));
  if (promptViaStdin) child.stdin?.end(prompt);
  else child.stdin?.end();

  const code: number | null = await new Promise((res) => {
    child.on("error", (err) => {
      emitLog("sys", `Erreur processus : ${String(err)}`);
      res(null);
    });
    child.on("close", (c) => {
      for (const s of ["stdout", "stderr"] as const) {
        if (buffers[s].trim()) emitLog(s, buffers[s]);
      }
      res(c);
    });
  });

  clearTimeout(timer);
  clearInterval(heartbeat);
  activeRuns.delete(run.id);
  let status: "done" | "error" | "review" = !timedOut && code === 0 ? "done" : "error";

  // Capture du résultat sandbox AVANT de figer le statut : un run en échec peut
  // avoir produit un travail partiel qui mérite d'être vu. Rien n'est fusionné
  // ici — c'est Bibi qui tranche (cf `decideSandboxRun`).
  if (sandbox) {
    try {
      // `autoCommitWorktree` renvoie null quand il n'y a RIEN à committer —
      // ce qui arrive aussi quand l'agent a commité lui-même. Sans ce repli, on
      // stockait headSha=null, et `decideSandboxRun` passait alors
      // expectedHeadSha=undefined : la garde TOCTOU du merge sautait
      // silencieusement (cross-review Codex).
      const headSha =
        autoCommitWorktree(sandbox, `sandbox: ${wo.goal}`) ??
        captureHeadSha(sandbox.worktreePath);
      const { diff, truncated } = captureDiff(sandbox.worktreePath, sandbox.baseSha);
      const stats = captureDiffStats(sandbox.worktreePath, sandbox.baseSha);
      const files = listChangedFiles(sandbox.worktreePath, sandbox.baseSha);
      if (files.length === 0) {
        // Aucun changement : rien à réviser, et garder le worktree ne ferait
        // qu'accumuler des dossiers morts sous data/sandboxes/.
        cleanupSandboxWorktree(wo.project_path, sandbox);
        emitLog("sys", "Sandbox : aucun changement produit, worktree nettoyé.");
        updateRun(run.id, { sandbox_json: null });
      } else {
        status = "review";
        updateRun(run.id, {
          sandbox_json: JSON.stringify({
            branch: { ...sandbox, headSha },
            headSha, diff, truncated, stats, files,
            decidedAt: null, decision: null,
          } satisfies SandboxRunState),
        });
        emitLog(
          "sys",
          `Sandbox : ${stats.filesChanged} fichier(s), +${stats.additions}/-${stats.deletions} — ` +
            "en attente de ta décision (appliquer ou jeter).",
        );
      }
    } catch (err) {
      emitLog("sys", `Sandbox : capture du diff impossible — ${String(err)}`);
      status = "error";
    }
  }

  finishRunAttempt(attempt.id, status === "review" ? "done" : status, code);
  updateRun(run.id, { status, exit_code: code, finished_at: now() });
  emitLog("sys", `Terminé — code ${code}${timedOut ? " (timeout)" : ""}`);
  emit({ type: "executor.status", runId: run.id, status, exitCode: code });
  log("executor", { run: run.id, status, code });
  insertAuditEvent("executor.run.finish", "system", {
    runId: run.id,
    status,
    exitCode: code,
    timedOut,
  });

  // Vérification croisée : l'AUTRE agent relit le résultat (lecture seule).
  if (autoVerifyEnabled()) {
    try {
      await verifyRun(run, wo, logLines, emit);
    } catch (err) {
      emitLog("sys", `Vérification non aboutie : ${String(err)}`);
    }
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
    if (verifier === "claude") {
      const r = await runCli(CLAUDE, ["-p", "--output-format", "json"], {
        cwd: wo.project_path,
        input: prompt,
        timeoutMs: 240_000,
        env: safeEnv(ENV_PROFILES.claude),
      });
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
         wo.project_path, "--color", "never", "--json"],
        { input: prompt, timeoutMs: 240_000, env: safeEnv(ENV_PROFILES.codex) },
      );
      verdict = extractCodexAnswer(r.stdout);
    }
  } catch (err) {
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
