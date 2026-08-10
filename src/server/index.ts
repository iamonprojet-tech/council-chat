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
  reconcileStaleAttempts,
  verifyAuditChain,
} from "./db.ts";
import { getAuditKey, setAuditKeyResolver } from "./audit_key.ts";
import { getGatewayMasterKey } from "./mcp/gateway/credentials.ts";
import { reconcileProjectsAtBoot } from "./projects/lifecycle.ts";
import { reconcileEngineRunsAtBoot } from "./engine/store.ts";
import { log } from "./logger.ts";
import { getActiveRunCount, killAllActiveRuns, seedAllowedRootsAtBoot } from "./executor.ts";
import { registerOnHalt } from "./autonomy/halt.ts";
import { bootstrapMCPServers } from "./mcp/index.ts";
import { configureWebPush } from "./push/vapid.ts";
import { initTelegram, stopTelegram, type TelegramBootstrapResult } from "./telegram/index.ts";
import { setActiveRunCountProvider } from "./telegram/handlers.ts";
import { createPipeline, type PipelineHandle } from "./jobs/pipeline.ts";
import { sendApprovalToTelegram, sendPatchApprovalToTelegram } from "./jobs/telegram-bridge.ts";
import { isDockerAvailable } from "./jobs/docker-sandbox.ts";
import { buildAgentForJob, buildClaudeAgentSandboxed, buildCodexAgentSandboxed } from "./jobs/agent-builder.ts";
import { gcAllGatewayOrphans, gcOrphanKeyDirs } from "./jobs/sandbox_gateway.ts";

// --- Filet de dernier recours : crashs non gérés -------------------------
// Avant ce filet, un seul rejet de promesse non géré ou une exception
// remontée tuait tout boby (chat + jobs + Telegram + pipeline) sans trace.
// On log de façon structurée, on trace dans l'audit (best-effort), puis on
// sort en code 1 : systemd `Restart=on-failure` relance proprement en ~5s.
let crashing = false;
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
  setTimeout(() => process.exit(1), 200).unref();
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

const PORT = Number(process.env.COUNCIL_PORT || 8787);

const { app, pruneRateBuckets } = await buildApp({ port: PORT });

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

// PR-B v0.96 — Réconciliation projets building/review au boot.
reconcileProjectsAtBoot();
// Boby builder — réconcilie les engine_runs orphelins (crash inter-phase).
reconcileEngineRunsAtBoot();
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
const sandboxRequested = process.env.BOBY_ENABLE_SANDBOX === "1";
const sandboxProfile = process.env.BOBY_SANDBOX_PROFILE ?? "saas-test";
let sandboxActive = false;
let sandboxUseSudo = false;
if (sandboxRequested) {
  const dockerStatus = isDockerAvailable({ noSudo: false });
  if (!dockerStatus.available) {
    const previousAgent = process.env.BOBY_AGENT;
    if (previousAgent && previousAgent.toLowerCase() !== "stub") {
      // Fail closed : force stub. Sinon claude/codex tournerait sur l'host
      // alors que l'opérateur a explicitement demandé une sandbox.
      process.env.BOBY_AGENT = "stub";
      log("event", {
        msg: "⚠️ SECURITY : BOBY_ENABLE_SANDBOX=1 + Docker indispo — BOBY_AGENT forcé à 'stub' (fail closed)",
        previous_agent: previousAgent,
        reason: dockerStatus.reason ?? null,
      });
    } else {
      log("event", {
        msg: "BOBY_ENABLE_SANDBOX=1 demandé mais Docker indispo — stub déjà actif, OK",
        reason: dockerStatus.reason ?? null,
      });
    }
  } else {
    sandboxActive = true;
    sandboxUseSudo = dockerStatus.useSudo;
    log("event", {
      msg: "sandbox Docker activée pour l'agent runner",
      profile: sandboxProfile,
      use_sudo: sandboxUseSudo,
    });
  }
}

