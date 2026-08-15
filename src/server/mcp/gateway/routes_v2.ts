// PR-OMEGA PR-1 v0.86.0 — Routes /api/tools/* (gateway unifiée pour 10-IAs).
//
// Endpoints :
//   GET  /api/tools                       → list / search registry
//   GET  /api/tools/all                   → debug list sans filtre identité
//   GET  /api/tools/pending               → list pending confirms
//   POST /api/tools/confirm               → decide a pending confirm
//   GET  /api/tools/discover              → search catalogue MCP
//   GET  /api/tools/discover/:id          → détail candidat MCP
//   POST /api/tools/install               → planInstall + (si execute) performInstall
//   POST /api/tools/rollback              → désinstaller un auto-install
//   POST /api/tools/invoke                → wrapper safety+policy+invoke
//   POST /api/tools/credentials           → enregistre une clé de service hérité
//   POST /api/tools/test/:service_name    → teste un service hérité
//   GET  /api/tools/:tool_id              → détail d'un tool (catch-all à la fin)
//
// Toutes les routes sous /api/* sont gardées par l'auth session existante.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  listAll,
  searchEntries,
  getEntry,
  type ToolCategory,
  type ToolSource,
  type InstallStatus,
  type RiskLevel,
} from "./tools_registry.ts";
import {
  filterVisibleTools,
  policyVerdict,
  checkRateLimit,
  type AgentIdentity,
} from "./policy.ts";
import {
  createPendingConfirm,
  decideConfirm,
  getPendingConfirm,
  consumeApprovedConfirm,
  listPendingForUser,
  verifyArgsSignature,
} from "./human_confirm.ts";
import { listCatalog, searchCatalog, getCandidate } from "./discovery.ts";
import { performInstall, rollbackInstall, planInstall } from "./install.ts";
import { storeCredential, getCredentialValue } from "./credentials.ts";
import { testConnection } from "../../integrations/service.ts";
import {
  auditShadowGatewayComparison,
  callTool,
  consumeReceiptGuardedEngineDispatchContextCheck,
  continuityGatewayContextError,
} from "./gateway.ts";
import type { McpServerId } from "./types.ts";
import { resolveContinuityMissionId } from "../../continuity/policy.ts";
import { insertAuditEvent } from "../../db.ts";
// Brief 1 v0.90.0 / Codex BLOQUANT — bridge dispatcher → integrations service.
// Permet à /api/tools/invoke de router slack.*, telegram.*, pennylane.*
// (live integrations) sans devoir créer un ToolAdapter par intégration.
import { invokeTool as invokeIntegrationTool } from "../../integrations/service.ts";
// Live integrations dispatchables via /api/tools/invoke. P1 v1 : la liste
// vit dans workflows/dispatch.ts (source unique partagée avec executor +
// boucle agentique). Pour passer "wired"→"live", ajouter le spec_id là-bas
// + implémenter la branche dans integrations/service.ts.
import { LIVE_INTEGRATIONS } from "../../workflows/dispatch.ts";

function isMcpServerId(s: unknown): s is McpServerId {
  return (
    s === "tavily" ||
    s === "filesystem" ||
    s === "github" ||
    s === "gmail" ||
    s === "playwright" ||
    s === "e2b" ||
    s === "e2b_sandbox" ||
    s === "boby_local" ||
    s === "perplexity" ||
    s === "browser_agent"
  );
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

function agentIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-agent"];
  if (typeof h === "string" && h.length > 0) return h;
  return "human";
}

