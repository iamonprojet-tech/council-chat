import { interruptPreviousBuilds, type ProjectBuildCoordinator } from "./projects/builds.ts";
// Serveur local boby : API REST + WebSocket temps réel.
// Écoute uniquement sur 127.0.0.1 — outil strictement local et personnel.
//
// Ce fichier est volontairement minimal : seulement le bootstrap process
// (env, auth token, reconciliation, MCP, web-push, intervals, signaux, listen).
// Toute la construction de l'app Fastify (routes, hooks, plugins) est dans
// `./app.ts` via `buildApp()`, ce qui permet de tester via `app.inject()`
// sans réseau.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

try {
  process.loadEnvFile();
} catch {
  /* pas de .env : valeurs par défaut */
}

import { buildApp } from "./app.ts";
import { ensureAuthToken } from "./auth.ts";
import {
  getSetting,
  insertAuditEvent,
  pruneAuthSessions,
  pruneClientCommands,
  reconcileOrphanWorkOrderConversations,
  reconcileRunningRunsAtBoot,
  reconcileStreamingMessagesAtBoot,
  reconcileStaleAttempts,
  verifyAuditChain,
} from "./db.ts";
import { getAuditKey, setAuditKeyResolver } from "./audit_key.ts";
import { getGatewayMasterKey } from "./mcp/gateway/credentials.ts";
import { reconcileProjectsAtBoot } from "./projects/lifecycle.ts";
import { dataPath } from "./data_root.ts";
import { reconcileEngineRunsAtBoot } from "./engine/store.ts";
import { resumeAwaitingPlanApprovalsAtBoot } from "./engine/plan_approval.ts";
import {
  awaitEngineExecutionDrain,
  cancelAllEngineExecutions,
  closeEngineAdmissions,
  getActiveEngineExecutionCount,
} from "./engine/runtime.ts";
import { closeAllFilesystemAdapters } from "./mcp/gateway/state.ts";
import { fermerTousLesNavigateurs } from "./navigateur/pont.ts";
import { reconcileRunningWorkflowsAtBoot } from "./workflows/store.ts";
import { reconcileRunningAgenticRunsAtBoot } from "./agentic/store.ts";
import { killAllCliTrees } from "./connectors/process.ts";
import { log } from "./logger.ts";
import {
  awaitActiveRunsDrain,
  closeExecutionAdmissions,
  getActiveRunCount,
  killAllActiveRuns,
  lireConfinement,
  seedAllowedRootsAtBoot,
} from "./executor.ts";
import { registerOnHalt } from "./autonomy/halt.ts";
import { startCliHooksBridge, stopCliHooksBridge } from "./cli_hooks/bridge.ts";
import { bootstrapMCPServers } from "./mcp/index.ts";
import { configureWebPush } from "./push/vapid.ts";
import { initTelegram, stopTelegram, type TelegramBootstrapResult } from "./telegram/index.ts";
import { setActiveRunCountProvider } from "./telegram/handlers.ts";
import { createPipeline, type PipelineHandle } from "./jobs/pipeline.ts";
import { reconcileJobsAtBoot } from "./jobs/boot.ts";
import { clearPendingApprovalKeyboards } from "./jobs/approval_reconcile.ts";
import { QUARANTINE_POLICY_PATH } from "./deploy/quarantine_policy.ts";
import {
  finalizeApprovedDeployReceipt,
  sendApprovalToTelegram,
  sendPatchApprovalToTelegram,
} from "./jobs/telegram-bridge.ts";
import { isDockerAvailable, isDockerRootless } from "./jobs/docker-sandbox.ts";
import { buildAgentForJob, buildClaudeAgentSandboxed, buildCodexAgentSandboxed } from "./jobs/agent-builder.ts";
import {
  awaitSandboxLifecycleDrain,
  beginSandboxLifecycleDrain,
  getSandboxLifecycleActiveCount,
  initializeSandboxLifecycleRuntime,
  markSandboxLifecycleAbsent,
  probeSandboxLifecycleResidues,
  sandboxAbsentRequested,
  setSandboxLifecycleTaintHandler,
  type SandboxResidueProbeResult,
} from "./jobs/sandbox_lifecycle.ts";
import { awaitShutdownQuiescence, awaitAllShutdownDrains } from "./security_shutdown.ts";
import { expireOldQuestions } from "./questions/store.ts";
import { reconcileMissionsAtBoot } from "./mission/index.ts";

// --- Filet de dernier recours : crashs non gérés -------------------------
// Avant ce filet, un seul rejet de promesse non géré ou une exception
// remontée tuait tout boby (chat + jobs + Telegram + pipeline) sans trace.
// On log de façon structurée, on trace dans l'audit (best-effort), puis on
// sort en code 1 : systemd `Restart=on-failure` relance proprement en ~5s.
let crashing = false;
let coordinatedShutdown: ((reason: string, exitCode: number) => Promise<void>) | null = null;
function handleFatal(type: "unhandledRejection" | "uncaughtException", err: unknown): void {
  if (crashing) return; // évite la double-sortie / récursion
  crashing = true;
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  log("error", { msg: `process.${type}`, error: message.slice(0, 500), stack: stack?.slice(0, 2000) });
  try {
    insertAuditEvent("process.crash", "system", { type, error: message.slice(0, 500) });
  } catch {
    /* l'audit peut être la source du crash — best-effort uniquement */
  }
  if (coordinatedShutdown) {
    void coordinatedShutdown(`fatal:${type}`, 1);
  } else {
    // Aucun runner ne peut exister avant l'initialisation du coordinateur.
    setTimeout(() => process.exit(1), 200).unref();
  }
}
process.on("unhandledRejection", (reason) => handleFatal("unhandledRejection", reason));
process.on("uncaughtException", (err) => handleFatal("uncaughtException", err));

