// Serveur boby : API REST + WebSocket temps réel.
// Écoute sur 127.0.0.1 par défaut ; l'accès mobile se fait explicitement via
// COUNCIL_HOST=0.0.0.0 ou un proxy de confiance (Tailscale Serve, etc.).

// Audit Codex P0 : umask 077 AVANT tout autre import qui crée des fichiers.
// Garantit que tout fichier créé par le process (DB, logs, attachments…)
// naît avec des perms strictes (0600 / 0700) — pas lisible par les autres
// comptes locaux. Idempotent et harmless si déjà set.
process.umask(0o077);

import { chmodSync, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, resolve, sep } from "node:path";
import Fastify, { type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import type { WebSocket } from "ws";

import { createHash } from "node:crypto";
import {
  archiveProject,
  completeClientCommand,
  conversationsForProject,
  createAuthSession,
  createConversation,
  createProject,
  decideWorkOrder,
  getAuthSession,
  getConversation,
  getProject,
  getWorkOrder,
  insertAuditEvent,
  insertAttachment,
  getAttachment,
  listAttachmentsForConversation,
  listAttachmentsForMessage,
  bindAttachmentsToMessage,
  deleteAttachment,
  listActiveRuns,
  listAuditEvents,
  listConversations,
  listConversationsWithPreview,
  listMessages,
  listPendingWorkOrders,
  listProjects,
  renameConversation,
  deleteConversation,
  dashboardStats,
  pruneAuthSessions,
  pruneClientCommands,
  reconcileRunningRunsAtBoot,
  reconcileStaleAttempts,
  reserveClientCommand,
  revokeAuthSession,
  setContextPath,
  updateProject,
} from "./db.ts";
import {
  ATTACHMENT_MAX_BYTES,
  TEXT_EXCERPT_LIMIT,
  deleteStoredFile,
  detectKind,
  extractPdfText,
  readAttachmentBuffer,
  readTextFile,
  storeBuffer,
} from "./attachments.ts";
import { ensureAuthToken, verifyAuthToken } from "./auth.ts";
import { log } from "./logger.ts";
import {
  allConnectorInfo,
  clearCooldown,
  connectorInfo,
  getConnector,
  setKilled,
  setTier2Enabled,
  tier2Enabled,
} from "./connectors/registry.ts";
import { runTurn } from "./orchestrator.ts";
import { generateWorkOrder } from "./workorder.ts";
import {
  addAllowedRoot,
  allowedRoots,
  autoVerifyEnabled,
  cancelExecution,
  getActiveRunCount,
  killAllActiveRuns,
  setAutoVerify,
  startExecution,
} from "./executor.ts";
import { cliAvailable } from "./connectors/process.ts";
import type { SendCommand, StopCommand, ServerEvent, ClientCommand } from "./protocol.ts";

try {
  process.loadEnvFile();
} catch {
  /* pas de .env : valeurs par défaut */
}

const PORT = Number(process.env.COUNCIL_PORT || 8787);

// Origines autorisées : seule l'UI locale peut parler au backend. Bloque
// une page web tierce qui tenterait d'atteindre 127.0.0.1 (audit Codex).
//
// BOBY_EXTRA_ORIGINS (env var) — liste comma-separated d'origins
// supplémentaires acceptées. Utile pour exposer boby via Tailscale Serve
// (URL https://<mac>.<tailnet>.ts.net) ou tout autre proxy de confiance.
// Exemple : BOBY_EXTRA_ORIGINS=https://mac.tail34b53c.ts.net
const EXTRA_ORIGINS = (process.env.BOBY_EXTRA_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s.length > 0);
const ALLOWED_ORIGINS = new Set([
  `http://localhost:5173`,
  `http://127.0.0.1:5173`,
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  ...EXTRA_ORIGINS,
]);
function originAllowed(origin: string | undefined, requestHost?: string): boolean {
  // Pas d'Origin = appel non-navigateur (curl, tests) → toléré en local.
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;

  // Mobile / PWA / Tailscale : si l'UI est servie par ce backend sous
  // http(s)://<host>:<port>, l'Origin navigateur doit correspondre au Host
  // de la requête. On garde donc la protection anti-origin tierce sans
  // exiger de pré-déclarer chaque IP LAN/Tailscale dans BOBY_EXTRA_ORIGINS.
  if (requestHost) {
    try {
      const u = new URL(origin);
      const protoOk = u.protocol === "http:" || u.protocol === "https:";
      if (protoOk && u.host.toLowerCase() === requestHost.toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

const HOST = process.env.COUNCIL_HOST || "127.0.0.1";

function isRemoteBind(host: string): boolean {
  return !["127.0.0.1", "localhost", "::1"].includes(host);
}

function isTailscaleIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function mobileAccessInfo(): {
  bindHost: string;
  remoteEnabled: boolean;
  publicUrl: string | null;
  urls: Array<{ label: string; url: string; kind: "public" | "tailscale" | "lan" | "other" }>;
} {
  const urls: Array<{ label: string; url: string; kind: "public" | "tailscale" | "lan" | "other" }> = [];
  const seen = new Set<string>();
  const add = (
    label: string,
    url: string,
    kind: "public" | "tailscale" | "lan" | "other",
  ): void => {
    const clean = url.replace(/\/+$/, "");
    if (seen.has(clean)) return;
    seen.add(clean);
    urls.push({ label, url: clean, kind });
  };

  const publicUrl = (process.env.BOBY_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (publicUrl) add("URL publique / Tailscale Serve", publicUrl, "public");

  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const net of entries ?? []) {
      if (net.internal || net.family !== "IPv4") continue;
      const kind = isTailscaleIPv4(net.address)
        ? "tailscale"
        : isPrivateIPv4(net.address)
          ? "lan"
          : "other";
      const label =
        kind === "tailscale"
          ? `Tailscale (${name})`
          : kind === "lan"
            ? `Réseau local (${name})`
            : `Réseau (${name})`;
      add(label, `http://${net.address}:${PORT}`, kind);
    }
  }

  return {
    bindHost: HOST,
    remoteEnabled: isRemoteBind(HOST) || publicUrl.length > 0,
    publicUrl: publicUrl || null,
    urls,
  };
}

const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
await app.register(cookie);
await app.register(websocket);
// Upload limite alignée sur ATTACHMENT_MAX_BYTES (10 MB) + marge pour
// le multipart envelope. Max 5 fichiers par requête (anti-DOS basique).
await app.register(multipart, {
  limits: {
    fileSize: 12 * 1024 * 1024,
    files: 5,
    fields: 5,
    fieldNameSize: 100,
    fieldSize: 1024,
  },
});

// Endpoints REST publics : login (forcément avant d'avoir une session),
// whoami (pour que l'UI sache si elle doit afficher l'écran de login),
// et health liveness minimal.
const PUBLIC_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/whoami",
  "/api/health",
  "/api/version",
]);

const SESSION_TTL = 12 * 3600;
const SESSION_COOKIE = "hermes_session";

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

// --- Rate-limit basique par session (ou IP pour anon) ----------------------
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_AUTHED = 240;
const RATE_MAX_LOGIN = 8;
const rateBuckets = new Map<string, { count: number; windowStart: number }>();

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

// Contrôle d'origine + authentification sur toutes les requêtes REST.
app.addHook("onRequest", async (req, reply) => {
  if (!originAllowed(req.headers.origin, req.headers.host)) {
    await reply.code(403).send({ error: "Origin non autorisée" });
    return;
  }
  // Seules les routes /api/* sont gardées ; les statiques (UI) restent libres.
  if (req.url.startsWith("/api/")) {
    const path = req.url.split("?")[0];
    const authed = isAuthed(req);
    if (!PUBLIC_PATHS.has(path) && !authed) {
      await reply.code(401).send({ error: "Non authentifié" });
      return;
    }
    // Rate-limit : strict sur /api/auth/login (anti brute-force), généreux sinon.
    const isLogin = path === "/api/auth/login";
    const rkey = isLogin
      ? `login:${req.ip}`
      : authed
        ? `sid:${req.cookies?.[SESSION_COOKIE] ?? "?"}`
        : `ip:${req.ip}`;
    const limit = isLogin ? RATE_MAX_LOGIN : RATE_MAX_AUTHED;
    if (!checkRate(rkey, limit)) {
      insertAuditEvent("ratelimit.hit", "system", { key: rkey, path });
      await reply.code(429).send({ error: "Trop de requêtes" });
      return;
    }
  }
});

// --- Diffusion WebSocket ---------------------------------------------------
const clients = new Set<WebSocket>();
function broadcast(event: ServerEvent): void {
  const data = JSON.stringify(event);
  for (const ws of clients) {
    try {
      ws.send(data);
    } catch {
      /* socket fermé */
    }
  }
}

const MODES = new Set(["direct", "group", "debate", "discussion"]);
const MAX_TEXT = 16_000;
const MAX_PARTICIPANTS = 8;

/** Valide et normalise une commande `send` reçue sur la WebSocket. */
function parseSendCommand(raw: unknown): SendCommand | string {
  if (typeof raw !== "object" || raw === null) return "commande illisible";
  const c = raw as Record<string, unknown>;
  if (c.type !== "send") return "type de commande inconnu";
  if (typeof c.conversationId !== "string" || !c.conversationId) return "conversationId manquant";
  if (typeof c.mode !== "string" || !MODES.has(c.mode)) return "mode invalide";
  if (typeof c.text !== "string") return "message invalide";
  // Audit Codex P2 : on accepte un texte vide SI des attachments sont
  // présents (cas « j'envoie juste un PDF, sans question écrite »). Sinon,
  // texte requis pour avoir quelque chose à dire à l'IA.
  const hasAttachments = Array.isArray(c.attachmentIds) && c.attachmentIds.length > 0;
  if (c.text.trim() === "" && !hasAttachments) return "message vide";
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
  // Attachments : on accepte un array de string IDs, déduplications, max 10.
  let attachmentIds: string[] | undefined;
  if (Array.isArray(c.attachmentIds)) {
    const aids = [...new Set(c.attachmentIds.filter((x): x is string => typeof x === "string"))];
    if (aids.length > 10) return "trop d'attachments (max 10 par message)";
    if (aids.length > 0) attachmentIds = aids;
  }
  return {
    type: "send",
    conversationId: c.conversationId,
    mode: c.mode as SendCommand["mode"],
    text: c.text,
    participantIds: ids,
    judgeId: typeof c.judgeId === "string" ? c.judgeId : undefined,
    maxRounds,
    attachmentIds,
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

// Rate-limit WS : K tours/min par session pour éviter qu'un script abuse
// (audit Codex v0.2.0).
const WS_RATE_MAX = 30; // sends par minute et par session

// Controllers d'annulation par conversation (mode discussion).
const discussionControllers = new Map<string, AbortController>();

app.get("/ws", { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
  if (!originAllowed(req.headers.origin, req.headers.host)) {
    socket.close(1008, "origin non autorisée");
    return;
  }
  if (!isAuthed(req)) {
    socket.close(1008, "non authentifié");
    return;
  }
  const wsSid = req.cookies?.[SESSION_COOKIE] ?? "?";
  clients.add(socket);
  socket.on("message", async (raw: Buffer) => {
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
        discussionControllers.delete(cmd.conversationId);
        broadcast({ type: "discussion.stopped", conversationId: cmd.conversationId });
      }
      return;
    }
    const cmd = parseSendCommand(payload);
    if (typeof cmd === "string") {
      socket.send(JSON.stringify({ type: "error", message: `Commande rejetée : ${cmd}` }));
      return;
    }
    if (!checkRate(`ws:${wsSid}`, WS_RATE_MAX)) {
      insertAuditEvent("ratelimit.hit", "system", { key: `ws:${wsSid}`, path: "/ws" });
      socket.send(JSON.stringify({ type: "error", message: "Trop de commandes (rate-limit WS)" }));
      return;
    }
    // Discussion : créer un controller d'abort
    let signal: AbortSignal | undefined;
    if (cmd.mode === "discussion") {
      const existing = discussionControllers.get(cmd.conversationId);
      if (existing) existing.abort();
      const ctrl = new AbortController();
      discussionControllers.set(cmd.conversationId, ctrl);
      signal = ctrl.signal;
    }
    await runTurn(cmd, broadcast, signal);
    // Nettoyage du controller si pas déjà supprimé
    if (cmd.mode === "discussion") {
      discussionControllers.delete(cmd.conversationId);
    }
  });
  socket.on("close", () => clients.delete(socket));
});

// --- Authentification ------------------------------------------------------
app.post("/api/auth/login", async (req, reply) => {
  const { token } = (req.body ?? {}) as { token?: string };
  if (typeof token !== "string" || !verifyAuthToken(token)) {
    insertAuditEvent("auth.login.failed", "anon", {
      ip: req.ip ?? null,
      ua: req.headers["user-agent"] ?? null,
    });
    return reply.code(401).send({ error: "Token invalide" });
  }
  const session = createAuthSession(SESSION_TTL);
  // Secure cookie activable via env quand on est servi en HTTPS (Tailscale
  // cert, reverse-proxy TLS, etc.). Audit Codex v0.2.0.
  const secureCookie =
    (process.env.COUNCIL_COOKIE_SECURE ?? "").toLowerCase() === "true";
  reply.setCookie(SESSION_COOKIE, session.id, {
    httpOnly: true,
    sameSite: "strict",
    path: "/",
    secure: secureCookie,
    maxAge: SESSION_TTL,
  });
  insertAuditEvent("auth.login", session.id, {
    ip: req.ip ?? null,
    ua: req.headers["user-agent"] ?? null,
  });
  return { ok: true };
});

app.post("/api/auth/logout", async (req, reply) => {
  const sid = req.cookies?.[SESSION_COOKIE];
  if (sid) {
    revokeAuthSession(sid);
    insertAuditEvent("auth.logout", sid, {});
  }
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
  return { ok: true };
});

app.get("/api/auth/whoami", async (req) => {
  const sid = req.cookies?.[SESSION_COOKIE];
  const session = sid ? getAuthSession(sid, SESSION_TTL) : null;
  // Ne pas exposer le sessionId (audit Codex v0.2.0).
  return session
    ? { authenticated: true, expiresAt: session.expires_at }
    : { authenticated: false };
});

// --- API REST --------------------------------------------------------------
const BOOT_TS = Date.now();

// Public minimal : ne fuit aucune info d'inventaire (audit Codex v0.2.0).
app.get("/api/health", async () => ({ ok: true }));
app.get("/api/version", async () => ({
  version: "0.2.1-audit-fixes",
  build_id: BUILD_HASH,
  ts: new Date().toISOString(),
}));

// Readiness détaillée : authed, et CLI checks cachés 30s pour éviter de
// spawner `--version` à chaque hit.
let readinessCache: { ts: number; data: unknown } | null = null;
app.get("/api/health/readiness", async () => {
  const NOW = Date.now();
  if (readinessCache && NOW - readinessCache.ts < 30_000) return readinessCache.data;
  const cli: Record<string, boolean> = {};
  await Promise.all(
    ["claude", "codex", "gemini", "kimi", "docker", "ollama"].map(async (c) => {
      cli[c] = await cliAvailable(c);
    }),
  );
  const dbPath = resolve(process.cwd(), "data/council.sqlite");
  const data = {
    ok: true,
    ts: new Date().toISOString(),
    uptime_sec: Math.round((NOW - BOOT_TS) / 1000),
    db: existsSync(dbPath),
    cli,
    activeRuns: getActiveRunCount(),
  };
  readinessCache = { ts: NOW, data };
  return data;
});

app.get("/api/audit", async () => ({ events: listAuditEvents(200) }));

app.get("/api/connectors", async () => ({
  connectors: await allConnectorInfo(),
  tier2Enabled: tier2Enabled(),
}));

app.post("/api/connectors/:id/health", async (req) => {
  const { id } = req.params as { id: string };
  const c = getConnector(id);
  if (!c) return { error: "Connecteur inconnu" };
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

app.post("/api/tier2", async (req) => {
  const { enabled } = (req.body ?? {}) as { enabled?: boolean };
  setTier2Enabled(enabled === true);
  return { ok: true, tier2Enabled: tier2Enabled() };
});

app.get("/api/conversations", async (req) => {
  const q = (req.query ?? {}) as { projectId?: string; preview?: string };
  // `projectId` : valeur string filtre sur ce projet ; valeur littérale "none"
  // filtre les conversations sans projet ; absent = toutes.
  let projectId: string | null | undefined;
  if (q.projectId === "none") projectId = null;
  else if (typeof q.projectId === "string" && q.projectId.length > 0) projectId = q.projectId;
  else projectId = undefined;

  if (q.preview === "1" || q.preview === "true") {
    return { conversations: listConversationsWithPreview({ projectId }) };
  }
  return { conversations: listConversations({ projectId }) };
});

app.post("/api/conversations", async (req) => {
  const b = (req.body ?? {}) as {
    title?: string;
    mode?: "direct" | "group" | "debate" | "discussion";
    projectId?: string | null;
  };
  return createConversation(
    b.title || "Nouvelle conversation",
    b.mode || "direct",
    b.projectId ?? null,
  );
});

app.put("/api/conversations/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const b = (req.body ?? {}) as { title?: string };
  if (typeof b.title !== "string" || b.title.trim() === "") {
    return reply.code(400).send({ error: "title requis (non vide)." });
  }
  const ok = renameConversation(id, b.title);
  if (!ok) return reply.code(404).send({ error: "Conversation introuvable." });
  const conv = getConversation(id);
  return { ok: true, conversation: conv };
});

app.delete("/api/conversations/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  // Audit Codex P2 : récupère les chemins de stockage AVANT la cascade DB,
  // sinon les rows attachments sont supprimées et on ne peut plus
  // nettoyer les fichiers sur disque (fuite de données utilisateur).
  const attachmentsToClean = listAttachmentsForConversation(id);
  const ok = deleteConversation(id);
  if (!ok) return reply.code(404).send({ error: "Conversation introuvable." });
  for (const a of attachmentsToClean) {
    deleteStoredFile(a.storage_path);
  }
  insertAuditEvent("conversation.delete", "user", {
    conversationId: id,
    attachmentsCleaned: attachmentsToClean.length,
  });
  return { ok: true };
});

/**
 * Upload d'attachments à une conversation. Multipart/form-data.
 * Pour chaque fichier : sanitize filename, valide MIME + taille, stocke
 * sous data/attachments/<uuid>/, extrait le texte (PDF → pdftotext,
 * texte/code → contenu brut tronqué, image → null).
 *
 * Auth : l'endpoint est protégé par le pre-handler global (cookie session).
 * Retourne la liste des attachments créés avec leurs IDs — l'UI peut les
 * référencer dans le `send` WebSocket via le champ `attachmentIds`.
 */
app.post("/api/conversations/:id/attachments", async (req, reply) => {
  const { id: conversationId } = req.params as { id: string };
  const conv = getConversation(conversationId);
  if (!conv) return reply.code(404).send({ error: "Conversation introuvable." });

  const created: ReturnType<typeof insertAttachment>[] = [];
  const errors: { filename: string; error: string }[] = [];

  try {
    const parts = req.parts();
    for await (const part of parts) {
      if (part.type !== "file") continue;
      try {
        const buf = await part.toBuffer();
        const stored = storeBuffer(buf, part.filename, part.mimetype);
        let excerpt: string | null = null;
        if (stored.kind === "pdf") {
          const raw = extractPdfText(stored.absolutePath);
          if (raw) excerpt = raw.slice(0, TEXT_EXCERPT_LIMIT);
        } else if (stored.kind === "text") {
          const raw = readTextFile(stored.absolutePath);
          if (raw) excerpt = raw.slice(0, TEXT_EXCERPT_LIMIT);
        }
        const row = insertAttachment({
          conversation_id: conversationId,
          message_id: null,
          filename: stored.filename,
          storage_path: stored.storagePath,
          kind: stored.kind,
          mimetype: stored.mimetype,
          size_bytes: stored.sizeBytes,
          text_excerpt: excerpt,
        });
        created.push(row);
      } catch (e) {
        errors.push({
          filename: part.filename ?? "?",
          error: (e as Error).message,
        });
      }
    }
  } catch (e) {
    return reply.code(400).send({ error: `Upload échoué : ${(e as Error).message}` });
  }

  insertAuditEvent("attachments.upload", "user", {
    conversationId,
    count: created.length,
    errors: errors.length,
  });
  return reply.code(created.length === 0 && errors.length > 0 ? 400 : 200).send({
    attachments: created,
    errors,
    maxSizeBytes: ATTACHMENT_MAX_BYTES,
  });
});

app.get("/api/conversations/:id/attachments", async (req, reply) => {
  const { id } = req.params as { id: string };
  const conv = getConversation(id);
  if (!conv) return reply.code(404).send({ error: "Conversation introuvable." });
  return { attachments: listAttachmentsForConversation(id) };
});

/**
 * Sert le binaire d'un attachment. Auth requise (pre-handler global).
 * Le `inline` query param affiche les images directement ; sinon
 * Content-Disposition: attachment force le download.
 */
app.get("/api/attachments/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const q = (req.query ?? {}) as { inline?: string };
  const att = getAttachment(id);
  if (!att) return reply.code(404).send({ error: "Attachment introuvable." });
  let buf: Buffer;
  try {
    buf = readAttachmentBuffer(att.storage_path);
  } catch (e) {
    return reply.code(404).send({ error: (e as Error).message });
  }
  // Sécurité (audit Codex P1) : seuls images et PDF peuvent être affichés
  // `inline`. Pour les fichiers texte, on force le download et on neutralise
  // le MIME (text/html servi inline = XSS dans l'origine de l'app).
  // - image : inline avec MIME original.
  // - pdf : inline avec MIME original (le viewer PDF du browser est sûr).
  // - text : ATTACHMENT obligatoire, MIME forcé à text/plain ; même si
  //   c'est du .html, le browser ne l'exécute pas (download direct).
  let safeMime = att.mimetype;
  let disposition: "inline" | "attachment" = "attachment";
  if (att.kind === "image") {
    disposition = "inline";
  } else if (att.kind === "pdf") {
    disposition = (q.inline === "1" || q.inline === "true") ? "inline" : "attachment";
  } else {
    // kind === "text" : force text/plain et attachment (jamais inline).
    safeMime = "text/plain; charset=utf-8";
    disposition = "attachment";
  }
  return reply
    .header("content-type", safeMime)
    .header("x-content-type-options", "nosniff")
    .header(
      "content-disposition",
      `${disposition}; filename*=UTF-8''${encodeURIComponent(att.filename)}`,
    )
    .header("cache-control", "private, max-age=3600")
    .send(buf);
});

app.delete("/api/attachments/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const att = getAttachment(id);
  if (!att) return reply.code(404).send({ error: "Attachment introuvable." });
  deleteStoredFile(att.storage_path);
  deleteAttachment(id);
  insertAuditEvent("attachments.delete", "user", { attachmentId: id });
  return { ok: true };
});

