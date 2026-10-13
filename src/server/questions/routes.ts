// Spec 006 — API cockpit des questions à l'humain, sous l'auth session globale.
//
//   GET  /api/questions?status=pending&conversation_id=…  — bannière, Command Center
//   POST /api/questions/:id/answer { answer }              — réponse depuis le cockpit
//   GET  /api/questions/settings                           — réglages
//   POST /api/questions/settings { enabled?, auto_resume? }

import type { FastifyInstance } from "fastify";
import {
  answerQuestion,
  isAskHumanEnabled,
  isAutoResumeEnabled,
  listQuestions,
  setAskHumanEnabled,
  setAutoResumeEnabled,
  type QuestionStatus,
} from "./store.ts";

const STATUSES: ReadonlySet<string> = new Set(["pending", "answered", "expired"]);

export function registerQuestionsRoutes(app: FastifyInstance): void {
  app.get("/api/questions", async (req, reply) => {
    const q = req.query as { status?: unknown; conversation_id?: unknown; limit?: unknown };
    if (q.status !== undefined && !(typeof q.status === "string" && STATUSES.has(q.status))) {
      return reply.code(400).send({ ok: false, error: "status : pending, answered ou expired" });
    }
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    if (limit !== undefined && !Number.isInteger(limit)) {
      return reply.code(400).send({ ok: false, error: "limit : entier attendu" });
    }
    return {
      ok: true,
      questions: listQuestions({
        status: q.status as QuestionStatus | undefined,
        conversationId: typeof q.conversation_id === "string" && q.conversation_id ? q.conversation_id : undefined,
        limit,
      }),
    };
  });

  app.post("/api/questions/:id/answer", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { answer?: unknown };
    const verdict = answerQuestion(id, b.answer, { actor: "cockpit" });
    if (!verdict.ok) {
      const status = verdict.code === "not_found" ? 404 : verdict.code === "invalid_answer" ? 400 : 409;
      return reply.code(status).send({ ok: false, error: verdict.error });
    }
    return { ok: true, question: verdict.question, message: verdict.message, resumed: verdict.resumed };
  });

  app.get("/api/questions/settings", async () => ({
    ok: true,
    enabled: isAskHumanEnabled(),
    auto_resume: isAutoResumeEnabled(),
  }));

  app.post("/api/questions/settings", async (req, reply) => {
    const b = (req.body ?? {}) as { enabled?: unknown; auto_resume?: unknown };
    const hasEnabled = b.enabled !== undefined;
    const hasResume = b.auto_resume !== undefined;
    if (
      (!hasEnabled && !hasResume) ||
      (hasEnabled && typeof b.enabled !== "boolean") ||
      (hasResume && typeof b.auto_resume !== "boolean")
    ) {
      return reply.code(400).send({ ok: false, error: "champs 'enabled' et/ou 'auto_resume' (boolean) requis" });
    }
    if (hasEnabled) setAskHumanEnabled(b.enabled as boolean);
    if (hasResume) setAutoResumeEnabled(b.auto_resume as boolean);
    return { ok: true, enabled: isAskHumanEnabled(), auto_resume: isAutoResumeEnabled() };
  });
}