// --- F7 (audit 2026-06-15) : kill-switch global → SIGKILL des runs en vol -----
// Poser autonomy.halt SIGKILL désormais aussi les process déjà spawné (pas
// seulement annulation coopérative au prochain checkpoint). Câblé ici (et pas
// dans halt.ts) pour garder halt.ts découplé d'executor.ts (zéro cycle).
registerOnHalt(killAllActiveRuns);

// --- Item 3 (audit Codex 6-juin) : chaîne d'audit HMAC-keyed -------------
// Injecte le resolver de sous-clé AVANT tout insertAuditEvent du boot (la
// dérivation HKDF reste lazy = 1er usage). En prod la master key vient de
// l'env (BOBY_GATEWAY_KEY) via getGatewayMasterKey (env-first).
setAuditKeyResolver(getGatewayMasterKey);
// Invariant FAIL-CLOSED : si la chaîne est en mode HMAC (hmac_active=1) mais que
// la sous-clé est indérivable, on REFUSE de démarrer — sinon insertAuditEvent
// throw en plein vol et la vérif ne peut pas garantir l'intégrité du segment HMAC.
if (getSetting("audit.chain.hmac_active") === "1" && !getAuditKey()) {
  log("error", { msg: "FATAL: audit chain HMAC actif mais clé audit indisponible — refus de démarrer" });
  process.exit(1);
}

// Enveloppe de confinement de l'executor — invariant FAIL-CLOSED en production.
// `executor_allowed_roots` est modifiable à chaud par une route ; sans enveloppe,
// une racine validée peut désigner n'importe quel dossier de la machine, et
// l'état sain du jour ne tient qu'à l'usage. `BOBY_ALLOWED_ROOTS_CONFINEMENT`
// vit dans Doppler, hors de portée de toute route. Absente ou entièrement
// invalide en production : on refuse de démarrer plutôt que de tourner sans la
// garantie qu'on croit avoir. Hors production, l'exiger ferait tomber toute la
// suite executor sans rien prouver de plus.
if (process.env.NODE_ENV === "production") {
  const confinement = lireConfinement();
  if (confinement.racines.length === 0) {
    log("error", {
      msg: "FATAL: BOBY_ALLOWED_ROOTS_CONFINEMENT absente ou invalide — refus de démarrer",
      refus: confinement.refus,
      remede: "Poser BOBY_ALLOWED_ROOTS_CONFINEMENT dans Doppler (sous-arbres absolus, séparés par « : »).",
    });
    process.exit(1);
  }
}

const PORT = Number(process.env.COUNCIL_PORT || 8787);

// Le verrou kernel + la réconciliation crash précèdent tout ingress, worker,
// MCP ou polling Telegram. Deux instances Boby ne peuvent donc jamais nettoyer
// mutuellement un run vivant sur le même daemon/répertoire de données.
const sandboxRequested = process.env.BOBY_ENABLE_SANDBOX === "1";
const sandboxProfile = process.env.BOBY_SANDBOX_PROFILE ?? "saas-test";
let sandboxActive = false;
const sandboxDockerBin = process.env.BOBY_EXECUTOR_DOCKER_BIN?.trim() || "docker";
// BOBY-AUDIT-0009 : ces trois racines DOIVENT être résolues exactement comme
// celles de `executor_cage.ts` et `docker-sandbox.ts`. Elles composent l'identité
// runtime du lifecycle sandbox, et la moindre divergence entre le calcul du boot
// et celui de l'exécution fait échouer tout run sur « identité runtime modifiée
// après initialisation ». Le motif `resolve("data", …)` (relatif au cwd, sans
// `process.cwd()` explicite) avait justement échappé au premier passage.
const SANDBOX_GW_KEY_DIR = process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() ||
  dataPath("sandbox-gw-tmp");
const SANDBOX_RESULT_DIR = process.env.BOBY_SANDBOX_RESULT_DIR?.trim() ||
  dataPath("sandbox-results");
const SANDBOX_RUNTIME_DIR = process.env.BOBY_SANDBOX_RUNTIME_DIR?.trim() ||
  dataPath("sandbox-runtime");

let stopAppForShutdown: () => Promise<unknown> = async () => {};
let stopTelegramForShutdown: () => Promise<unknown> = async () => {};
let stopPipelineForShutdown: () => Promise<unknown> = async () => {};
let shutdownPromise: Promise<void> | null = null;
let projectBuildsForShutdown: ProjectBuildCoordinator | undefined;

