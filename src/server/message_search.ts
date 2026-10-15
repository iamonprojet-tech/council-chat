// Plan v3 2.3 — recherche plein texte dans les messages (index `messages_fts`
// créé par db.ts). Contrat de GET /api/search : voir la PR « Recherche plein
// texte, partie serveur » et docs/CDC_BOBY.md.

import type { FastifyInstance } from "fastify";
import { db, isMessageSearchReady } from "./db.ts";

export const SEARCH_MAX_QUERY = 200;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;

// Non-caractères Unicode réservés à l'usage interne : balisent le passage
// trouvé dans snippet(), puis sont retirés au profit de segments de texte.
// Un message qui en contient déjà reçoit un extrait sans surlignage, plutôt
// qu'un surlignage faux ou un texte amputé.
const OPEN = "\uFDD0";
const CLOSE = "\uFDD1";

export interface SearchHit {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  role: string;
  authorName: string;
  createdAt: string;
  score: number;
  excerpt: Array<{ text: string; match: boolean }>;
}

/**
 * Saisie libre → requête FTS5 inerte. On découpe comme le tokenizer
 * `unicode61` : seules les suites de lettres, chiffres et diacritiques
 * restent (guillemets, opérateurs, `:`, `*`, parenthèses, contrôles tombent),
 * chacune entre guillemets, liées par ET implicite. Préfixe `*` seulement à
 * partir de deux lettres ou chiffres : un préfixe d'une lettre parcourrait
 * tout l'index.
 */
function toFtsQuery(raw: string): string {
  return (raw.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])
    .map((word) => ({ word, size: [...word.replace(/\p{M}/gu, "")].length }))
    .filter(({ size }) => size > 0)
    .slice(0, 16)
    .map(({ word, size }) => `"${word}"${size > 1 ? "*" : ""}`)
    .join(" ");
}

function toSegments(snippet: string, marked: number): SearchHit["excerpt"] {
  if (!marked) return [{ text: snippet, match: false }];
  const segments: SearchHit["excerpt"] = [];
  let match = false;
  for (const part of snippet.split(/(\uFDD0|\uFDD1)/)) {
    if (part === OPEN) match = true;
    else if (part === CLOSE) match = false;
    else if (part) segments.push({ text: part, match });
  }
  return segments;
}

/** Messages des discussions non archivées, du plus pertinent au moins pertinent. */
export function searchMessages(raw: string, limit = SEARCH_DEFAULT_LIMIT): SearchHit[] {
  const query = toFtsQuery(raw);
  if (!query) return [];
  const rows = db.prepare(`
    SELECT m.id AS messageId, m.conversation_id AS conversationId, c.title AS conversationTitle,
           m.role, m.author_name AS authorName, m.created_at AS createdAt,
           bm25(messages_fts) AS score,
           instr(m.content, ?1) = 0 AND instr(m.content, ?2) = 0 AS marked,
           CASE WHEN instr(m.content, ?1) = 0 AND instr(m.content, ?2) = 0
                THEN snippet(messages_fts, 0, ?1, ?2, '…', 24)
                ELSE snippet(messages_fts, 0, '', '', '…', 24) END AS snippet
      FROM messages_fts
      JOIN messages m ON m.rowid = messages_fts.rowid
      JOIN conversations c ON c.id = m.conversation_id
     WHERE messages_fts MATCH ?3 AND c.archived_at IS NULL
     ORDER BY score
     LIMIT ?4
  `).all(OPEN, CLOSE, query, limit) as Array<Omit<SearchHit, "excerpt"> & { snippet: string; marked: number }>;
  return rows.map(({ snippet, marked, ...hit }) => ({ ...hit, excerpt: toSegments(snippet, marked) }));
}

export function registerMessageSearchRoutes(app: FastifyInstance): void {
  app.get("/api/search", async (req, reply) => {
    if (!isMessageSearchReady()) {
      return reply.code(503).send({ error: "Recherche indisponible : SQLite sans FTS5." });
    }
    const { q, limit } = req.query as { q?: unknown; limit?: unknown };
    if (typeof q !== "string" || q.trim() === "") {
      return reply.code(400).send({ error: "q est requis (texte non vide)." });
    }
    if (q.length > SEARCH_MAX_QUERY) {
      return reply.code(400).send({ error: `q dépasse ${SEARCH_MAX_QUERY} caractères.` });
    }
    if (limit !== undefined && (typeof limit !== "string" || !/^[1-9]\d*$/.test(limit))) {
      return reply.code(400).send({ error: "limit doit être un entier positif." });
    }
    const n = limit === undefined ? SEARCH_DEFAULT_LIMIT : Math.min(Number(limit), SEARCH_MAX_LIMIT);
    return { results: searchMessages(q, n) };
  });
}
