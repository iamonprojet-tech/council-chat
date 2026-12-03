// Routes « Confier un projet » (contrat : types.ts). Une mission occupe le tour de sa discussion :
// le bouton Stop habituel l'arrête aussi, et aucun autre tour ne démarre pendant qu'elle travaille.
import type { FastifyInstance, FastifyReply } from "fastify";
import { hasModel } from "../connectors/model_catalog.ts";
import { runWithTurnModels } from "../connectors/turn_models.ts";
import { derivesFromAttachment } from "../conversation_files.ts";
import { createConversation, db, getConversation, insertMessage, listMessages } from "../db.ts";
import { log } from "../logger.ts";
import type { Emit } from "../protocol.ts";
import { attendreTourLache } from "./conducteur.ts";
import { ilSuffitDAttendre, limiteAtteinte, missionDeps } from "./branchement.ts";
import { answerMission, getMission, listMissions, runMission, verifierReponse } from "./index.ts";
import { MissionRefused, RUNNING, plusRecenteDe, saveMission } from "./store.ts";
import type { Mission, MissionAnswer, MissionDeps } from "./types.ts";

/** Seul un refus voulu (MissionRefused) montre son message ; toute autre erreur reste dans le journal du serveur. */
function repondreErreur(reply: FastifyReply, err: unknown, scope: string): FastifyReply {
  if (err instanceof MissionRefused) return reply.code(409).send({ error: err.message });
  log("error", { scope, error: err instanceof Error ? err.message : String(err) });
  return reply.code(500).send({ error: "Une erreur est survenue de mon côté. Réessayez dans un instant." });
}

export interface MissionRoutesOptions {
  emit: Emit;
  /** Tours en cours, par discussion (app.ts) : partagés avec les envois et le bouton Stop. */
  controllers: Map<string, AbortController>;
  /** Tests : remplace les vraies IA. */
  deps?: (conversationId: string) => MissionDeps;
}

const BUSY = "Boby travaille déjà dans cette discussion. Attendez la fin ou arrêtez-le d'abord.";
const ECRITURE = "Je n'ai pas pu enregistrer votre demande : le travail est arrêté, votre projet est gardé. Réessayez dans un instant.";
const STOP_WAIT_MS = 4_500;
/** Pourquoi l'IA qui construit est indisponible, quand il suffit d'attendre. */
const enPause = (id?: string): string => (limiteAtteinte(id)
  ? "L'IA qui construit est en pause pour le moment (limite d'utilisation atteinte). Réessayez dans quelques minutes."
  : "L'IA qui construit est momentanément indisponible. Réessayez dans quelques minutes.");
/** Refus 503 quand aucune IA ne peut construire (en route d'entrée, ou si la pause tombe entre deux appels). */
const sansIA = (): string => (ilSuffitDAttendre()
  ? enPause()
  : "Boby ne peut pas construire sur cet ordinateur pour l'instant : ni Claude ni Codex n'est disponible. Ouvrez l'un des deux une fois pour le connecter, puis réessayez.");
const CONFINEE = "Cette discussion contient une pièce jointe : Boby n'y construit pas de projet. Ouvrez une nouvelle discussion pour confier un projet.";

/** Modèles choisis dans l'interface (id d'IA → modèle) ; null si la liste est invalide. */
/** Modèles choisis dans l'interface : seuls les choix encore proposés sont gardés ; un choix périmé ne bloque jamais un projet. */
function parseModels(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [id, model] of Object.entries(raw)) if (typeof model === "string" && hasModel(id, model)) out[id] = model;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseAnswer(body: unknown): MissionAnswer | null {
  const b = (body ?? {}) as { kind?: unknown; text?: unknown };
  if (b.kind === "ok") return { kind: "ok" };
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if ((b.kind === "change" || b.kind === "reply") && text.length >= 1 && text.length <= 4000) return { kind: b.kind, text };
  return null;
}

