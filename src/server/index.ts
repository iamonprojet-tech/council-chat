// Serveur local Council Chat : API REST + WebSocket temps réel.
// Écoute uniquement sur 127.0.0.1 — outil strictement local et personnel.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Fastify, { type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import type { WebSocket } from "ws";

import {
  createConversation,
  decideWorkOrder,
  getConversation,
  getWorkOrder,
  listConversations,
  listMessages,
} from "./db.ts";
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
  setAutoVerify,
  startExecution,
} from "./executor.ts";
import type { SendCommand, ServerEvent } from "./protocol.ts";

try {
  process.loadEnvFile();
} catch {
  /* pas de .env : valeurs par défaut */
}

const PORT = Number(process.env.COUNCIL_PORT || 8787);

// Origines autorisées : seule l'UI locale peut parler au backend. Bloque
// une page web tierce qui tenterait d'atteindre 127.0.0.1 (audit Codex).
const ALLOWED_ORIGINS = new Set([
  `http://localhost:5173`,
  `http://127.0.0.1:5173`,
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
]);
function originAllowed(origin: string | undefined): boolean {
  // Pas d'Origin = appel non-navigateur (curl, tests) → toléré en local.
  return !origin || ALLOWED_ORIGINS.has(origin);
}

const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
await app.register(websocket);

// Contrôle d'origine sur toutes les requêtes REST.
app.addHook("onRequest", async (req, reply) => {
  if (!originAllowed(req.headers.origin)) {
    await reply.code(403).send({ error: "Origin non autorisée" });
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

const MODES = new Set(["direct", "group", "debate"]);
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
  return {
    type: "send",
    conversationId: c.conversationId,
    mode: c.mode as SendCommand["mode"],
    text: c.text,
    participantIds: ids,
    judgeId: typeof c.judgeId === "string" ? c.judgeId : undefined,
  };
}

app.get("/ws", { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
  if (!originAllowed(req.headers.origin)) {
    socket.close(1008, "origin non autorisée");
    return;
  }
  clients.add(socket);
  socket.on("message", async (raw: Buffer) => {
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString());
    } catch {
      socket.send(JSON.stringify({ type: "error", message: "trame JSON invalide" }));
      return;
    }
    const cmd = parseSendCommand(payload);
    if (typeof cmd === "string") {
      socket.send(JSON.stringify({ type: "error", message: `Commande rejetée : ${cmd}` }));
      return;
    }
    await runTurn(cmd, broadcast);
  });
  socket.on("close", () => clients.delete(socket));
});

// --- API REST --------------------------------------------------------------
app.get("/api/health", async () => ({ ok: true }));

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
  const b = (req.body ?? {}) as { title?: string; mode?: "direct" | "group" | "debate" };
  return createConversation(b.title || "Nouvelle conversation", b.mode || "direct");
});

app.get("/api/conversations/:id", async (req, reply) => {
  const { id } = req.params as { id: string };
  const conv = getConversation(id);
  if (!conv) return reply.code(404).send({ error: "Conversation introuvable" });
  return { conversation: conv, messages: listMessages(id) };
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
  const { id } = req.params as { id: string };
  const { decision } = (req.body ?? {}) as { decision?: string };
  if (decision !== "approved" && decision !== "rejected") {
    return reply.code(400).send({ error: "Décision invalide (approved|rejected)" });
  }
  decideWorkOrder(id, decision);
  log("event", { workOrder: id, decision });
  return { ok: true };
});

// L'exécutant est celui inscrit dans le work order approuvé (pas d'override).
app.post("/api/executor/run", async (req) => {
  const { workOrderId } = (req.body ?? {}) as { workOrderId?: string };
  if (!workOrderId) return { ok: false, error: "workOrderId requis" };
  return startExecution(workOrderId, broadcast);
});

app.post("/api/executor/cancel", async (req) => {
  const { runId } = (req.body ?? {}) as { runId?: string };
  if (!runId) return { ok: false, error: "runId requis" };
  return cancelExecution(runId);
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
  return { ok: true, allowedRoots: allowedRoots() };
});

// --- Service du frontend buildé (production) -------------------------------
const distWeb = resolve(process.cwd(), "dist/web");
if (existsSync(distWeb)) {
  await app.register(fastifyStatic, { root: distWeb });
}

// --- Démarrage -------------------------------------------------------------
await app.listen({ port: PORT, host: "127.0.0.1" });
log("event", { msg: "backend prêt", port: PORT });
console.log(`\n  Council Chat — backend : http://127.0.0.1:${PORT}`);
console.log(
  existsSync(distWeb)
    ? `  UI : http://127.0.0.1:${PORT}\n`
    : `  UI (dev) : lance \`npm run dev\` puis ouvre http://localhost:5173\n`,
);
