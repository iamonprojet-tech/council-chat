// Spec 025 §7.4 et Inputs : routes humaines d'approbation du courtier. Gate `broker.enabled` (défaut OFF) : 404, et le module du
// courtier n'est pas chargé (aucune table, T-GATE-1). Session d'approbation = cookie de connexion interactive (`app.ts`), relue
// ici ; mutations : Origin exacte obligatoire (le filtre global accepte une requête sans Origin) et jeton CSRF lié à la session.
// L'aperçu et la cible résolue ne sortent que par ces routes ; un agent ne reçoit qu'un identifiant et un statut (adaptateur).
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { normalizeApprovalDecision } from "../approval_decision.ts";
import { getSetting, isInteractiveAuthSession } from "../db.ts";

export interface BrokerRouteDeps { originAllowed(origin: string | undefined): boolean; sessionId(req: FastifyRequest): string | undefined }
type Human = { b: typeof import("./broker.ts"); sid: string; user: string; id: string; body: Record<string, unknown> };

const userIdFromReq = (req: FastifyRequest): string => { // mono-utilisateur, même règle que les autres routes
  const h = req.headers["x-boby-user"];
  return typeof h === "string" && h.length > 0 ? h : "bibi";
};
const approver = (h: Human) => ({ user_id: h.user, session_id_hash: createHash("sha256").update(h.sid).digest("hex"), channel: "web" as const });

export function registerBrokerRoutes(app: FastifyInstance, deps: BrokerRouteDeps): void {
  const handle = (mutation: boolean, fn: (h: Human) => unknown) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (getSetting("broker.enabled") !== "1") return reply.code(404).send({ ok: false, error: "introuvable" });
    const sid = deps.sessionId(req);
    if (!sid || !isInteractiveAuthSession(sid)) return reply.code(403).send({ ok: false, error: "session" }); // ni script ni test
    const origin = req.headers.origin;
    if (mutation && !(typeof origin === "string" && origin !== "" && deps.originAllowed(origin))) {
      return reply.code(403).send({ ok: false, error: "origine" });
    }
    const b = await import("./broker.ts");
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (mutation && !b.csrfValid(sid, body.csrf)) return reply.code(403).send({ ok: false, error: "csrf" });
    try {
      return reply.send({ ok: true, ...(await fn({ b, sid, user: userIdFromReq(req), id: (req.params as { id?: string }).id ?? "", body }) as object) });
    } catch (err) {
      // Motif du vocabulaire fermé seulement ; toute autre erreur (charge, cible non commentable) reste opaque.
      const code = err instanceof b.BrokerRefusal ? err.code : "proposition_refusee";
      return reply.code(code === "introuvable" ? 404 : code === "texte_refuse" || code === "proposition_refusee" ? 422 : 409)
        .send({ ok: false, error: code, ...(code === "conflit" ? { message: "La proposition a changé, relisez-la." } : {}) });
    }
  };

  app.get("/api/broker/effects", handle(false, (h) => ({ effects: h.b.listEffectsForHuman(h.user), csrf: h.b.csrfFor(h.sid) })));
  app.get("/api/broker/effects/:id", handle(false, async (h) => ({ effect: await h.b.getEffectForHuman(h.id, h.user), csrf: h.b.csrfFor(h.sid) })));
  // B2 : la décision porte l'empreinte complète et la version de rendu affichées ; une différence répond 409.
  app.post("/api/broker/effects/:id/decision", handle(true, (h) => {
    const { shown_envelope_hash: hash, render_version: version } = h.body;
    const { status } = h.b.decideEffect({ effect_id: h.id, approver: approver(h), decision: normalizeApprovalDecision(h.body.decision) === "approved"
      ? "approve" : "reject", shown_envelope_hash: typeof hash === "string" ? hash : "", render_version: typeof version === "number" ? version : NaN });
    return { status };
  }));
  // « Modifier le texte » (commentaire seulement) : nouvelle proposition `human_edit` sur la même cible demandée.
  app.post("/api/broker/effects/:id/edit", handle(true, (h) => {
    const parent = JSON.parse(h.b.ownedEffect(h.id, h.user).payload_json) as Record<string, unknown>;
    if (typeof parent.body !== "string" || typeof h.body.body !== "string") throw new Error("courtier: texte non modifiable");
    return h.b.editAndPropose({ effect_id: h.id, approver: approver(h), payload: { ...parent, body: h.body.body } });
  }));
  app.post("/api/broker/effects/:id/revoke", handle(true, (h) => {
    h.b.ownedEffect(h.id, h.user);
    h.b.revokeEffect(h.id, null, `user:${h.user}`);
    return {};
  }));
}