export function registerMissionRoutes(app: FastifyInstance, opts: MissionRoutesOptions): void {
  const depsFor = opts.deps ?? ((conversationId: string) => missionDeps(opts.emit, conversationId));
  const running = new Map<string, Promise<unknown>>();

  /** Tient le tour de la discussion jusqu'à la fin du travail. */
  const hold = (missionId: string, conversationId: string, ctrl: AbortController, done: Promise<Mission>): void => {
    const settled = done.catch((err) => {
      // Écriture en base impossible : la mission ne doit pas rester « en cours » (elle bloquerait la discussion).
      log("error", { scope: "mission.final", mission: missionId, error: err instanceof Error ? err.message : String(err) });
      try {
        const m = getMission(missionId);
        if (m && (RUNNING as readonly string[]).includes(m.state)) saveMission({ ...m, state: "interrupted", live: "Interrompu", error: "Une erreur m'a empêché de terminer. Votre projet est gardé tel quel ; écrivez « continue » pour reprendre.", updatedAt: new Date().toISOString() });
      } catch { /* la base est encore en panne : le redémarrage remettra la mission en ordre */ }
    });
    running.set(missionId, settled); // ne rejette jamais : « Arrêter » n'attend pas une promesse en échec
    // L'état final est déjà montré ; la discussion reste occupée tant qu'un tour lâché peut encore écrire.
    void settled.then(() => attendreTourLache(conversationId)).finally(() => {
      running.delete(missionId);
      if (opts.controllers.get(conversationId) === ctrl) opts.controllers.delete(conversationId);
      opts.emit({ type: "turn.complete", conversationId });
    });
  };

  app.post("/api/missions", async (req, reply) => {
    const body = (req.body ?? {}) as { request?: unknown; conversationId?: unknown; models?: unknown };
    const request = typeof body.request === "string" ? body.request.trim() : "";
    if (request.length < 3 || request.length > 4000) return reply.code(400).send({ error: "Décrivez en une ou quelques phrases ce que vous voulez." });
    let conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
    if (conversationId && !getConversation(conversationId)) return reply.code(404).send({ error: "Discussion introuvable." });
    if (conversationId && opts.controllers.has(conversationId)) return reply.code(409).send({ error: BUSY });
    if (conversationId && derivesFromAttachment(listMessages(conversationId))) return reply.code(409).send({ error: CONFINEE });
    const models = parseModels(body.models);
    const deps = depsFor(conversationId || "nouvelle");
    if (!deps.participants().some((p) => p.supportsAtelier)) {
      return reply.code(503).send({ error: sansIA() });
    }
    const neuve = !conversationId;
    if (neuve) conversationId = createConversation(request.slice(0, 60), "boby").id;
    const ctrl = new AbortController();
    opts.controllers.set(conversationId, ctrl);
    let lance = false;
    try {
      // La mission est validée d'abord : un refus ne laisse aucun message dans le fil (le travail, lui, ne démarre qu'après ce bloc).
      const { mission, done } = runWithTurnModels(models, () => runMission({ conversationId, request, deps: depsFor(conversationId), signal: ctrl.signal }));
      hold(mission.id, conversationId, ctrl, done);
      lance = true;
      const user = insertMessage({ conversation_id: conversationId, role: "user", author_id: "user", author_name: "Vous", tier: 1, content: request, status: "done", meta: { mode: "boby", mission: true } });
      opts.emit({ type: "message.created", message: user });
      return reply.code(201).send({ mission });
    } catch (err) {
      // Travail déjà lancé (le message n'a pas pu être écrit) : on l'arrête, hold() rend le tour à la fin.
      if (lance) { ctrl.abort(); return reply.code(500).send({ error: ECRITURE }); }
      if (opts.controllers.get(conversationId) === ctrl) opts.controllers.delete(conversationId);
      // Refus tardif : la discussion créée pour l'occasion ne reste pas, vide, dans la liste.
      if (neuve) try { db.prepare("DELETE FROM conversations WHERE id = ?").run(conversationId); } catch { /* elle restera, vide */ }
      if (err instanceof MissionRefused && !depsFor(conversationId).participants().some((p) => p.supportsAtelier)) return reply.code(503).send({ error: sansIA() });
      return repondreErreur(reply, err, "mission.start");
    }
  });

  app.get("/api/missions", async () => ({ missions: listMissions() }));

  app.get("/api/missions/:id", async (req, reply) => {
    const mission = getMission((req.params as { id: string }).id);
    if (!mission) return reply.code(404).send({ error: "Projet introuvable." });
    const plusRecente = plusRecenteDe(mission); // l'aperçu de la discussion est alors celui de cette autre mission
    return { mission: plusRecente ? { ...mission, remplaceePar: plusRecente } : mission };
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
    if (answer.kind !== "ok" && derivesFromAttachment(listMessages(mission.conversationId))) return reply.code(409).send({ error: CONFINEE }); // « C'est bon » ne lance aucune IA : toujours permis
    const models = parseModels((req.body as { models?: unknown } | null)?.models);
    // L'IA qui construit est en pause : on le dit tout de suite, sans lancer un cycle qui s'arrêterait aussitôt.
    // Les refus clairs (déjà validé, projet remplacé…) passent d'abord ; puis pause, ou IA déconnectée (à reconnecter, pas à attendre).
    if (answer.kind !== "ok") {
      try { verifierReponse(mission.id, answer); } catch (err) { return repondreErreur(reply, err, "mission.answer"); }
      if (!depsFor(mission.conversationId).participants().some((p) => p.id === mission.builder.id)) {
        return reply.code(503).send({ error: ilSuffitDAttendre(mission.builder.id) ? enPause(mission.builder.id) : `${mission.builder.name} n'est plus connecté ou activé. Reconnectez-le dans les réglages, puis réessayez.` });
      }
    }
    const ctrl = new AbortController();
    opts.controllers.set(mission.conversationId, ctrl);
    let lance = false;
    try {
      // Réponse validée d'abord : un refus (projet déjà validé, autre projet en cours) ne laisse aucun message dans le fil.
      const result = runWithTurnModels(models, () => answerMission(mission.id, answer, { deps: depsFor(mission.conversationId), signal: ctrl.signal }));
      if (result.done) { hold(mission.id, mission.conversationId, ctrl, result.done); lance = true; }
      else opts.controllers.delete(mission.conversationId);
      if (answer.kind !== "ok") {
        const user = insertMessage({ conversation_id: mission.conversationId, role: "user", author_id: "user", author_name: "Vous", tier: 1, content: answer.text, status: "done", meta: { mode: "boby", mission: true } });
        opts.emit({ type: "message.created", message: user });
      }
      return { mission: result.mission };
    } catch (err) {
      if (lance) { ctrl.abort(); return reply.code(500).send({ error: ECRITURE }); }
      if (opts.controllers.get(mission.conversationId) === ctrl) opts.controllers.delete(mission.conversationId);
      return repondreErreur(reply, err, "mission.answer");
    }
  });
}
