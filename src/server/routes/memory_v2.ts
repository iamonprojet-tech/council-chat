// PR-MEM-V2 — HTTP routes /api/memory/{search,timeline,reindex,stats,toggle,chunk/:id}.
//
// Toutes les écritures (POST /reindex, POST /toggle) sont gated isAuthed.
// Les reads (GET /search, /timeline, /stats) sont aussi gated par cohérence
// (le contenu peut contenir des extraits sensibles du code privé).

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

import { insertAuditEvent } from "../db.ts";
import {
  countChunks,
  countChunksBySource,
  getChunk,
  isV2FtsAvailable,
  lastIndexedAt,
  listChunks,
  listChunksBySource,
  timelineChunks,
} from "../memory_v2/schema.ts";
import { searchV2 } from "../memory_v2/retrieval.ts";
import { buildV2Context } from "../memory_v2/inject.ts";
import {
  getRepoRoot,
  isIndexing,
  lastRun,
  runFullIndex,
} from "../memory_v2/indexer.ts";
import { getMemoryV2Toggle, setMemoryV2Toggle } from "../memory_v2/settings.ts";

export interface RegisterMemoryV2Opts {
  isAuthed: (req: FastifyRequest) => Promise<boolean> | boolean;
}

function authOr401(opts: RegisterMemoryV2Opts) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const ok = await opts.isAuthed(req);
    if (!ok) {
      reply.code(401).send({ error: "unauthorized" });
      return false;
    }
    return true;
  };
}

export function registerMemoryV2Routes(
  app: FastifyInstance,
  opts: RegisterMemoryV2Opts,
): void {
  const guard = authOr401(opts);

  // GET /api/memory/v2/stats — métriques d'indexation
  app.get("/api/memory/v2/stats", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    return {
      enabled: getMemoryV2Toggle(),
      fts_available: isV2FtsAvailable(),
      total_chunks: countChunks(),
      by_source: countChunksBySource(),
      last_indexed_at: lastIndexedAt(),
      indexing: isIndexing(),
      last_run: lastRun(),
      repo_root: getRepoRoot(),
    };
  });

  // GET /api/memory/v2/search?q=…&k=10&source=…
  app.get<{
    Querystring: { q?: string; k?: string; source?: string; budget?: string };
  }>("/api/memory/v2/search", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const q = (req.query.q ?? "").trim();
    const k = req.query.k ? Math.max(1, Math.min(parseInt(req.query.k, 10) || 10, 50)) : 10;
    const source = req.query.source && req.query.source.trim() !== ""
      ? req.query.source
      : undefined;
    const results = searchV2(q, { k, source, unscoped: true });
    return {
      query: q,
      k,
      source: source ?? null,
      results: results.map((r) => ({
        id: r.id,
        source: r.source,
        source_path: r.source_path,
        title: r.title,
        content_preview: r.content.length > 800
          ? r.content.slice(0, 800) + "…"
          : r.content,
        priority_boost: r.priority_boost,
        source_ts: r.source_ts,
        indexed_at: r.indexed_at,
        score: Number(r.score.toFixed(4)),
        bm25: Number(r.bm25.toFixed(4)),
        recency: Number(r.recency.toFixed(4)),
      })),
    };
  });

  // GET /api/memory/v2/timeline?limit=50
  app.get<{ Querystring: { limit?: string; source?: string } }>(
    "/api/memory/v2/timeline",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const limit = req.query.limit
        ? Math.max(1, Math.min(parseInt(req.query.limit, 10) || 50, 200))
        : 50;
      const items = req.query.source
        ? listChunksBySource(req.query.source, limit, 0)
        : timelineChunks(limit);
      return {
        limit,
        items: items.map((r) => ({
          id: r.id,
          source: r.source,
          source_path: r.source_path,
          title: r.title,
          source_ts: r.source_ts,
          indexed_at: r.indexed_at,
          priority_boost: r.priority_boost,
        })),
      };
    },
  );

  // GET /api/memory/v2/chunk/:id — détail d'un chunk
  app.get<{ Params: { id: string } }>(
    "/api/memory/v2/chunk/:id",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const c = getChunk(req.params.id);
      if (!c) {
        reply.code(404).send({ error: "not_found" });
        return;
      }
      return c;
    },
  );

  // GET /api/memory/v2/context?q=…  — preview du pack injecté
  app.get<{ Querystring: { q?: string; k?: string; budget?: string } }>(
    "/api/memory/v2/context",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const q = req.query.q ?? "";
      const k = req.query.k ? parseInt(req.query.k, 10) || 10 : 10;
      const budget = req.query.budget ? parseInt(req.query.budget, 10) || 32_000 : undefined;
      const pack = buildV2Context({ query: q, k, budgetChars: budget });
      return {
        enabled: pack.enabled,
        truncated: pack.truncated,
        chunks_count: pack.chunks.length,
        text_chars: pack.text.length,
        text: pack.text,
        chunks: pack.chunks.map((c) => ({
          id: c.id,
          source: c.source,
          path: c.source_path,
          title: c.title,
          score: Number(c.score.toFixed(4)),
        })),
      };
    },
  );

  // POST /api/memory/v2/reindex — lance une indexation full
  app.post("/api/memory/v2/reindex", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    if (isIndexing()) {
      reply.code(409).send({ error: "already_indexing" });
      return;
    }
    insertAuditEvent("memory_v2.reindex.requested", "api", {});
    // Fire-and-forget; client poll /stats
    runFullIndex().catch((err) => {
      insertAuditEvent("memory_v2.reindex.error", "api", {
        error: String(err),
      });
    });
    reply.code(202).send({ accepted: true, indexing: true });
  });

  // POST /api/memory/v2/toggle  body {enabled: bool}
  app.post<{ Body: { enabled?: boolean } }>(
    "/api/memory/v2/toggle",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const enabled = !!req.body?.enabled;
      setMemoryV2Toggle(enabled);
      insertAuditEvent("memory_v2.toggle", "api", { enabled });
      return { enabled };
    },
  );

  // Alias publics demandés par le brief (sans /v2 namespace)
  app.get<{ Querystring: { q?: string; k?: string; source?: string } }>(
    "/api/memory/search",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const q = (req.query.q ?? "").trim();
      const k = req.query.k ? parseInt(req.query.k, 10) || 10 : 10;
      const source = req.query.source && req.query.source.trim() !== ""
        ? req.query.source
        : undefined;
      const results = searchV2(q, { k, source, unscoped: true });
      return { query: q, results };
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    "/api/memory/timeline",
    async (req, reply) => {
      if (!(await guard(req, reply))) return;
      const limit = req.query.limit ? parseInt(req.query.limit, 10) || 50 : 50;
      return { limit, items: timelineChunks(limit) };
    },
  );

  app.post("/api/memory/reindex", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    if (isIndexing()) {
      reply.code(409).send({ error: "already_indexing" });
      return;
    }
    runFullIndex().catch(() => undefined);
    reply.code(202).send({ accepted: true });
  });
}