export function registerToolsV2Routes(app: FastifyInstance): void {
  app.get("/api/tools", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as {
      query?: string;
      category?: string;
      source?: string;
      install_status?: string;
      max_risk?: string;
    };
    const identity: AgentIdentity = {
      user_id: userIdFromReq(req),
      agent_id: agentIdFromReq(req),
    };
    const filters: {
      query?: string;
      category?: ToolCategory;
      source?: ToolSource;
      install_status?: InstallStatus;
      max_risk?: RiskLevel;
    } = {};
    if (q.query) filters.query = q.query;
    if (q.category) filters.category = q.category as ToolCategory;
    if (q.source) filters.source = q.source as ToolSource;
    if (q.install_status) filters.install_status = q.install_status as InstallStatus;
    if (q.max_risk) filters.max_risk = q.max_risk as RiskLevel;

    const scored = searchEntries(filters);
    const visible = filterVisibleTools(
      identity,
      scored.map((s) => s.entry),
    );
    const visibleIds = new Set(visible.map((v) => v.tool_id));
    return reply.send({
      ok: true,
      total: visible.length,
      tools: scored
        .filter((s) => visibleIds.has(s.entry.tool_id))
        .map((s) => ({ ...s.entry, score: s.score })),
    });
  });

  app.get("/api/tools/all", async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ ok: true, tools: listAll() });
  });

  /**
   * Catalogue tools_registry mappé à la shape `ToolRegistryItem` attendue par
   * l'admin Connecteurs (section « Clés API héritées »). `?status=` filtre sur
   * install_status. Route STATIQUE → prime sur le catch-all `/api/tools/:tool_id`
   * (qui renvoyait 404 « tool not found » sur `registry`). Endpoint fantôme
   * référencé par l'UI depuis v0.96 mais jamais câblé côté serveur jusqu'ici.
   */
  app.get(
    "/api/tools/registry",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const status = (req.query as { status?: string }).status;
      const tools = listAll()
        .filter((e) => !status || e.install_status === status)
        .map((e) => ({
          id: e.tool_id,
          server_id: e.server_id,
          name: e.tool_id,
          description: e.description,
          status: e.install_status === "ready" ? "ready" : "pending",
        }));
      return reply.send({ ok: true, tools });
    },
  );

  app.get("/api/tools/pending", async (req: FastifyRequest, reply: FastifyReply) => {
    const uid = userIdFromReq(req);
    return reply.send({ ok: true, pending: listPendingForUser(uid) });
  });

  app.post("/api/tools/confirm", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      confirm_id?: string;
      decision?: "approved" | "denied";
    };
    if (typeof b.confirm_id !== "string" || !b.confirm_id) {
      return reply.code(400).send({ ok: false, error: "confirm_id requis" });
    }
    if (b.decision !== "approved" && b.decision !== "denied") {
      return reply.code(400).send({ ok: false, error: "decision invalide" });
    }
    const r = decideConfirm(b.confirm_id, userIdFromReq(req), b.decision);
    return reply.code(r.ok ? 200 : 400).send(r);
  });

  app.get("/api/tools/discover", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = (req.query as { query?: string }).query;
    const results = q && q.length > 0 ? searchCatalog(q) : listCatalog();
    return reply.send({
      ok: true,
      query: q ?? null,
      candidates: results,
    });
  });

  app.get(
    "/api/tools/discover/:id",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const cand = getCandidate(id);
      if (!cand) return reply.code(404).send({ ok: false, error: "candidate not found" });
      return reply.send({ ok: true, candidate: cand });
    },
  );

  app.post("/api/tools/install", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      candidate_id?: string;
      execute?: boolean;
      force?: boolean;
    };
    if (typeof b.candidate_id !== "string" || !b.candidate_id) {
      return reply.code(400).send({ ok: false, error: "candidate_id requis" });
    }
    const uid = userIdFromReq(req);
    try {
      if (!b.execute) {
        const plan = planInstall(b.candidate_id);
        return reply.send({ ok: true, dry_run: true, plan });
      }
      const result = performInstall(b.candidate_id, {
        user_id: uid,
        execute: true,
        force: b.force === true,
      });
      return reply.code(result.ok ? 200 : 400).send(result);
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: (err as Error).message,
      });
    }
  });

  app.post("/api/tools/rollback", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { candidate_id?: string };
    if (typeof b.candidate_id !== "string" || !b.candidate_id) {
      return reply.code(400).send({ ok: false, error: "candidate_id requis" });
    }
    const uid = userIdFromReq(req);
    const ok = rollbackInstall(b.candidate_id, uid);
    return reply.send({ ok });
  });

  app.post("/api/tools/invoke", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      tool_id?: string;
      args?: Record<string, unknown>;
      conversation_id?: string;
      confirm_id?: string;
    };
    if (typeof b.tool_id !== "string" || b.tool_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "tool_id requis" });
    }
    if (typeof b.conversation_id !== "string" || b.conversation_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "conversation_id requis" });
    }
    const args = b.args ?? {};

    // Préflight continuity avant policy/rate/confirm. Flag OFF, ou conv non
    // engine : aucun lookup supplémentaire et ordre historique inchangé.
    const continuityError = continuityGatewayContextError({
      conversationId: b.conversation_id,
      tool: b.tool_id,
      args,
    });
    if (continuityError) {
      const continuityEntry = getEntry(b.tool_id);
      if (continuityEntry && LIVE_INTEGRATIONS.has(continuityEntry.server_id)) {
        insertAuditEvent("continuity.dispatch.refused", "continuity", {
          mission_id: (() => {
            const resolved = resolveContinuityMissionId({ conversation_id: b.conversation_id });
            return resolved.ok ? resolved.mission_id : null;
          })(),
          run_id: null,
          action_id: null,
          tool_id: b.tool_id,
          reason: continuityError,
          boundary: "api.tools.invoke.live_integration",
        });
        return reply.code(403).send({ ok: false, error: continuityError });
      }
    }

    const identity: AgentIdentity = {
      user_id: userIdFromReq(req),
      agent_id: agentIdFromReq(req),
    };

    const policy = policyVerdict(identity, b.tool_id);
    if (!policy.allow) {
      return reply.code(403).send({
        ok: false,
        error: `policy: ${policy.reason}`,
        requires_confirm: policy.requires_confirm,
      });
    }

    const rl = checkRateLimit(identity.user_id, b.tool_id);
    if (!rl.allow) {
      return reply.code(429).send({
        ok: false,
        error: `rate limit exceeded (${rl.calls_in_window}/min)`,
      });
    }

    const entry = getEntry(b.tool_id);
    if (!entry) {
      return reply.code(404).send({ ok: false, error: "tool not in registry" });
    }

    if (policy.requires_confirm) {
      if (!b.confirm_id) {
        const pending = createPendingConfirm({
          user_id: identity.user_id,
          tool_id: b.tool_id,
          args,
          risk_level: entry.risk_level,
          reason:
            entry.capabilities.includes("monetary")
              ? "monetary action (cost/billing impact)"
              : entry.capabilities.includes("irreversible")
                ? "irreversible action"
                : "high risk tool",
        });
        return reply.code(202).send({
          ok: false,
          requires_confirm: true,
          confirm_id: pending.id,
          expires_at: pending.expires_at,
          risk_level: pending.risk_level,
          reason: pending.reason,
        });
      }
      const confirm = getPendingConfirm(b.confirm_id);
      if (!confirm) {
        return reply.code(404).send({ ok: false, error: "confirm_id not found" });
      }
      if (confirm.tool_id !== b.tool_id || confirm.user_id !== identity.user_id) {
        return reply.code(403).send({ ok: false, error: "confirm_id mismatch" });
      }
      if (confirm.status !== "approved") {
        return reply.code(403).send({
          ok: false,
          error: `confirm status=${confirm.status}`,
        });
      }
      if (!verifyArgsSignature(args, confirm.args_signature)) {
        return reply.code(403).send({
          ok: false,
          error: "args mismatch with original confirm",
        });
      }
      // CONSOMME le confirm AVANT le dispatch (fix audit replay) : single-use
      // atomique (approved → used). Un rejeu du même confirm_id obtient changes=0
      // → 403. Fail-closed : si non consommable, on ne dispatche pas.
      const consumed = consumeApprovedConfirm(b.confirm_id, identity.user_id);
      if (!consumed.ok) {
        return reply.code(403).send({ ok: false, error: consumed.error });
      }
    }

    // Brief 1 v0.90.0 — route les live integrations (slack/telegram/pennylane)
    // directement via integrations/service.ts. Pas besoin de ToolAdapter par
    // intégration : service.ts gère déjà credentials + dispatch interne.
    if (LIVE_INTEGRATIONS.has(entry.server_id)) {
      const continuityCheck = consumeReceiptGuardedEngineDispatchContextCheck({
        conversationId: b.conversation_id,
        tool: b.tool_id,
        args,
      });
      if (continuityCheck.error) {
        insertAuditEvent("continuity.dispatch.refused", "continuity", {
          mission_id: (() => {
            const resolved = resolveContinuityMissionId({ conversation_id: b.conversation_id });
            return resolved.ok ? resolved.mission_id : null;
          })(),
          run_id: null,
          action_id: null,
          tool_id: b.tool_id,
          reason: continuityCheck.error,
          boundary: "api.tools.invoke.live_integration",
        });
        return reply.code(403).send({ ok: false, error: continuityCheck.error });
      }
      let effectStarted = false;
      try {
        const r = await invokeIntegrationTool({
          user_id: identity.user_id,
          spec_id: entry.server_id,
          tool_name: b.tool_id,
          args,
          onEffectStarted: () => { effectStarted = true; },
        });
        auditShadowGatewayComparison(continuityCheck.shadow, {
          effect_started: effectStarted,
          actual_ok: r.ok,
          actual_status: r.ok ? 200 : 502,
        });
        return reply.code(r.ok ? 200 : 502).send({
          ok: r.ok,
          data: r.data,
          error: r.error,
          server: entry.server_id,
          tool: b.tool_id,
        });
      } catch (error) {
        auditShadowGatewayComparison(continuityCheck.shadow, {
          effect_started: effectStarted,
          actual_ok: false,
          actual_status: "threw",
        });
        throw error;
      }
    }

    if (!isMcpServerId(entry.server_id)) {
      return reply.code(502).send({
        ok: false,
        error: `server_id "${entry.server_id}" non encore supporté par dispatch (auto-installed)`,
      });
    }
    // Brief 1 v0.90.0 / Codex BLOQUANT #1 fix — passer le tool_id intact.
    // AVANT: on strippait le préfixe `<server>.` → `tavily.search` devenait
    // `search` et ne matchait plus l'adapter (findTool: tool.name === toolName).
    // MAINTENANT: les adapters tolèrent tous le full name (tavily strict,
    // boby_local strict, filesystem/github strippent le préfixe, playwright
    // utilise son propre schéma `browser:*` sans préfixe server_id).
    const result = await callTool({
      server: entry.server_id,
      tool: b.tool_id,
      args,
      conversationId: b.conversation_id,
    });
    return reply.code(result.status).send(result.body);
  });

  /**
   * Enregistre une clé pour un service hérité (section « Clés API héritées »).
   * L'UI appelle cet endpoint depuis v0.96 (`setToolCredential`) mais il n'a
   * jamais été câblé : le dialogue « Configurer » partait en 404 silencieux et
   * la clé n'était jamais stockée. Le chiffrement est délégué à
   * `storeCredential` (AES-GCM, table `tools_credentials`).
   */
  app.post(
    "/api/tools/credentials",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const b = (req.body ?? {}) as {
        service_name?: string;
        field_name?: string;
        value?: string;
      };
      if (typeof b.service_name !== "string" || !b.service_name) {
        return reply.code(400).send({ ok: false, error: "service_name requis" });
      }
      if (typeof b.field_name !== "string" || !b.field_name) {
        return reply.code(400).send({ ok: false, error: "field_name requis" });
      }
      if (typeof b.value !== "string" || b.value === "") {
        return reply.code(400).send({ ok: false, error: "value requise" });
      }
      storeCredential({
        user_id: userIdFromReq(req),
        service_name: b.service_name,
        field_name: b.field_name,
        value: b.value,
      });
      // La valeur n'est jamais renvoyée ni journalisée : seul le fait qu'elle
      // soit enregistrée l'est.
      return reply.send({ ok: true, service_name: b.service_name, field_name: b.field_name });
    },
  );

  /**
   * Teste un service hérité. `:service_name` est le `server_id` du registry
   * (l'UI groupe ses cartes par service, cf `groupByService`).
   *
   * Deux régimes, et le `detail` dit TOUJOURS lequel a tourné — sans ça un
   * simple « Service opérationnel » ferait passer une clé présente pour une
   * clé valide :
   *   - intégration live (slack/telegram/pennylane) → vrai appel réseau ;
   *   - sinon → vérification que la clé est stockée ET déchiffrable.
   *
   * Route STATIQUE déclarée avant le catch-all. Absente jusqu'ici : les ~28
   * boutons « Tester » partaient tous en 404.
   */
  app.post(
    "/api/tools/test/:service_name",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const sid = (req.params as { service_name?: string }).service_name ?? "";
      const uid = userIdFromReq(req);

      if (LIVE_INTEGRATIONS.has(sid)) {
        const r = await testConnection(uid, sid);
        return reply.code(r.ok ? 200 : 400).send({
          ok: r.ok,
          detail: r.ok ? "connexion vérifiée auprès du service" : (r.error ?? "échec de connexion"),
        });
      }

      const tools = listAll().filter((e) => e.server_id === sid);
      if (tools.length === 0) {
        return reply
          .code(404)
          .send({ ok: false, detail: `service « ${sid} » absent du registry` });
      }

      const key = getCredentialValue(uid, sid, "api_key");
      if (key === null) {
        return reply.code(400).send({
          ok: false,
          detail: "aucune clé enregistrée (ou clé illisible) — utilise « Configurer »",
        });
      }

      const ready = tools.filter((e) => e.install_status === "ready").length;
      return reply.send({
        ok: true,
        detail: `clé enregistrée et déchiffrable · ${ready}/${tools.length} outil(s) prêt(s) — connexion réseau non testée`,
      });
    },
  );

  // Catch-all à la fin pour éviter de masquer les autres /api/tools/*
  app.get(
    "/api/tools/:tool_id",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const tid = (req.params as { tool_id?: string }).tool_id ?? "";
      const entry = getEntry(tid);
      if (!entry) {
        return reply.code(404).send({ ok: false, error: "tool not found" });
      }
      const identity: AgentIdentity = {
        user_id: userIdFromReq(req),
        agent_id: agentIdFromReq(req),
      };
      const policy = policyVerdict(identity, tid);
      return reply.send({ ok: true, tool: entry, policy });
    },
  );
}