async function gracefulShutdown(sig: string, requestedExitCode?: number): Promise<void> {
  if (requestedExitCode === undefined) requestedExitCode = 0;
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    closeExecutionAdmissions();
    closeEngineAdmissions();
    const lifecycleDrain = beginSandboxLifecycleDrain();
    projectBuildsForShutdown?.closeAdmissions(lifecycleDrain.cancelActive);
    if (lifecycleDrain.cancelActive) {
      cancelAllEngineExecutions();
      try { killAllActiveRuns(); } catch { /* le drain sandbox reste autoritaire */ }
    }
    log("event", {
      msg: "shutdown",
      signal: sig,
      activeRuns: getActiveRunCount(),
      activeSandboxRuns: getSandboxLifecycleActiveCount(),
      cancelActive: lifecycleDrain.cancelActive,
      activeEngineRuns: getActiveEngineExecutionCount(),
      activeProjectBuilds: projectBuildsForShutdown?.activeCount ?? 0,
    });
    try {
      insertAuditEvent("system.shutdown", "system", { signal: sig });
    } catch {
      /* DB peut être verrouillée pendant le shutdown */
    }

    let exitCode = requestedExitCode;
    try {
      await awaitShutdownQuiescence({
        securityTaint: !lifecycleDrain.cancelActive,
        stopTasks: [
          stopAppForShutdown(),
          stopTelegramForShutdown(),
          stopPipelineForShutdown(),
          closeAllFilesystemAdapters(),
          fermerTousLesNavigateurs(),
          stopCliHooksBridge(),
        ],
        awaitSandboxDrain: awaitSandboxLifecycleDrain,
        awaitExecutorDrain: async () => {
          await awaitAllShutdownDrains([awaitActiveRunsDrain, awaitEngineExecutionDrain, async () => projectBuildsForShutdown?.drain()]);
        },
        activeSandboxCount: getSandboxLifecycleActiveCount,
        activeExecutorCount: () => getActiveRunCount() + getActiveEngineExecutionCount() + (projectBuildsForShutdown?.activeCount ?? 0),
        deadline: () => new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("deadline shutdown dépassée")), 30_000).unref();
        }),
      });
      const finalProbe = probeSandboxLifecycleResidues({
        dockerBin: sandboxDockerBin,
        journalRoot: SANDBOX_RUNTIME_DIR,
        keyRoot: SANDBOX_GW_KEY_DIR,
        resultRoot: SANDBOX_RESULT_DIR,
      });
      if (!finalProbe.clean) {
        exitCode = 1;
        log("error", { msg: "shutdown sandbox non prouvé", reason: finalProbe.reason });
      }
    } catch (error) {
      exitCode = 1;
      log("error", { msg: "shutdown incomplet", error: String(error) });
    }
    // Les IA en ligne de commande ne survivent pas à Boby ; tuées juste avant la sortie pour que leur échec
    // n'ait pas le temps d'être compté contre elles (disjoncteur, santé).
    killAllCliTrees();
    // Le flock est libéré atomiquement par la mort du processus.
    process.exit(exitCode);
  })();
  return shutdownPromise;
}

coordinatedShutdown = gracefulShutdown;

/**
 * Raison d'indisponibilité de la sandbox, par ordre de précision : réconciliation
 * du runtime, puis client Docker, puis le seul cas restant — un daemon joignable
 * mais non rootless, que ni l'un ni l'autre ne sait nommer.
 */
function sandboxUnavailableReason(
  probeReason: string | null | undefined,
  dockerReason: string | null | undefined,
  rootless: boolean,
): string | null {
  if (probeReason != null) return probeReason;
  if (dockerReason != null) return dockerReason;
  if (rootless) return null;
  return "daemon Docker non rootless";
}

/** Arrêt gracieux commun aux trois signaux ; Node passe le nom du signal. */
function handleShutdownSignal(signal: NodeJS.Signals): void {
  void gracefulShutdown(signal);
}

process.on("SIGINT", handleShutdownSignal);
process.on("SIGTERM", handleShutdownSignal);
process.on("SIGHUP", handleShutdownSignal);

setSandboxLifecycleTaintHandler(function handleSandboxTaint(event) {
  log("error", {
    msg: "transport Docker causalement inconnu — admissions fermées, drain puis arrêt code 1",
    run_id: event.runId,
    kind: event.kind,
    status: event.status,
    signal: event.signal,
    error: event.error,
  });
  try {
    insertAuditEvent("security.sandbox_transport_tainted", "system", {
      run_id: event.runId,
      kind: event.kind,
      status: event.status,
      signal: event.signal,
      error: event.error,
    });
  } catch {
    /* le journal lifecycle reste la preuve autoritaire */
  }
  void gracefulShutdown(`sandbox-taint:${event.kind}`, 1);
});

