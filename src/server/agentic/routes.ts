// P1 v1 (frontier) — Routes de la boucle agentique.
//
//   POST /api/agentic/run              → lance un run (gated agentic.loop.enabled,
//                                         test_mode=dry-run mocké). Persiste le run.
//   GET  /api/agentic/runs             → liste les runs de l'utilisateur (panneau).
//   GET  /api/agentic/runs/:id         → un run + sa trace d'events.
//   POST /api/agentic/runs/:id/approve → L1.2 : approuve/refuse une pause
//                                         needs_confirm et REPREND la boucle.
//
// Gated par le setting `agentic.loop.enabled` (défaut OFF) pour le lancement
// live. Tant qu'OFF, seul `test_mode=true` est accepté (dry-run, zéro side-effect).

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { runAgenticLoop, resumeAgenticLoop, type LoopDispatchFn } from "./loop.ts";
import { resolveDriver } from "./driver.ts";
import { listKnownServers, setServerStateForConv } from "../mcp/gateway/gateway.ts";
import { isAgenticLoopEnabled } from "./config.ts";
import { createRun, getRun, listRuns, listEvents, updateRun, type AgenticRunRow } from "./store.ts";
import { dbRecorder } from "./run_recorder.ts";
import { decideConfirm } from "../mcp/gateway/human_confirm.ts";
import { normalizeApprovalDecision } from "../approval_decision.ts";

// Scopes accordés à la conv d'un run agentique : LECTURE (recherche web, lecture
// FS/GitHub/Gmail, browser read, LLM local) + fs:write (confiné au workspace
// per-conv). Volontairement SANS les scopes d'écriture externe (gh:write,
// gmail:write, dev:write, sandbox:exec, media:*) — un run autonome ne doit pas
// muter l'extérieur par simple grant ; ces outils échouent sur scope (défaut sûr).
const AGENTIC_READ_SCOPES: readonly string[] = [
  "web:read",
  "web:search",
  "fs:read",
  "fs:write",
  "gh:read",
  "browser:read",
  "gmail:read",
  "llm:local",
];

// Serveurs JAMAIS auto-activés pour une boucle autonome : exécution de code
// (e2b, e2b_sandbox) et interaction navigateur (browser_agent). Certains de leurs
// outils ont des required_scopes vides → une fois le serveur activé, le gate de
// scope ne les retient plus, et un run autonome pourrait exécuter du code / piloter
// un navigateur sans clic Bibi (cross-review grok). On les laisse désactivés :
// Bibi les active explicitement pour la conv s'il le veut.
const AGENTIC_EXCLUDED_SERVERS: ReadonlySet<string> = new Set([
  "e2b",
  "e2b_sandbox",
  "browser_agent",
]);

/**
 * Active les serveurs gateway (hors exec/navigateur) + accorde les scopes LECTURE
 * pour la conversation d'un run agentique. Sans ça, la conv fraîche (agentic:<uuid>)
 * n'a aucun serveur activé → safetyVerdict refuse tous les appels d'outils. Les
 * écritures externes échouent sur scope (défaut sûr) ; les vrais gates restent
 * (requires_confirm, ASI01, patterns d'args). fs:write est confiné au workspace
 * per-conv.
 */