/**
 * Dashboard d'accueil — snapshot léger d'un projet (ou de toute la base
 * si projectId absent). Retourne convs récentes, runs actifs, work orders
 * en attente, info connecteurs, et compteurs. Pas de polling lourd : le
 * client peut re-fetch à la demande ou sur événement WS.
 */
app.get("/api/dashboard", async (req) => {
  const q = (req.query ?? {}) as { projectId?: string };
  const pid =
    typeof q.projectId === "string" && q.projectId.length > 0 ? q.projectId : null;
  const project = pid ? getProject(pid) : null;
  return {
    project,
    recentConversations: listConversationsWithPreview({
      projectId: pid ?? undefined,
      limit: 6,
    }),
    activeRuns: listActiveRuns(pid),
    pendingWorkOrders: listPendingWorkOrders(pid),
    connectors: await allConnectorInfo(),
    stats: dashboardStats(pid),
  };
});

// --- Projets persistants ---------------------------------------------------
app.get("/api/projects", async () => ({ projects: listProjects() }));

app.post("/api/projects", async (req, reply) => {
  const b = (req.body ?? {}) as { name?: string; rootPath?: string | null; color?: string };
  if (!b.name || typeof b.name !== "string" || b.name.trim() === "") {
    return reply.code(400).send({ error: "name requis" });
  }
  const p = createProject(b.name.trim(), b.rootPath ?? null, b.color);
  insertAuditEvent("project.create", "user", { projectId: p.id, name: p.name });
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
  const ok = archiveProject(id);
  if (!ok) return reply.code(404).send({ error: "Projet introuvable ou déjà archivé" });
  insertAuditEvent("project.archive", "user", { projectId: id });
  return { ok: true };
});