// Poste sans cage (daemon Docker dédié non exigé) : le serveur sert l'interface et la cage
// est déclarée absente au lieu d'un arrêt fatal ; tout ce qui l'exige est refusé (fail-closed).
// Ignoré dès que le daemon dédié est exigé (VPS) : là, une cage introuvable reste fatale.
let lifecycleProbe: SandboxResidueProbeResult;
if (sandboxAbsentRequested(process.env)) {
  markSandboxLifecycleAbsent();
  lifecycleProbe = { clean: false, reason: "poste sans cage (daemon Docker dédié non exigé)" };
  log("event", { msg: "cage absente sur ce poste : actions confinées refusées", reason: lifecycleProbe.reason });
} else {
  lifecycleProbe = await initializeSandboxLifecycleRuntime({
    dockerBin: sandboxDockerBin,
    journalRoot: SANDBOX_RUNTIME_DIR,
    keyRoot: SANDBOX_GW_KEY_DIR,
    resultRoot: SANDBOX_RESULT_DIR,
  });
}
if (!lifecycleProbe.clean) {
  log("error", { msg: "sandbox indisponible : réconciliation automatique non prouvée", reason: lifecycleProbe.reason });
  let degradedReason = lifecycleProbe.reason;
  if (degradedReason === undefined || degradedReason === null) degradedReason = "unknown";
  insertAuditEvent("security.sandbox_runtime_degraded", "system", { reason: degradedReason });
}

const { app, pruneRateBuckets, projectBuilds, broadcast } = await buildApp({ port: PORT });
projectBuildsForShutdown = projectBuilds;
interruptPreviousBuilds();
stopAppForShutdown = () => app.close();

// Spec 008 — pont hooks CLI → cockpit : un socket Unix 0600 sous <data>/cli-hooks,
// dormant tant que `cli_hooks.enabled` est OFF (aucun run enregistré → toute trame
// rejetée). Purge des dossiers run orphelins et des runs > 30 jours au passage.
try {
  await startCliHooksBridge(broadcast);
} catch (err) {
  log("error", { msg: "cli_hooks.bridge.start_failed", err: String(err).slice(0, 200) });
}

// --- Démarrage -----------------------------------------------------------
// 1. Token d'auth (créé une fois et stocké dans le Keychain ensuite).
const authBoot = ensureAuthToken();
if (authBoot.created) {
  // SÉCU (audit P0) : ne JAMAIS imprimer le token en clair. Sous systemd,
  // stdout → journald, donc le token resterait lisible via `journalctl`.
  // On indique seulement OÙ le récupérer de façon sûre (backend 0600).
  console.log("\n  ⚠️  Token d'authentification créé pour cette installation.");
  console.log("  Récupère-le (service council-chat / account auth-token) :");
  console.log("    • Linux : ~/.config/council-chat/secrets.json — clé \"council-chat:auth-token\" (0600)");
  console.log("    • macOS : security find-generic-password -a auth-token -s council-chat -w\n");
  insertAuditEvent("auth.bootstrap", "system", { created: true });
}

// 2. Reconciliation des runs interrompus par un crash/reboot.
const interrupted = reconcileRunningRunsAtBoot();
if (interrupted.length > 0) {
  log("event", { msg: "runs reconciliés", count: interrupted.length });
  for (const r of interrupted) {
    insertAuditEvent("executor.interrupted", "system", { runId: r.id });
  }
}
// « Confier un projet » : une mission en cours au redémarrage devient « interrompue », jamais en cours à vie.
const missionsInterrompues = reconcileMissionsAtBoot();
if (missionsInterrompues > 0) log("event", { msg: "missions interrompues", count: missionsInterrompues });
// v0.2.0b : tentatives orphelines (heartbeat manqué) → interrupted.
const staleAttempts = reconcileStaleAttempts();
if (staleAttempts.length > 0) {
  log("event", { msg: "attempts orphelines reconciliées", count: staleAttempts.length });
  for (const a of staleAttempts) {
    insertAuditEvent("executor.attempt.interrupted", "system", { attemptId: a.id, runId: a.run_id });
  }
}
// 2ter. Allowlist executor : amorce le dossier courant si elle est vide.
const seededRoots = seedAllowedRootsAtBoot();
if (seededRoots.length > 0) {
  log("event", { msg: "allowlist executor amorcée (elle était vide)", roots: seededRoots });
}

// P0 2026-08-20 — Réconciliation des jobs : compteurs d'avancement orphelins,
// approvals restées ouvertes sur un job gelé (rattrapage d'un crash entre
// l'écriture FROZEN et l'expiration), puis application de la politique de
// bascule qui acquitte les quarantaines ATTENDUES de cette release.
// Doit précéder `pipeline.start()` : sinon le pipeline pourrait re-quarantainer
// pendant que les acquittements ne sont pas encore posés.
const jobsBoot = reconcileJobsAtBoot({
  policyPath: resolve(process.cwd(), QUARANTINE_POLICY_PATH),
  nowIso: new Date().toISOString(),
  nowMs: Date.now(),
});
log("event", {
  msg: "jobs réconciliés au boot",
  advance_states_pruned: jobsBoot.advanceStatesPruned,
  approvals_expired: jobsBoot.approvalsExpired.length,
  quarantined: jobsBoot.quarantined,
  policy_release: jobsBoot.policy?.releaseId ?? null,
  policy_acked: jobsBoot.policy?.applied.length ?? 0,
  policy_revoked: jobsBoot.policy?.revoked.length ?? 0,
  policy_expired: jobsBoot.policy?.expired ?? null,
  policy_error: jobsBoot.policyError,
  approvals_examined: jobsBoot.approvals.examined,
  approvals_recovered: jobsBoot.approvals.applied.length,
  approvals_already_applied: jobsBoot.approvals.alreadyApplied.length,
  approvals_unresolved: jobsBoot.approvals.refused.length,
  degraded: jobsBoot.degraded,
});
if (jobsBoot.approvals.refused.length > 0) {
  // Une décision humaine enregistrée que le système ne peut pas appliquer ne
  // doit jamais rester silencieuse : elle est dite fort, à chaque démarrage,
  // jusqu'à ce qu'elle aboutisse ou soit annulée.
  log("error", {
    msg: "⚠️ décisions d'approval enregistrées et NON appliquées",
    unresolved: jobsBoot.approvals.refused,
  });
}
if (jobsBoot.degraded) {
  insertAuditEvent("jobs.boot_degraded", "system", {
    quarantined: jobsBoot.quarantined,
    policy_error: jobsBoot.policyError,
  });
}