export function enableAgenticToolServers(conversation_id: string): void {
  for (const server of listKnownServers()) {
    if (AGENTIC_EXCLUDED_SERVERS.has(server)) continue;
    setServerStateForConv(conversation_id, server, {
      enabled: true,
      grantedScopes: [...AGENTIC_READ_SCOPES],
    });
  }
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

// Dry-run : on n'exécute aucun outil réel, on renvoie un résultat synthétique
// que le modèle observe. Permet de voir le PLAN d'actions sans side-effect.
const mockDispatch: LoopDispatchFn = async (tool_id, args) => ({
  ok: true,
  data: { mock: true, tool_id, echoed_args: args, note: "test_mode dry-run (aucun appel réel)" },
});

/** Vue allégée pour le listing (sans messages/pending, potentiellement lourds). */
function toSummary(r: AgenticRunRow): Record<string, unknown> {
  return {
    id: r.id,
    conversation_id: r.conversation_id,
    goal: r.goal,
    model: r.model,
    status: r.status,
    pending_tool_id: r.pending_tool_id,
    confirm_id: r.confirm_id,
    iterations: r.iterations,
    tool_calls: r.tool_calls,
    test_mode: r.test_mode,
    final_text: r.final_text,
    error: r.error,
    created_at: r.created_at,
    updated_at: r.updated_at,
    finished_at: r.finished_at,
  };
}

export function registerAgenticRoutes(app: FastifyInstance): void {
  app.post("/api/agentic/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string; test_mode?: boolean; max_iterations?: number };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const test_mode = b.test_mode === true;
    if (!isAgenticLoopEnabled() && !test_mode) {
      return reply.code(403).send({
        ok: false,
        error:
          "boucle agentique désactivée (agentic.loop.enabled=false). " +
          "Passe test_mode=true pour un dry-run, ou active le flag (décision Bibi).",
      });
    }

    const driver = resolveDriver();
    if (!driver) {
      return reply.code(503).send({
        ok: false,
        error: "aucune clé OPENROUTER_API_KEY — driver agentique indisponible.",
      });
    }

    const user_id = userIdFromReq(req);
    const conversation_id = `agentic:${randomUUID()}`;
    const maxIterations =
      typeof b.max_iterations === "number" ? Math.max(1, Math.min(20, b.max_iterations)) : undefined;

    // Active les serveurs d'outils pour la conv (sinon tous les appels sont
    // refusés). Inutile en test_mode (dispatch mocké, aucun side-effect).
    if (!test_mode) enableAgenticToolServers(conversation_id);

    // L1.3 — persiste le run (trace + reprise éventuelle).
    const run = createRun({ user_id, conversation_id, goal: b.goal, model: driver.model, test_mode });

    const result = await runAgenticLoop({
      goal: b.goal,
      user_id,
      conversation_id,
      driver,
      maxIterations,
      test_mode,
      dispatch: test_mode ? mockDispatch : undefined,
      recorder: dbRecorder(run.id),
    });

    return reply.send({ ...result, run_id: run.id, conversation_id, model: driver.model });
  });

  // L1.3 — listing des runs (panneau cockpit "Agentic Runs").
  app.get("/api/agentic/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    const runs = listRuns(userIdFromReq(req), limit).map(toSummary);
    return reply.send({ ok: true, runs });
  });

  app.get("/api/agentic/runs/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    return reply.send({ ok: true, run: toSummary(run), events: listEvents(id) });
  });

  // L1.2 — approuve/refuse une pause needs_confirm et REPREND la boucle.
  app.post("/api/agentic/runs/:id/approve", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const b = (req.body ?? {}) as { decision?: "approved" | "denied" | "approve" | "reject" };
    const user_id = userIdFromReq(req);

    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== user_id) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    if (run.status !== "needs_confirm" || !run.confirm_id || !run.pending) {
      return reply.code(400).send({
        ok: false,
        error: `run status=${run.status} sans pause à approuver`,
      });
    }

    // FAIL-CLOSED (fix audit) : helper partagé — n'approuve que sur "approved"/
    // "approve" explicite (avant : tout sauf "denied"/"reject" → approved, donc
    // un POST vide reprenait une action high-risk en pause).
    const decision = normalizeApprovalDecision(b.decision);

    // Résout le driver AVANT de consommer le confirm (fix audit) : la reprise
    // (approuvée comme refusée) a besoin du driver. Si on consommait le confirm
    // d'abord puis tombait en 503 driver, le retry échouerait en "already
    // approved" et le run resterait coincé en needs_confirm. Check instantané
    // (env), aucune dépendance à l'état du run.
    const driver = resolveDriver();
    if (!driver) {
      return reply.code(503).send({ ok: false, error: "driver agentique indisponible (clé OpenRouter)." });
    }

    // Consomme le pending_confirm (state machine human-confirm) — même API que
    // /api/tools/confirm et /api/workflows/:id/approve.
    const dec = decideConfirm(run.confirm_id, user_id, decision);
    if (!dec.ok) {
      return reply.code(400).send({ ok: false, error: dec.error, final: dec.final });
    }

    // Reprend la boucle depuis l'état persisté.
    const result = await resumeAgenticLoop({
      user_id,
      conversation_id: run.conversation_id,
      driver,
      messages: run.messages,
      pending: run.pending,
      headDecision: decision,
      recorder: dbRecorder(run.id),
    });

    // Si la reprise n'a pas re-pausé, nettoie l'état de pause résiduel.
    if (result.status !== "needs_confirm") {
      updateRun(run.id, { confirm_id: null, pending: null });
    }

    return reply.send({ ...result, run_id: run.id, decision });
  });
}
