// Handlers REST pour les conversations — extraits de index.ts pour permettre
// des tests unitaires directs sans avoir à monter Fastify (audit A #25).
//
// Le contrat : chaque handler reçoit un body JSON non-typé (unknown) +
// l'id de la conversation, retourne `{ status, body }`. La route Fastify
// dans index.ts est un simple adapter qui appelle ces handlers.
//
// Pourquoi pas Fastify.inject() ? L'app actuelle fait un await app.listen()
// au top-level, donc l'importer dans les tests démarrerait un vrai serveur.
// Une refacto complète vers buildApp() est planifiée mais hors scope.
// En attendant, extraire la logique métier dans des fonctions pures couvre
// 100% du comportement testable du handler (validation + DB + audit + erreurs).

import {
  getConversation,
  insertAuditEvent,
  updateConversation,
} from "../db.ts";
import type { Conversation, Mode } from "../db.ts";

export const VALID_MODES: ReadonlyArray<Mode> = [
  "direct",
  "group",
  "debate",
  "discussion",
  "boss",
  "agentique",
  "projet",
  "boby",
];

const TITLE_MIN = 1;
const TITLE_MAX = 200;

export interface PatchConversationResponse {
  status: number;
  body:
    | { ok: true; conversation: Conversation | null }
    | { ok?: false; error: string };
}

/**
 * Valide + applique un PATCH /api/conversations/:id. Pur, sans I/O Fastify.
 *
 * Sécurité : on n'accepte PAS `contextPath` ici — il bypasserait les
 * allowedRoots de l'executor. Pour le contexte, passer par la route
 * dédiée POST /api/conversations/:id/context qui valide via
 * validateContextPath().
 *
 * @param id  L'id de la conversation à patcher
 * @param body  Le body JSON brut reçu (non-typé, validé ici)
 * @returns  status code HTTP + body JSON à renvoyer
 */
export function patchConversation(
  id: string,
  body: unknown,
): PatchConversationResponse {
  const b = (body ?? {}) as Record<string, unknown>;

  // 1. Validation du mode (enum strict).
  let mode: Mode | undefined;
  if (b.mode !== undefined) {
    if (typeof b.mode !== "string" || !VALID_MODES.includes(b.mode as Mode)) {
      return { status: 400, body: { error: "mode invalide" } };
    }
    mode = b.mode as Mode;
  }

  // 2. Validation du title (string, 1-200 chars).
  let title: string | undefined;
  if (b.title !== undefined) {
    if (typeof b.title !== "string") {
      return { status: 400, body: { error: "title doit être une string" } };
    }
    if (b.title.length < TITLE_MIN || b.title.length > TITLE_MAX) {
      return {
        status: 400,
        body: { error: `title doit faire ${TITLE_MIN}-${TITLE_MAX} caractères` },
      };
    }
    title = b.title;
  }

  // 3. Application en DB (n'expose volontairement PAS contextPath).
  const ok = updateConversation(id, { title, mode });
  if (!ok) {
    return { status: 404, body: { error: "Conversation introuvable" } };
  }

  // 4. Audit trail (filtré aux champs réellement appliqués).
  const appliedFields: string[] = [];
  if (title !== undefined) appliedFields.push("title");
  if (mode !== undefined) appliedFields.push("mode");
  insertAuditEvent("conversation.update", "user", {
    id,
    fields: appliedFields,
  });

  return {
    status: 200,
    body: { ok: true, conversation: getConversation(id) },
  };
}
