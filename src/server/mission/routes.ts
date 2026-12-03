// Routes « Confier un projet » (contrat : types.ts). Une mission occupe le tour de sa discussion :
// le bouton Stop habituel l'arrête aussi, et aucun autre tour ne démarre pendant qu'elle travaille.
import type { FastifyInstance } from "fastify";
import { createConversation, getConversation, insertMessage } from "../db.ts";
import type { Emit } from "../protocol.ts";
import { missionDeps } from "./branchement.ts";
import { answerMission, getMission, listMissions, runMission } from "./index.ts";
import type { Mission, MissionAnswer, MissionDeps } from "./types.ts";

export interface MissionRoutesOptions {
  emit: Emit;
  /** Tours en cours, par discussion (app.ts) : partagés avec les envois et le bouton Stop. */
  controllers: Map<string, AbortController>;
  /** Tests : remplace les vraies IA. */
  deps?: (conversationId: string) => MissionDeps;
}

const BUSY = "Boby travaille déjà dans cette discussion. Attendez la fin ou arrêtez-le d'abord.";
const STOP_WAIT_MS = 4_500;

function parseAnswer(body: unknown): MissionAnswer | null {
  const b = (body ?? {}) as { kind?: unknown; text?: unknown };
  if (b.kind === "ok") return { kind: "ok" };
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if ((b.kind === "change" || b.kind === "reply") && text.length >= 1 && text.length <= 4000) return { kind: b.kind, text };
  return null;
}

export function registerMissionRoutes(app: FastifyInstance, opts: MissionRoutesOptions): void {
  const depsFor = opts.deps ?? ((conversationId: string) => missionDeps(opts.emit, conversationId));
  const running = new Map<string, Promise<Mission>>();

  /** Tient le tour de la discussion jusqu'à la fin du travail. */
  const hold = (missionId: string, conversationId: string, ctrl: AbortController, done: Promise<Mission>): void => {
    running.set(missionId, done);
    void done.finally(() => {
      running.delete(missionId);
      if (opts.controllers.get(conversationId) === ctrl) opts.controllers.delete(conversationId);
      opts.emit({ type: "turn.complete", conversationId });
    });
  };

  app.post("/api/missions", async (req, reply) => {
    const body = (req.body ?? {}) as { request?: unknown; conversationId?: unknown };
    const request = typeof body.request === "string" ? body.request.trim() : "";
    if (request.length < 3 || request.length > 4000) return reply.code(400).send({ error: "Décrivez en une ou quelques phrases ce que vous voulez." });
    let conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
    if (conversationId && !getConversation(conversationId)) return reply.code(404).send({ error: "Discussion introuvable." });
    if (conversationId && opts.controllers.has(conversationId)) return reply.code(409).send({ error: BUSY });
    const deps = depsFor(conversationId || "nouvelle");
    if (!deps.participants().some((p) => p.supportsAtelier)) {
      return reply.code(503).send({ error: "Boby ne peut pas construire sur cet ordinateur pour l'instant : ni Claude ni Codex n'est disponible. Ouvrez l'un des deux une fois pour le connecter, puis réessayez." });
    }
    if (!conversationId) conversationId = createConversation(request.slice(0, 60), "boby").id;
    const ctrl = new AbortController();
    opts.controllers.set(conversationId, ctrl);
    try {
      const user = insertMessage({ conversation_id: conversationId, role: "user", author_id: "user", author_name: "Vous", tier: 1, content: request, status: "done", meta: { mode: "boby", mission: true } });
      opts.emit({ type: "message.created", message: user });
      const { mission, done } = runMission({ conversationId, request, deps: depsFor(conversationId), signal: ctrl.signal });
      hold(mission.id, conversationId, ctrl, done);
      return reply.code(201).send({ mission });
    } catch (err) {
      if (opts.controllers.get(conversationId) === ctrl) opts.controllers.delete(conversationId);
      return reply.code(409).send({ error: err instanceof Error ? err.message : BUSY });
    }
  });

  app.get("/api/missions", async () => ({ missions: listMissions() }));

  app.get("/api/missions/:id", async (req, reply) => {
    const mission = getMission((req.params as { id: string }).id);
    return mission ? { mission } : reply.code(404).send({ error: "Projet introuvable." });
  });

  app.post("/api/missions/:id/stop", async (req, reply) => {
    const mission = getMission((req.params as { id: string }).id);
    if (!mission) return reply.code(404).send({ error: "Projet introuvable." });
    const done = running.get(mission.id);
    if (done) {
      opts.controllers.get(mission.conversationId)?.abort();
      await Promise.race([done, new Promise((r) => setTimeout(r, STOP_WAIT_MS))]);
    }
    return { mission: getMission(mission.id) };
  });

  app.post("/api/missions/:id/answer", async (req, reply) => {
    const mission = getMission((req.params as { id: string }).id);
    if (!mission) return reply.code(404).send({ error: "Projet introuvable." });
    const answer = parseAnswer(req.body);
    if (!answer) return reply.code(400).send({ error: "Réponse incomprise : « C'est bon », ou écrivez ce qu'il faut changer." });
    if (opts.controllers.has(mission.conversationId)) return reply.code(409).send({ error: BUSY });
    const ctrl = new AbortController();
    opts.controllers.set(mission.conversationId, ctrl);
    try {
      if (answer.kind !== "ok") {
        const user = insertMessage({ conversation_id: mission.conversationId, role: "user", author_id: "user", author_name: "Vous", tier: 1, content: answer.text, status: "done", meta: { mode: "boby", mission: true } });
        opts.emit({ type: "message.created", message: user });
      }
      const result = answerMission(mission.id, answer, { deps: depsFor(mission.conversationId), signal: ctrl.signal });
      if (result.done) hold(mission.id, mission.conversationId, ctrl, result.done);
      else opts.controllers.delete(mission.conversationId);
      return { mission: result.mission };
    } catch (err) {
      if (opts.controllers.get(mission.conversationId) === ctrl) opts.controllers.delete(mission.conversationId);
      return reply.code(409).send({ error: err instanceof Error ? err.message : BUSY });
    }
  });
}
