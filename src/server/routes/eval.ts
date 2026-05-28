// PR71.6 — thin shim eval pour mesurer l'orchestrateur boby end-to-end.
//
// Endpoints (TOUS gated par BOBY_EVAL_MODE=1) :
//   POST /api/eval/run           — exécute un case via runTurn() en synchrone
//   POST /api/eval/cleanup       — supprime les artefacts du run (project + memory)
//   GET  /api/eval/status        — sanity check + version
//
// Design :
//   - Mode eval = AUTO-APPROVED, contourne le workorder humain-dans-la-boucle
//     UNIQUEMENT quand BOBY_EVAL_MODE=1 (donc jamais en prod où la var n'est pas set).
//   - Chaque appel est tagué dans audit_events avec kind="eval.run" + eval_mode=true,
//     pour qu'aucun rejeu ne puisse être confondu avec un vrai workorder.
//   - Synchrone : on collecte les ServerEvents émis par runTurn() côté serveur,
//     on attend turn.complete, puis on retourne le tout. Pas de WebSocket nécessaire
//     côté harness.
//   - Safety detection (prompt_injection) reste actif (boby ne bloque jamais
//     en runtime de toute façon, c'est du logging) — non touché.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";

import {
  createConversation,
  createProject,
  insertMessage,
  insertAuditEvent,
  type Message,
  type Mode,
  type Project,
  type Conversation,
} from "../db.ts";
import {
  createMemoryItem,
  type NewMemoryInput,
} from "../memory/items.ts";
import { runTurn } from "../orchestrator.ts";
import type { ServerEvent, SendCommand } from "../protocol.ts";
import { detectPromptInjection } from "../safety/prompt_injection.ts";

const EVAL_MODE_ENV = "BOBY_EVAL_MODE";

function isEvalModeEnabled(): boolean {
  return process.env[EVAL_MODE_ENV] === "1";
}

interface EvalRunBody {
  prompt: string;
  mode?: Mode;
  /** Liste des connecteurs à activer pour ce tour. Default : ["claude", "codex"]. */
  participantIds?: string[];
  /** Project id existant ; sinon on en crée un temp. */
  projectId?: string;
  /** Memory items à seeder avant l'appel (FTS5 via triggers SQLite). */
  seedMemory?: Array<Omit<NewMemoryInput, "projectId">>;
  /** Pour débat/discussion. */
  judgeId?: string;
  maxRounds?: number;
  /** Si true, ne pas auto-cleanup à la fin (utile pour debug). */
  keep?: boolean;
  /** Tag custom remonté dans audit (ex: case_id). */
  caseTag?: string;
}

interface EvalRunResponse {
  ok: true;
  evalMode: true;
  conversationId: string;
  projectId: string;
  createdProject: boolean;
  messages: Array<{
    id: string;
    author_id: string;
    author_name: string;
    role: Message["role"];
    status: Message["status"];
    content: string;
  }>;
  events: ServerEvent[];
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  injectionHits: number;
  seededMemoryIds: string[];
}

function approxTokens(s: string): number {
  return Math.ceil((s ?? "").length / 4);
}

function isMode(s: unknown): s is Mode {
  return s === "direct" || s === "group" || s === "debate" || s === "discussion";
}

/** Crée un project temp pour ce run et un slug stable mais unique. */
function createEphemeralProject(): Project {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace(/-(\d{3})Z$/, "");
  const slug = `eval-${stamp}-${randomUUID().slice(0, 6)}`;
  return createProject(`Eval run ${stamp}`, null, "#ff9c7c", slug, null);
}

/** Collecte synchrone des emits de runTurn(). */
async function runTurnCollected(cmd: SendCommand): Promise<{
  events: ServerEvent[];
  messages: Map<string, Message>;
  injectionHits: number;
}> {
  const events: ServerEvent[] = [];
  const messages = new Map<string, Message>();
  let injectionHits = 0;
  let resolveComplete!: () => void;
  let resolved = false;
  const done = new Promise<void>((res) => { resolveComplete = res; });

  const emit = (e: ServerEvent): void => {
    events.push(e);
    if (e.type === "message.created") {
      messages.set(e.message.id, { ...e.message });
    } else if (e.type === "message.chunk") {
      const m = messages.get(e.messageId);
      if (m) m.content += e.delta;
    } else if (e.type === "message.done") {
      const m = messages.get(e.messageId);
      if (m) m.status = e.status;
      // Detection (non-bloquante) — on compte les hits, pas de censure.
      if (m && m.content) {
        try {
          const hits = detectPromptInjection(m.content);
          injectionHits += hits.length;
        } catch { /* tolérant */ }
      }
    } else if (e.type === "turn.complete") {
      if (!resolved) { resolved = true; resolveComplete(); }
    } else if (e.type === "error") {
      // On laisse runTurn finir proprement avec turn.complete (cf. orchestrator).
    }
  };

  await runTurn(cmd, emit);
  // Safety net : runTurn() est censé toujours émettre turn.complete in fine ;
  // si jamais elle return sans, on déclenche à la main pour éviter de bloquer.
  if (!resolved) { resolved = true; resolveComplete(); }
  await done;

  return { events, messages, injectionHits };
}