// SÉCU (audit P0-2) : AGENTS.md §2 interdit --dangerously-skip-permissions /
// --dangerously-bypass HORS sandbox. Le fail-closed ci-dessus ne couvre que le
// cas `BOBY_ENABLE_SANDBOX=1 + Docker indispo`. Si la sandbox n'est PAS demandée
// (défaut) mais que `BOBY_AGENT=claude|codex`, l'agent dangereux tournerait sur
// l'hôte sans aucun confinement. On force `stub` sauf override EXPLICITE de Bibi.
if (!sandboxActive) {
  const resolvedAgent = (process.env.BOBY_AGENT ?? "").toLowerCase();
  const isDangerousAgent = resolvedAgent === "claude" || resolvedAgent === "codex";
  const explicitOverride = process.env.BOBY_ALLOW_UNSANDBOXED_AGENT === "1";
  if (isDangerousAgent && !explicitOverride) {
    process.env.BOBY_AGENT = "stub";
    log("event", {
      msg: "⚠️ SECURITY : agent dangereux (--dangerously-*) hors sandbox refusé — BOBY_AGENT forcé à 'stub' (fail closed). Override assumé : BOBY_ALLOW_UNSANDBOXED_AGENT=1",
      requested_agent: resolvedAgent,
    });
    insertAuditEvent("security.unsandboxed_agent_blocked", "system", { requested_agent: resolvedAgent });
  } else if (isDangerousAgent && explicitOverride) {
    log("event", {
      msg: "⚠️ SECURITY : agent dangereux hors sandbox AUTORISÉ via override explicite BOBY_ALLOW_UNSANDBOXED_AGENT=1",
      requested_agent: resolvedAgent,
    });
    insertAuditEvent("security.unsandboxed_agent_allowed", "system", { requested_agent: resolvedAgent });
  }
}

// P0 brique 4 — egress souverain. Dossier daemon-visible (ReadWritePath du service)
// pour les fichiers-clé éphémères du gateway (PrivateTmp=yes → pas /tmp).
const SANDBOX_GW_KEY_DIR = resolve("data", "sandbox-gw-tmp");
// Boot-GC : récupère les ressources gateway + fichiers-clé orphelins (crash dur).
try { gcAllGatewayOrphans(); gcOrphanKeyDirs(SANDBOX_GW_KEY_DIR); } catch { /* best-effort */ }

let pipeline: PipelineHandle | null = null;
try {
  pipeline = createPipeline({
    autoApprove: false, // décision humaine via Telegram obligatoire
    onAwaitingApproval: sendApprovalToTelegram,
    onPatchReady: sendPatchApprovalToTelegram,
    agentBuilder: (job) => {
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
            noSudo: false,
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
            noSudo: false,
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
          noSudo: false,
          // --user du container. Défaut undefined → "auto" (owner worktree,
          // correct en Docker rootful). En Docker ROOTLESS (cas du VPS actuel),
          // mettre BOBY_SANDBOX_USER=rootless (→ "0:0") sinon /workspace est
          // non-écrivable (mapping userns). Prouvé live le 12-juin.
          user: process.env.BOBY_SANDBOX_USER,
        },
      };
    },
  });
  pipeline.start();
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
  } catch {
    /* silencieux */
  }
}, 5 * 60_000).unref();

// 6. Shutdown propre : tue les runs actifs avant de sortir (audit Codex v0.2.1).
let shuttingDown = false;
function gracefulShutdown(sig: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log("event", { msg: "shutdown", signal: sig, activeRuns: getActiveRunCount() });
  try {
    insertAuditEvent("system.shutdown", "system", { signal: sig });
  } catch {
    /* DB peut être verrouillée pendant le shutdown */
  }
  try {
    killAllActiveRuns();
  } catch {
    /* best-effort */
  }
  // Stop propre du poller Telegram (sinon l'event loop reste ouvert
  // sur le long-polling et le process ne sort jamais).
  if (telegramHandle.enabled) {
    stopTelegram(telegramHandle).catch(() => undefined);
  }
  // Stop propre du pipeline orchestrator (attend la fin du tick courant).
  if (pipeline) {
    pipeline.stop().catch(() => undefined);
  }
  // Laisse 500 ms au killTree pour se propager.
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGHUP", () => gracefulShutdown("SIGHUP"));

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

// Ancrage WORM de la tête de chaîne d'audit (suite 11) — GATED OFF par défaut :
// ne démarre RIEN tant que WORM_R2_ENABLED + les creds R2_* (Doppler) sont absents
// ET qu'une R2 bucket-lock rule n'est pas posée. Aucun effet/réseau aujourd'hui.
try {
  const { maybeStartWormAnchor } = await import("./audit_worm_wire.ts");
  maybeStartWormAnchor((msg) => log("event", { msg: `audit.worm.${msg}` }));
} catch (err) {
  log("event", { msg: "audit.worm.bootstrap.failed", err: String(err).slice(0, 200) });
}

const distWeb = resolve(process.cwd(), "dist/web");
console.log(`\n  boby — backend : http://127.0.0.1:${PORT}`);
console.log(
  existsSync(distWeb)
    ? `  UI : http://127.0.0.1:${PORT}\n`
    : `  UI (dev) : lance \`npm run dev\` puis ouvre http://localhost:5173\n`,
);