// Workflows restés « running » : leur processus est mort, la garde
// anti-double-dispatch d'execute() les refuserait en no-op pour toujours.
// DOIT précéder reconcileProjectsAtBoot() : celle-ci laisse un projet en
// « building » tant que son workflow n'est pas dans un état terminal.
const workflowsInterrompus = reconcileRunningWorkflowsAtBoot();
if (workflowsInterrompus > 0) {
  log("event", {
    msg: `workflows interrompus par un redémarrage : ${workflowsInterrompus} clos en failed`,
  });
}

// Réponses « en train de répondre » et tâches autonomes « en cours » : leur processus est mort avec le serveur.
{
  const messages = reconcileStreamingMessagesAtBoot();
  const taches = reconcileRunningAgenticRunsAtBoot();
  if (messages + taches > 0) log("event", { msg: `interrompus par un redémarrage : ${messages} réponse(s), ${taches} tâche(s) autonome(s)` });
}

// PR-B v0.96 — Réconciliation projets building/review au boot.
reconcileProjectsAtBoot();
// Boby builder — réconcilie les engine_runs orphelins (crash inter-phase).
reconcileEngineRunsAtBoot();
// MISSION_RESUME_V1 / BOBY-AUDIT-0003 — une mission laissée en attente
// d'approbation survit désormais au redémarrage ; sa demande de confirmation
// est réémise si son TTL a expiré, sinon elle est décidable telle quelle.
{
  const reprise = resumeAwaitingPlanApprovalsAtBoot();
  if (reprise.scanned > 0 || reprise.alreadyDecided > 0) {
    log("event", {
      msg: `missions en attente d'approbation : ${reprise.scanned} reprise(s), ` +
        `${reprise.reissued} confirmation(s) réémise(s), ` +
        `${reprise.alreadyDecided} déjà décidée(s), ${reprise.failed} en échec`,
    });
  }
}
// Applique le `ON DELETE SET NULL` que SQLite n'a pas pu jouer sur des
// conversations supprimées hors contrainte : sans ça, la base garde des
// violations de FK dormantes qui font échouer tout foreign_key_check global.
const woRepares = reconcileOrphanWorkOrderConversations();
if (woRepares > 0) {
  log("event", {
    msg: `work_orders : ${woRepares} référence(s) de conversation morte(s) remise(s) à NULL`,
  });
}

// 2bis. 6.A.5 — Vérification d'intégrité de la chaîne d'audit AU BOOT (le moat
// "auditable" exige une vérif, pas juste un script manuel jamais lancé). Sur
// rupture détectée : alerte LOUD (log error) + attestation on-chain. On ne
// bloque pas le démarrage (le service doit rester dispo pour investiguer).
try {
  const chain = verifyAuditChain();
  if (chain.ok) {
    log("event", { msg: "audit chain OK", total: chain.total, hashed: chain.hashedOk, unhashed: chain.unhashed });
  } else {
    log("error", {
      msg: "⚠️ AUDIT CHAIN ROMPUE — intégrité non garantie",
      breaks: chain.breaks,
      firstBreak: chain.firstBreak,
      total: chain.total,
    });
  }
  insertAuditEvent("audit.chain.verified", "system", {
    ok: chain.ok,
    total: chain.total,
    hashedOk: chain.hashedOk,
    unhashed: chain.unhashed,
    breaks: chain.breaks,
    firstBreak: chain.firstBreak,
  });
} catch (err) {
  log("error", { msg: "audit chain verification failed", err: String(err) });
}

// 3. MCP runtime : bootstrap des serveurs (handlers déjà branchés dans buildApp).
bootstrapMCPServers();

// 4. Initialise web-push avec les clés VAPID (lues depuis Keychain).
// Idempotent : génère la paire la première fois, la réutilise ensuite.
try {
  configureWebPush();
} catch (err) {
  log("event", { msg: "VAPID init failed (push notifications désactivées)", err: String(err) });
}

// 4a-bis. PR-MEM-V2 — Mémoire massive : indexation initiale + cron horaire.
// Best-effort, ne bloque jamais le boot. Désactivable via BOBY_MEMORY_V2_BOOT_INDEX=0.
if (process.env.BOBY_MEMORY_V2_BOOT_INDEX !== "0") {
  void (async () => {
    try {
      const { runFullIndex, startHourlyReindex, lastRun } = await import(
        "./memory_v2/indexer.ts"
      );
      if (!lastRun()) {
        const stats = await runFullIndex();
        log("event", {
          msg: "memory_v2 boot index",
          indexed: stats.indexed,
          by_source: stats.by_source,
          duration_ms: stats.duration_ms,
        });
      }
      startHourlyReindex();
    } catch (err) {
      log("event", { msg: "memory_v2 boot index failed", err: String(err) });
    }
  })();
}

