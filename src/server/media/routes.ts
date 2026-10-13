// PR-OMEGA PR-2 v0.87.0 — Routes /api/media/*.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  listAllModels,
  listImageModels,
  listVideoModels,
  getModel,
} from "./catalog.ts";
import {
  generate,
  getGeneration,
  listGenerations,
} from "./service.ts";
import { getBudget, setCaps } from "./budget.ts";
import { readMediaBlob } from "./storage.ts";

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerMediaRoutes(app: FastifyInstance): void {
  // Modèles disponibles
  app.get("/api/media/models", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { type?: "image" | "video" };
    if (q.type === "image") return reply.send({ ok: true, models: listImageModels() });
    if (q.type === "video") return reply.send({ ok: true, models: listVideoModels() });
    return reply.send({ ok: true, models: listAllModels() });
  });

  app.get(
    "/api/media/models/:id",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const m = getModel(id);
      if (!m) return reply.code(404).send({ ok: false, error: "model not found" });
      return reply.send({ ok: true, model: m });
    },
  );

  // Budget
  app.get("/api/media/budget", async (req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ ok: true, budget: getBudget(userIdFromReq(req)) });
  });

  app.post("/api/media/budget", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { daily_cap_usd?: number; monthly_cap_usd?: number };
    return reply.send({
      ok: true,
      budget: setCaps(userIdFromReq(req), b),
    });
  });

  // Génération
  app.post("/api/media/generate", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      model_id?: string;
      prompt?: string;
      negative_prompt?: string;
      duration_s?: number;
      resolution?: string;
      aspect_ratio?: string;
      seed?: number;
    };
    if (typeof b.model_id !== "string" || !b.model_id) {
      return reply.code(400).send({ ok: false, error: "model_id requis" });
    }
    if (typeof b.prompt !== "string" || b.prompt.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "prompt requis" });
    }
    try {
      // nosemgrep: javascript.express.security.express-wkhtml-injection.express-wkhtmltoimage-injection -- `generate()` est la génération d'image/vidéo via model_id (Higgsfield), aucun wkhtmltoimage/exec shell ; le prompt est un paramètre de modèle, pas une commande.
      const row = await generate({
        user_id: userIdFromReq(req),
        model_id: b.model_id,
        prompt: b.prompt,
        negative_prompt: b.negative_prompt,
        duration_s: b.duration_s,
        resolution: b.resolution,
        aspect_ratio: b.aspect_ratio,
        seed: b.seed,
      });
      return reply.send({ ok: true, generation: row });
    } catch (err) {
      const msg = (err as Error).message ?? "unknown";
      const code = msg.startsWith("provider unavailable:") ? 503 : msg.startsWith("budget:") ? 402 : msg.startsWith("unknown model") ? 404 : 500;
      return reply.code(code).send({ ok: false, error: msg });
    }
  });

  // List + détail
  app.get("/api/media/list", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    return reply.send({ ok: true, generations: listGenerations(userIdFromReq(req), limit) });
  });

  app.get("/api/media/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const g = getGeneration(id);
    if (!g) return reply.code(404).send({ ok: false, error: "generation not found" });
    // Ownership (fix audit IDOR) : getGeneration ne filtre pas par user_id → un
    // autre user authentifié pourrait lire une génération en devinant l'UUID.
    if (g.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "forbidden" });
    }
    return reply.send({ ok: true, generation: g });
  });

  // Download binaire
  app.get(
    "/api/media/:id/download",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const g = getGeneration(id);
      if (!g) return reply.code(404).send({ ok: false, error: "generation not found" });
      // Ownership (fix audit IDOR) : sinon n'importe quel user authentifié
      // télécharge le binaire d'autrui en devinant l'UUID.
      if (g.user_id !== userIdFromReq(req)) {
        return reply.code(403).send({ ok: false, error: "forbidden" });
      }
      if (g.status !== "done") {
        return reply.code(409).send({ ok: false, error: `status=${g.status}` });
      }
      const blob = readMediaBlob(id, g.media_type);
      if (!blob) {
        return reply.code(404).send({ ok: false, error: "blob not on disk (mock?)" });
      }
      const ct =
        g.media_type === "video"
          ? "video/mp4"
          : g.media_type === "audio"
            ? "audio/mpeg"
            : "image/jpeg";
      reply.header("Content-Type", ct);
      reply.header("Cache-Control", "private, max-age=3600");
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write -- blob binaire (image/vidéo/audio) avec Content-Type explicite non-HTML, pas de XSS réfléchi.
      return reply.send(blob);
    },
  );
}