app.get("/api/conversations/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const conv = getConversation(id);
  if (!conv) return reply.code(404).send({ error: "Conversation introuvable" });
  return { conversation: conv, messages: listMessages(id) };
});

// v0.2.1 — Dossier de contexte par conversation (les participants lisent
// les fichiers réels en lecture seule pendant le débat).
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
  };
  if (!b.conversationId) return { ok: false, errors: ["conversationId requis"] };
  return generateWorkOrder(b.conversationId, {
    projectPath: b.projectPath,
    executor: b.executor,
    connectorId: b.connectorId,
  });
});

app.get("/api/workorder/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = getWorkOrder(id);
  if (!row) return reply.code(404).send({ error: "Work order introuvable" });
  return { row, payload: JSON.parse(row.payload) as unknown };
});

app.post("/api/workorder/:id/decision", async (req, reply) => {
  const idem = await reserveIdempotency(req, reply);
  if (!idem.proceed) return reply;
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
  const response = { ok: true };
  completeIdempotency(idem.key, response, 200);
  return response;
});

// L'exécutant est celui inscrit dans le work order approuvé (pas d'override).
// Idempotency-Key obligatoire et réservée avant effet (audit Codex v0.2.0).
app.post("/api/executor/run", async (req, reply) => {
  const idem = await reserveIdempotency(req, reply);
  if (!idem.proceed) return reply;
  const { workOrderId } = (req.body ?? {}) as { workOrderId?: string };
  if (!workOrderId) {
    const response = { ok: false, error: "workOrderId requis" };
    completeIdempotency(idem.key, response, 400);
    return reply.code(400).send(response);
  }
  const result = await startExecution(workOrderId, broadcast);
  const status = result.ok ? 200 : 400;
  completeIdempotency(idem.key, result, status);
  return reply.code(status).send(result);
});