// 4b. Telegram bot (canal de pilotage mobile principal). Si pas de token
// dans l'env, le module reste silencieux — boby continue à tourner normalement.
setActiveRunCountProvider(getActiveRunCount);
let telegramHandle: TelegramBootstrapResult = { enabled: false };
try {
  telegramHandle = await initTelegram();
  // Claviers inline restés vivants sur des décisions déjà appliquées : le
  // retrait est un appel réseau, il a donc pu échouer au moment du clic. On le
  // rattrape ici — Telegram est prêt, et le pipeline n'a pas encore démarré.
  try {
    const keyboards = await clearPendingApprovalKeyboards();
    if (keyboards.examined > 0) {
      log("event", {
        msg: "claviers d'approval rattrapés",
        examined: keyboards.examined,
        cleared: keyboards.cleared.length,
        pending: keyboards.pending.length,
      });
    }
  } catch (err) {
    log("event", { msg: "rattrapage des claviers d'approval échoué", err: String(err) });
  }
  if (telegramHandle.enabled) {
    log("event", {
      msg: "telegram bot actif",
      bot_username: telegramHandle.botUsername ?? null,
    });
  } else {
    log("event", { msg: "telegram bot inactif", reason: telegramHandle.reason });
  }
} catch (err) {
  log("event", { msg: "telegram init failed", err: String(err) });
}
stopTelegramForShutdown = () => {
  if (telegramHandle.enabled) return stopTelegram(telegramHandle);
  return Promise.resolve();
};

// 4c. Pipeline orchestrator boby v3 — chaîne queue → worktree → runner.
// Toujours actif ; si Telegram est inactif (pas de token), le hook
// onAwaitingApproval no-op gracieusement et les jobs restent en
// AWAITING_APPROVAL en attendant un humain.
//
// ⚠️ S1 = agent STUB : crée juste un fichier boby-task.md dans le
// worktree avec l'intent. Aucune exécution d'agent IA. Pour activer
// un vrai agent (claude/codex/agy), il faut une sandbox (S2). C'est
// gardé en stub pour éviter arbitrary code exec via prompts Telegram.
//
// T#S2 : si BOBY_ENABLE_SANDBOX=1 et Docker dispo, l'agent runner peut
// désormais exécuter une commande agent DANS un container isolé (cf
// `./jobs/docker-sandbox.ts`). Le toggle reste OFF par défaut tant que
// les images saas-test / asset-render / hostile-cyber ne sont pas
// build sur le VPS — sinon le runner échouerait silencieusement à
// chaque job. Le câblage effectif dans le pipeline (override de
// agentBuilder pour wrapper la commande dans docker-sandbox) sera fait
// dans un commit suivant une fois l'image build et testée bout-en-bout
// sur le VPS. TODO(2026-05-22) : ajouter `sandboxEnabled` au pipeline
// + bridge agentBuilder → runInSandbox quand le toggle est ON.
// Fix P1 (audit codex 22-mai) : avant, si BOBY_ENABLE_SANDBOX=1 mais
// Docker indispo, le log disait "retour au stub direct", MAIS le pipeline
// continuait d'utiliser buildAgentForJob() qui peut renvoyer claude/codex
// (selon BOBY_AGENT) — donc l'agent réel tournait sur l'host sans aucune
// sandbox. Faux sentiment de sécurité.
//
// Maintenant : si BOBY_ENABLE_SANDBOX=1 + Docker indispo, on FORCE
// BOBY_AGENT=stub (fail closed). Pour Bibi qui voulait sandbox + claude :
// il verra explicitement le warning et saura qu'il faut installer Docker
// avant de réactiver claude/codex en prod.
if (sandboxRequested) {
  const dockerStatus = isDockerAvailable({ noSudo: true, dockerBin: sandboxDockerBin });
  const rootless = dockerStatus.available && isDockerRootless({ dockerBin: sandboxDockerBin });
  if (!dockerStatus.available || !rootless || !lifecycleProbe.clean) {
    const previousAgent = process.env.BOBY_AGENT;
    if (previousAgent && previousAgent.toLowerCase() !== "stub") {
      // Fail closed : force stub. Sinon claude/codex tournerait sur l'host
      // alors que l'opérateur a explicitement demandé une sandbox.
      process.env.BOBY_AGENT = "stub";
      log("event", {
        msg: "⚠️ SECURITY : BOBY_ENABLE_SANDBOX=1 + Docker indispo — BOBY_AGENT forcé à 'stub' (fail closed)",
        previous_agent: previousAgent,
        reason: sandboxUnavailableReason(lifecycleProbe.reason, dockerStatus.reason, rootless),
      });
    } else {
      log("event", {
        msg: "BOBY_ENABLE_SANDBOX=1 demandé mais Docker indispo — stub déjà actif, OK",
        reason: sandboxUnavailableReason(lifecycleProbe.reason, dockerStatus.reason, rootless),
      });
    }
  } else {
    sandboxActive = true;
    log("event", {
      msg: "cage Docker rootless activée pour l'agent runner",
      profile: sandboxProfile,
      docker_bin: sandboxDockerBin,
    });
  }
}

