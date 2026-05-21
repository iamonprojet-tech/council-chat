// Serveur local boby : API REST + WebSocket temps réel.
// Écoute uniquement sur 127.0.0.1 — outil strictement local et personnel.
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import Fastify, { type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import cookie from "@fastify/cookie";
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
  listAuditEvents,
  listConversations,
  listMessages,
  listProjects,
  pruneAuthSessions,
  pruneClientCommands,
  reconcileRunningRunsAtBoot,
  reconcileStaleAttempts,
  reserveClientCommand,
  revokeAuthSession,
  setContextPath,
  updateProject,
  updateConversation,
} from "./db.ts";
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
import { registerPushRoutes } from "./push/routes.ts";
import { configureWebPush } from "./push/vapid.ts";
import { registerMCPRoutes } from "./mcp/routes.ts";
import { bootstrapMCPServers } from "./mcp/index.ts";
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

// Origines autorisées : seule l'UI locale/réseau privé peut parler au backend.
// Bloque une page web tierce (ex: evil.com) qui tenterait d'atteindre le serveur local.
const ALLOWED_ORIGINS = new Set([
  `http://localhost:5173`,
  `http://127.0.0.1:5173`,
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
]);

if (process.env.BOBY_EXTRA_ORIGINS) {
  for (const orig of process.env.BOBY_EXTRA_ORIGINS.split(",")) {
    const trimmed = orig.trim();
    if (trimmed) ALLOWED_ORIGINS.add(trimmed);
  }
}

function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // Pas d'Origin = appel non-navigateur (curl, tests) → toléré en local.
  if (ALLOWED_ORIGINS.has(origin)) return true;
  
  try {
    const url = new URL(origin);
    const host = url.hostname;
    
    // Autoriser localhost et loopbacks
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;

    // Autoriser uniquement les domaines mDNS Tailscale (*.ts.net) et les
    // hôtes mDNS du genre boby*.local (pas n'importe quel .local — un
    // service malveillant pouvant publier "evil.local" sur le LAN
    // exploiterait sinon cette permissivité).
    if (host.endsWith(".ts.net")) return true;
    if (/^boby[a-z0-9-]*\.local$/i.test(host)) return true;

    // Autoriser les plages d'IP privées RFC 1918 et Tailscale (IPv4)
    // 10.0.0.0 – 10.255.255.255
    // 100.64.0.0 - 100.127.255.255 (Tailscale CGNAT)
    // 172.16.0.0 – 172.31.255.255
    // 192.168.0.0 – 192.168.255.255
    const parts = host.split(".").map(Number);
    if (
      parts.length === 4 &&
      parts.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)
    ) {
      const [a, b] = parts;
      if (a === 10) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }

    // Autoriser les plages d'IP privées IPv6
    // Unique Local Addresses (fc00::/7) et Link-Local (fe80::/10)
    // Note : URL.hostname conserve les crochets [...] pour IPv6 (vérifié
    // empiriquement : new URL("http://[fe80::1]").hostname === "[fe80::1]")
    // donc on les strip avant le test de préfixe.
    if (host.includes(":")) {
      const cleanHost =
        host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
      const lower = cleanHost.toLowerCase();
      if (
        lower.startsWith("fe8") ||
        lower.startsWith("fe9") ||
        lower.startsWith("fea") ||
        lower.startsWith("feb") ||
        lower.startsWith("fc") ||
        lower.startsWith("fd")
      ) {
        return true;
      }
    }
  } catch {
    // URL malformée
  }
  return false;
}

const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
await app.register(cookie);
await app.register(websocket);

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
  if (!originAllowed(req.headers.origin)) {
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
  return {
    type: "send",
    conversationId: c.conversationId,
    mode: c.mode as SendCommand["mode"],
    text: c.text,
    participantIds: ids,
    judgeId: typeof c.judgeId === "string" ? c.judgeId : undefined,
    maxRounds,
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
  if (!originAllowed(req.headers.origin)) {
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

// --- Push notifications (Web Push / VAPID) -------------------------------
registerPushRoutes(app);

// --- MCP runtime : web search + tools cross-IA ----------------------------
// Endpoints : GET /api/mcp/servers, GET /api/mcp/tools,
// GET /api/mcp/policy, POST /api/mcp/call. Pipeline obligatoire
// (check policy → sanitize → audit) défini dans mcp/security.ts.
bootstrapMCPServers();
registerMCPRoutes(app);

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

app.get("/api/conversations", async () => ({ conversations: listConversations() }));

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

app.patch("/api/conversations/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const b = (req.body ?? {}) as {
    title?: string;
    mode?: "direct" | "group" | "debate" | "discussion";
  };

  // Sécurité : on n'accepte PAS contextPath ici — il bypasserait les
  // allowedRoots. Pour modifier le contexte, passer par la route dédiée
  // /api/conversations/:id/context qui valide via validateContextPath().
  if (b.mode !== undefined && !["direct", "group", "debate", "discussion"].includes(b.mode)) {
    return reply.code(400).send({ error: "mode invalide" });
  }
  if (b.title !== undefined) {
    if (typeof b.title !== "string") {
      return reply.code(400).send({ error: "title doit être une string" });
    }
    if (b.title.length === 0 || b.title.length > 200) {
      return reply.code(400).send({ error: "title doit faire 1-200 caractères" });
    }
  }

  const ok = updateConversation(id, {
    title: b.title,
    mode: b.mode,
  });

  if (!ok) {
    return reply.code(404).send({ error: "Conversation introuvable" });
  }

  insertAuditEvent("conversation.update", "user", {
    id,
    fields: Object.keys(b).filter((k) => k === "title" || k === "mode"),
  });

  return { ok: true, conversation: getConversation(id) };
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
// 1. Token d'auth (créé une fois et stocké dans le Keychain ensuite).
const authBoot = ensureAuthToken();
if (authBoot.created) {
  console.log("\n  ⚠️  Token d'authentification créé pour cette installation :");
  console.log(`      ${authBoot.token}`);
  console.log("  Copie-le dans l'écran de login. Il est aussi dans le Keychain");
  console.log("  (service: council-chat, account: auth-token) pour récupération.\n");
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

// Initialise web-push avec les clés VAPID (lues depuis Keychain).
// Idempotent : génère la paire la première fois, la réutilise ensuite.
try {
  configureWebPush();
} catch (err) {
  log("event", { msg: "VAPID init failed (push notifications désactivées)", err: String(err) });
}

await app.listen({ port: PORT, host: "127.0.0.1" });
log("event", { msg: "backend prêt", port: PORT });
console.log(`\n  boby — backend : http://127.0.0.1:${PORT}`);
console.log(
  existsSync(distWeb)
    ? `  UI : http://127.0.0.1:${PORT}\n`
    : `  UI (dev) : lance \`npm run dev\` puis ouvre http://localhost:5173\n`,
);