app.post("/api/executor/cancel", async (req, reply) => {
  const idem = await reserveIdempotency(req, reply);
  if (!idem.proceed) return reply;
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
});

app.get("/api/settings", async () => ({
  tier2Enabled: tier2Enabled(),
  allowedRoots: allowedRoots(),
  ollamaModel: process.env.OLLAMA_MODEL || "llama3.2",
  autoVerify: autoVerifyEnabled(),
  port: PORT,
  mobileAccess: mobileAccessInfo(),
}));

app.post("/api/settings/auto-verify", async (req) => {
  const { enabled } = (req.body ?? {}) as { enabled?: boolean };
  setAutoVerify(enabled === true);
  return { ok: true, autoVerify: autoVerifyEnabled() };
});

app.post("/api/settings/allowed-root", async (req, reply) => {
  const { path } = (req.body ?? {}) as { path?: string };
  if (!path) return reply.code(400).send({ error: "path requis" });
  addAllowedRoot(path);
  insertAuditEvent("executor.allowlist.add", "user", { path });
  return { ok: true, allowedRoots: allowedRoots() };
});

// --- Service du frontend buildé (production) -------------------------------
const distWeb = resolve(process.cwd(), "dist/web");
if (existsSync(distWeb)) {
  await app.register(fastifyStatic, {
    root: distWeb,
    // Désactive le Cache-Control auto de @fastify/static (sinon il met
    // `max-age=0` qui laisse le navigateur servir un 304 stale).
    cacheControl: false,
    setHeaders: (res, path) => {
      if (path.endsWith(".html") || path === distWeb) {
        // no-store = le navigateur ne stocke RIEN. Fini les cas où il
        // sert l'ancien index.html après un déploiement.
        res.setHeader("Cache-Control", "no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");
      } else if (path.includes("/assets/")) {
        // Hashed assets : cachables à vie sans risque.
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  });
}

// Endpoint /api/version : permet de vérifier rapidement (curl ou UI) que
// le navigateur tape bien le bon backend après un rebuild.
const BUILD_HASH = String(Date.now());

// --- Démarrage -------------------------------------------------------------

// 0. Rattrape les permissions des fichiers déjà existants sous data/.
//    Audit Codex P0 : avant ce fix, les anciens fichiers DB/logs/audit
//    étaient en 0644/0755 (créés sans umask serré) et restaient lisibles
//    par tout autre compte local. Le umask en haut du fichier protège les
//    NOUVELLES créations ; ici on traite l'historique en best-effort.
tightenExistingPermissions(resolve(process.cwd(), "data"));

function tightenExistingPermissions(root: string): void {
  if (!existsSync(root)) return;
  try {
    chmodSync(root, 0o700);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const full = resolve(root, entry.name);
      if (entry.isDirectory()) {
        tightenExistingPermissions(full);
      } else if (entry.isFile()) {
        try { chmodSync(full, 0o600); } catch { /* file racing : on lâche */ }
      }
    }
  } catch {
    /* dossier disparu / perm denied : best-effort, on log pas pour pas spammer */
  }
}

// 1. Token d'auth (créé une fois et stocké dans le Keychain ensuite).
const authBoot = ensureAuthToken();
if (authBoot.created) {
  // Audit Codex P0 : NE PAS imprimer le token en clair sur stdout. Le
  // LaunchAgent redirige stdout vers ~/Library/Logs/hermes/api.log, ce
  // qui faisait persister le token dans un fichier de log que d'autres
  // comptes locaux pouvaient lire. Le token est dans le Keychain — on
  // donne la commande de récupération à la place.
  console.log("\n  ⚠️  Token d'authentification créé pour cette installation.");
  console.log("  Récupère-le ainsi :");
  console.log("    security find-generic-password -s council-chat -a auth-token -w\n");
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

// 3. Nettoyage périodique des sessions et idempotency-keys expirées.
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

// Shutdown propre : tue les runs actifs avant de sortir (audit Codex v0.2.1).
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
  // Laisse 500 ms au killTree pour se propager.
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGHUP", () => gracefulShutdown("SIGHUP"));

// Binding configurable via COUNCIL_HOST. Par défaut 127.0.0.1 (local seul).
// Pour exposer via Tailscale : COUNCIL_HOST=0.0.0.0 dans le plist, et
// l'accès depuis le tailnet se fait via http://<ip-tailscale>:8787.
// AUDIT : 0.0.0.0 expose AUSSI sur d'autres interfaces (wifi local) — c'est
// pourquoi on garde l'auth cookie + ALLOWED_ORIGINS. Sur un café public,
// reste sur 127.0.0.1.
await app.listen({ port: PORT, host: HOST });
log("event", { msg: "backend prêt", port: PORT });
console.log(`\n  boby — backend : http://127.0.0.1:${PORT}`);
console.log(
  existsSync(distWeb)
    ? `  UI : http://127.0.0.1:${PORT}\n`
    : `  UI (dev) : lance \`npm run dev\` puis ouvre http://localhost:5173\n`,
);