// SÉCU (audit P0-2) : AGENTS.md §2 interdit --dangerously-skip-permissions /
// --dangerously-bypass HORS sandbox. Le fail-closed ci-dessus ne couvre que le
// cas `BOBY_ENABLE_SANDBOX=1 + Docker indispo`. Si la sandbox n'est PAS demandée
// (défaut) mais que `BOBY_AGENT=claude|codex`, l'agent dangereux tournerait sur
// l'hôte sans aucun confinement. On force `stub`; aucun override production
// ne peut réactiver ce chemin.
if (!sandboxActive) {
  const resolvedAgent = (process.env.BOBY_AGENT ?? "").toLowerCase();
  const isDangerousAgent = resolvedAgent === "claude" || resolvedAgent === "codex";
  if (isDangerousAgent) {
    process.env.BOBY_AGENT = "stub";
    log("event", {
      msg: "⚠️ SECURITY : agent hôte refusé — cage rootless obligatoire, BOBY_AGENT forcé à 'stub' inerte",
      requested_agent: resolvedAgent,
    });
    insertAuditEvent("security.unsandboxed_agent_blocked", "system", { requested_agent: resolvedAgent });
  }
}

// P0 brique 4 — egress souverain. Le probe boot ci-dessus ne supprime jamais
// un résidu sans identité persistante : il ferme le runtime et exige une
// réconciliation opérateur explicite.

let pipeline: PipelineHandle | null = null;
try {
  pipeline = createPipeline({
    autoApprove: false, // décision humaine via Telegram obligatoire
    onAwaitingApproval: sendApprovalToTelegram,
    onPatchReady: sendPatchApprovalToTelegram,
    onApprovedDeploy: finalizeApprovedDeployReceipt,
    agentBuilder: (job) => {
      if (!sandboxActive && process.env.NODE_ENV === "production") {
        // La file reste inspectable, mais aucun agent/stub n'est lancé sur
        // l'hôte. Le job demeure WORKTREE_READY jusqu'au retour de la cage.
        return null;
      }
      // Sélection via env : BOBY_AGENT=claude → vrai claude CLI, sinon stub.
      // Cf src/server/jobs/agent-builder.ts pour les détails.
      const inner = buildAgentForJob(job);
      if (!sandboxActive) return inner;

      // P0 brique 4 — EGRESS SOUVERAIN (gated OFF par défaut : BOBY_SANDBOX_EGRESS_GATEWAY=1).
      // Si activé + BOBY_AGENT=claude + clé API dispo : la cage tourne sur l'image
      // claude bakée et joint Anthropic UNIQUEMENT via le gateway (vraie clé hors
      // cage), prompt en stdin. Ne PAS réutiliser safeAgentEnv (audit Codex P2) :
      // l'env cage est minimal (docker-sandbox.ts strippe ANTHROPIC_* + injecte le token factice).
      const gatewayOn = process.env.BOBY_SANDBOX_EGRESS_GATEWAY === "1";
      const isClaude = (process.env.BOBY_AGENT ?? "").toLowerCase() === "claude";
      const realKey = process.env.ANTHROPIC_API_KEY;
      if (gatewayOn && isClaude && realKey) {
        return {
          ...buildClaudeAgentSandboxed(job),
          sandbox: {
            imageTag: process.env.BOBY_SANDBOX_AGENT_IMAGE ?? "boby/sandbox-agent-claude:v1",
            noSudo: true,
            dockerBin: sandboxDockerBin,
            user: process.env.BOBY_SANDBOX_USER ?? "rootless",
            egressGateway: {
              apiKey: realKey,
              keyDir: SANDBOX_GW_KEY_DIR,
              maxRequests: Number(process.env.BOBY_SANDBOX_GW_MAX_REQUESTS || 200),
            },
          },
        };
      }
      // Sibling codex (2e agent sandboxé) : BOBY_AGENT=codex + clé API OpenAI dispo.
      // La cage tourne l'image codex bakée et joint OpenAI UNIQUEMENT via le gateway
      // (provider:"openai" → Authorization: Bearer vers api.openai.com ; vraie clé hors
      // cage, prompt en stdin). Fail-closed comme claude : sans realKeyCodex, la branche
      // ne fire pas → on retombe sur le runner sandboxé générique.
      const isCodex = (process.env.BOBY_AGENT ?? "").toLowerCase() === "codex";
      const realKeyCodex = process.env.OPENAI_API_KEY;
      if (gatewayOn && isCodex && realKeyCodex) {
        return {
          ...buildCodexAgentSandboxed(job),
          sandbox: {
            imageTag: process.env.BOBY_SANDBOX_AGENT_CODEX_IMAGE ?? "boby/sandbox-agent-codex:v1",
            noSudo: true,
            dockerBin: sandboxDockerBin,
            user: process.env.BOBY_SANDBOX_USER ?? "rootless",
            egressGateway: {
              apiKey: realKeyCodex,
              keyDir: SANDBOX_GW_KEY_DIR,
              maxRequests: Number(process.env.BOBY_SANDBOX_GW_MAX_REQUESTS || 200),
              provider: "openai",
            },
          },
        };
      }
      // Sandbox active : on indique au runner qu'il doit exécuter la
      // commande DANS un container via `runInSandbox` (network=none,
      // cap-drop ALL, cidfile cleanup au timeout, etc.). Le runner se
      // charge de tout le câblage Docker — on lui passe juste le profil
      // et le toggle sudo (audit Codex P2 : on passe PAS par
      // wrapAgentForSandbox qui by-passait le cidfile cleanup).
      return {
        ...inner,
        sandbox: {
          profile: sandboxProfile as "saas-test" | "asset-render" | "hostile-cyber",
          // Laissons isDockerAvailable choisir entre direct et sudo
          // (noSudo:false). Le check au démarrage a déjà capturé useSudo
          // mais on re-détecte au moment du run au cas où la config bouge.
          noSudo: true,
          dockerBin: sandboxDockerBin,
          // --user du container. Défaut undefined → "auto" (owner worktree,
          // correct en Docker rootful). En Docker ROOTLESS (cas du VPS actuel),
          // mettre BOBY_SANDBOX_USER=rootless (→ "0:0") sinon /workspace est
          // non-écrivable (mapping userns). Prouvé live le 12-juin.
          user: process.env.BOBY_SANDBOX_USER ?? "rootless",
        },
      };
    },
  });
  // La poignée vient d'être créée dans ce bloc : la capturer évite une garde
  // de nullité que le flux ne peut jamais franchir.
  const startedPipeline = pipeline;
  stopPipelineForShutdown = () => startedPipeline.stop();
  startedPipeline.start();
  log("event", {
    msg: "boby pipeline démarré",
    agent_mode: process.env.BOBY_AGENT ?? "stub",
    sandbox_active: sandboxActive,
    sandbox_profile: sandboxActive ? sandboxProfile : null,
  });
} catch (err) {
  log("event", { msg: "pipeline init failed", err: String(err) });
}

