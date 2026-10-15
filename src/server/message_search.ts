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
 * Saisie libre → requête FTS5 inerte : chaque mot devient une chaîne entre
 * guillemets (guillemets internes doublés), suivie de `*` (préfixe) dès deux
 * caractères (un préfixe d'une lettre parcourrait tout l'index), mots liés
 * par ET implicite. Opérateurs, colonnes, parenthèses, NEAR restent du texte.
 * Les caractères de contrôle (NUL casse l'analyseur FTS5) sont retirés ; un
 * mot sans lettre ni chiffre ne produirait aucun jeton et est ignoré.
 */
function toFtsQuery(raw: string): string {
  return raw
    .replace(/\p{Cc}/gu, " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 16)
    .map((word) => `"${word.replaceAll('"', '""')}"${[...word].length > 1 ? "*" : ""}`)
    .join(" ");
}

function toSegments(snippet: string): SearchHit["excerpt"] {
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
           snippet(messages_fts, 0, ?, ?, '…', 24) AS snippet
      FROM messages_fts
      JOIN messages m ON m.rowid = messages_fts.rowid
      JOIN conversations c ON c.id = m.conversation_id
     WHERE messages_fts MATCH ? AND c.archived_at IS NULL
     ORDER BY score
     LIMIT ?
  `).all(OPEN, CLOSE, query, limit) as Array<Omit<SearchHit, "excerpt"> & { snippet: string }>;
  return rows.map(({ snippet, ...hit }) => ({ ...hit, excerpt: toSegments(snippet) }));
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
    if (limit !== undefined && (typeof limit !== "string" || !/^[1-9]\d{0,5}$/.test(limit))) {
      return reply.code(400).send({ error: "limit doit être un entier positif." });
    }
    const n = limit === undefined ? SEARCH_DEFAULT_LIMIT : Math.min(Number(limit), SEARCH_MAX_LIMIT);
    return { results: searchMessages(q, n) };
  });
}
