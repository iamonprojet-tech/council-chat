import type { FastifyInstance } from "fastify";
import { auditSid, isAuthSessionActive, listActiveAuthSessions } from "../db.ts";
import { CodexConnection } from "./codex_connection.ts";
import { codexConnectionConfig } from "./codex-cli.ts";
import { invalidateCodexInference } from "./registry.ts";
import { codexConnectionGeneration } from "./codex_auth_epoch.ts";

/** Enregistré après les hooks privés de buildApp ; aucun callback public. */
export function registerCodexConnectionRoutes(app: FastifyInstance, supplied?: CodexConnection): void {
  const connection = supplied ?? new CodexConnection(invalidateCodexInference, {
    isOwnerActive: (owner) => listActiveAuthSessions().some((s) => auditSid(s.id) === owner),
  });
  for (const action of ["status", "start", "cancel"] as const) {
    app.route({
      method: action === "status" ? "GET" : "POST",
      url: `/api/connectors/codex/connection${action === "status" ? "" : `/${action}`}`,
      handler: async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        // Défense locale : même une registration hors buildApp ne publie pas de code.
        const sid = req.cookies?.hermes_session;
        if (!sid || !isAuthSessionActive(sid)) return reply.code(401).send({ ok: false, error: "Session Boby requise." });
        const body = req.body as { reconnect?: unknown } | null | undefined;
        if (action === "start" && body !== undefined && (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some((k) => k !== "reconnect") || (body.reconnect !== undefined && typeof body.reconnect !== "boolean"))) {
          return reply.code(400).send({ ok: false, error: "Demande de connexion invalide." });
        }
        try {
          const state = action === "start"
            ? await connection.start(auditSid(sid), body?.reconnect === true)
            : await connection[action](auditSid(sid));
          if (!isAuthSessionActive(sid)) {
            await connection.cancel(auditSid(sid));
            return reply.code(401).send({ ok: false, error: "Session Boby expirée." });
          }
          return { ok: true, ...state, machine: "Serveur Boby", ...codexConnectionConfig(), connection_generation: codexConnectionGeneration() };
        } catch {
          return reply.code(503).send({ ok: false, error: "Connexion Codex indisponible. Vérifiez le CLI sur le serveur et l'autorisation des codes temporaires dans ChatGPT, puis actualisez." });
        }
      },
    });
  }
  app.addHook("onClose", async () => { connection.close(); });
}