// 5. Nettoyage périodique des sessions et idempotency-keys expirées.
setInterval(() => {
  try {
    pruneAuthSessions();
    pruneClientCommands();
    pruneRateBuckets();
    // v0.2.0b : tentatives sans heartbeat depuis 60s → interrompues.
    reconcileStaleAttempts();
    // Spec 006 : questions à l'humain sans réponse depuis 72 h → expirées.
    expireOldQuestions();
  } catch {
    /* silencieux */
  }
}, 5 * 60_000).unref();

await app.listen({ port: PORT, host: "127.0.0.1" });
log("event", { msg: "backend prêt", port: PORT });

// PR-HEALTH-MONITOR v0.89.3 — start après le bind pour ne pas allonger le boot
// si un connector a un healthCheck() lent (timeout 10s par check).
try {
  const { startHealthMonitor } = await import("./health/monitor.ts");
  startHealthMonitor();
} catch (err) {
  log("event", { msg: "health.monitor.bootstrap.failed", err: String(err).slice(0, 200) });
}

// Les serveurs d'outils ajoutés par l'utilisateur sont revérifiés avant leur échéance de 24 h.
try {
  const { startExternalKeepAlive } = await import("./mcp/external/keep_alive.ts");
  startExternalKeepAlive();
} catch (err) {
  log("event", { msg: "mcp.external.keep_alive.bootstrap.failed", err: String(err).slice(0, 200) });
}

// Test réel et borné de chaque IA (état « répond » / « ne répond pas »), pas seulement « CLI présent ».
try {
  const { startConnectorProbes } = await import("./connectors/periodic_probe.ts");
  startConnectorProbes();
} catch (err) {
  log("event", { msg: "connector.probe.bootstrap.failed", err: String(err).slice(0, 200) });
}

// Ancrage WORM de la tête de chaîne d'audit (suite 11) — GATED OFF par défaut :
// ne démarre RIEN tant que WORM_R2_ENABLED + les creds R2_* (Doppler) sont absents
// ET qu'une R2 bucket-lock rule n'est pas posée. Aucun effet/réseau aujourd'hui.
try {
  const { maybeStartWormAnchor } = await import("./audit_worm_wire.ts");
  maybeStartWormAnchor((msg) => log("event", { msg: `audit.worm.${msg}` }));
} catch (err) {
  log("event", { msg: "audit.worm.bootstrap.failed", err: String(err).slice(0, 200) });
}

// Spec 025 : courtier d'effets — GATED OFF (`broker.enabled`) : sans la gate, rien n'est chargé ni démarré.
try {
  const { bootBroker } = await import("./broker/boot.ts");
  await bootBroker((msg, err) => log("event", { msg, err: String(err).slice(0, 200) }));
} catch (err) {
  log("event", { msg: "broker.boot.failed", err: String(err).slice(0, 200) });
}

const distWeb = resolve(process.cwd(), "dist/web");
console.log(`\n  boby — backend : http://127.0.0.1:${PORT}`);
console.log(
  existsSync(distWeb)
    ? `  UI : http://127.0.0.1:${PORT}\n`
    : `  UI (dev) : lance \`npm run dev\` puis ouvre http://localhost:5173\n`,
);