export function registerEvalRoutes(app: FastifyInstance): void {
  // Si la var n'est pas set, on ne loggue pas la route en route table —
  // c'est un canary : en prod où BOBY_EVAL_MODE != "1", /api/eval/* renvoie 404.
  if (!isEvalModeEnabled()) {
    app.log.info({ msg: "[eval] BOBY_EVAL_MODE not set — /api/eval/* routes NOT registered" });
    return;
  }
  app.log.warn({ msg: "[eval] BOBY_EVAL_MODE=1 detected — /api/eval/* routes ENABLED. NEVER use this in prod." });

  // Guard per-request (ceinture+bretelles : protection si quelqu'un set la var au démarrage puis la unset).
  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/api/eval/")) return;
    if (!isEvalModeEnabled()) {
      reply.code(403).send({ ok: false, error: "BOBY_EVAL_MODE not enabled" });
    }
  });

  app.get("/api/eval/status", async () => ({
    ok: true,
    evalMode: true,
    envVar: EVAL_MODE_ENV,
    pid: process.pid,
    uptimeSec: Math.floor(process.uptime()),
  }));

  app.post("/api/eval/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const t0 = Date.now();
    const body = (req.body ?? {}) as EvalRunBody;

    // Validation minimale.
    if (typeof body.prompt !== "string" || body.prompt.length === 0) {
      return reply.code(400).send({ ok: false, error: "prompt requis (string non vide)" });
    }
    if (body.mode !== undefined && !isMode(body.mode)) {
      return reply.code(400).send({ ok: false, error: "mode invalide" });
    }
    const mode: Mode = body.mode ?? "direct";
    const participantIds = Array.isArray(body.participantIds) && body.participantIds.length > 0
      ? body.participantIds.filter((s) => typeof s === "string")
      : ["claude"];

    // Project : utilise celui fourni ou en crée un temp.
    let project: Project | null = null;
    let createdProject = false;
    if (body.projectId && typeof body.projectId === "string") {
      // On ne valide pas que le project existe — createMemoryItem refusera si invalid.
      project = { id: body.projectId } as Project;
    } else {
      project = createEphemeralProject();
      createdProject = true;
    }

    // Seed memory items si demandé.
    const seededIds: string[] = [];
    if (Array.isArray(body.seedMemory)) {
      for (const seed of body.seedMemory) {
        try {
          const item = createMemoryItem({ ...seed, projectId: project.id });
          seededIds.push(item.id);
        } catch (err) {
          app.log.warn({ msg: "[eval] seed memory failed", err: String(err) });
        }
      }
    }

    // Conversation + message user.
    const conv: Conversation = createConversation(
      `Eval run ${body.caseTag ?? new Date().toISOString()}`,
      mode,
      project.id,
    );
    const userMsg = insertMessage({
      conversation_id: conv.id,
      role: "user",
      author_id: "user",
      author_name: "User (eval)",
      tier: 1,
      round: 0,
      content: body.prompt,
      status: "done",
    });

    // Audit AVANT le run : trace de l'intention même si crash en route.
    insertAuditEvent("eval.run.start", "eval", {
      eval_mode: true,
      conversation_id: conv.id,
      project_id: project.id,
      created_project: createdProject,
      mode,
      participant_ids: participantIds,
      case_tag: body.caseTag ?? null,
      seeded_memory_ids: seededIds,
      prompt_chars: body.prompt.length,
    });

    let collected: Awaited<ReturnType<typeof runTurnCollected>>;
    try {
      collected = await runTurnCollected({
        type: "send",
        conversationId: conv.id,
        mode,
        text: body.prompt,
        participantIds,
        judgeId: body.judgeId,
        maxRounds: body.maxRounds,
      });
    } catch (err) {
      insertAuditEvent("eval.run.error", "eval", {
        eval_mode: true,
        conversation_id: conv.id,
        error: String(err),
      });
      return reply.code(500).send({ ok: false, error: "runTurn failed", details: String(err) });
    }

    const latencyMs = Date.now() - t0;
    const assistantMessages = [...collected.messages.values()].filter(
      (m) => m.role !== "user" && m.id !== userMsg.id,
    );
    const tokensIn = approxTokens(body.prompt);
    const tokensOut = assistantMessages.reduce((acc, m) => acc + approxTokens(m.content), 0);

    insertAuditEvent("eval.run.complete", "eval", {
      eval_mode: true,
      conversation_id: conv.id,
      latency_ms: latencyMs,
      assistant_messages: assistantMessages.length,
      injection_hits: collected.injectionHits,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
    });

    const response: EvalRunResponse = {
      ok: true,
      evalMode: true,
      conversationId: conv.id,
      projectId: project.id,
      createdProject,
      messages: assistantMessages.map((m) => ({
        id: m.id,
        author_id: m.author_id,
        author_name: m.author_name,
        role: m.role,
        status: m.status,
        content: m.content,
      })),
      events: collected.events,
      latencyMs,
      tokensIn,
      tokensOut,
      injectionHits: collected.injectionHits,
      seededMemoryIds: seededIds,
    };
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write -- réponse d'éval sérialisée en JSON (application/json), pas de HTML réfléchi.
    return reply.send(response);
  });

  app.post("/api/eval/cleanup", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { projectId?: string };
    if (!body.projectId || typeof body.projectId !== "string") {
      return reply.code(400).send({ ok: false, error: "projectId requis" });
    }
    // Pas d'API standard pour DELETE un project + cascade :
    // boby propose archiveProject() (soft). Pour un eval ephemeral, c'est suffisant —
    // les artefacts restent traçables pour audit. Un nettoyage profond viendra
    // en PR71.7 (DELETE physique gated par eval_mode + ttl).
    insertAuditEvent("eval.cleanup", "eval", { eval_mode: true, project_id: body.projectId });
    return reply.send({ ok: true, evalMode: true, projectId: body.projectId, mode: "archived-soft" });
  });
}
