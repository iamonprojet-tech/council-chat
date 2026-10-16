// PR-MEM-V2 — Indexer : walk repo, chunk, persiste dans memory_v2_chunks.
//
// Sources :
//   - code : src/**/*.{ts,tsx,py,sh,yaml,yml,json}
//   - doc : docs/**/*.md, README.md, AGENTS.md, constitution.md
//   - cdc : docs/CDC_BOBY.md → priority_boost 1.0 (priorité absolue)
//   - git : git log --all (200 derniers commits) → 1 chunk = 1 commit
//   - classroom : classroom/reports/*.md
//   - conversation : tous les messages `done` non vides, paginés par rowid
//
// Garde-fous (BLOCKLIST, audit log strict) :
//   - JAMAIS : .env*, .ssh/**, **/secrets/**, **/*.key, **/*.pem,
//     **/*.crt, **/credentials*, **/private*, node_modules, .git/objects
//   - taille fichier max 200 KB (skip si plus grand)
//   - test runtime : si un chunk content matche /AKIA|sk-[A-Za-z0-9]{20,}|xox[bp]-/ → skip + audit
//
// Idempotent : pour chaque file/path → removeChunksForPath() puis re-insert.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { db, insertAuditEvent } from "../db.ts";
import {
  chunkCommit,
  chunkFile,
  chunkMessage,
} from "./chunker.ts";
import {
  insertChunk,
  removeChunksForPath,
  type ChunkSource,
} from "./schema.ts";

const REPO_ROOT = process.env.BOBY_MEMORY_V2_ROOT
  ? resolve(process.env.BOBY_MEMORY_V2_ROOT)
  : process.cwd();

const MAX_FILE_BYTES = 200 * 1024;

/** Blocklist absolue : ces patterns ne sont JAMAIS indexés.
 *  Vérifié sur le chemin relatif au repo root. */
const BLOCKLIST_PATTERNS = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.ssh\//,
  /(^|\/)secrets\//i,
  /(^|\/)credentials/i,
  /(^|\/)private(\.|\/|_)/i,
  /\.(key|pem|crt|p12|pfx)$/i,
  /(^|\/)node_modules\//,
  /(^|\/)\.git\//,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)\.next\//,
  /(^|\/)\.cache\//,
  /(^|\/)coverage\//,
  /(^|\/)data\//,                // SQLite db
  /(^|\/)var\//,
  /(^|\/)tmp\//,
  /(^|\/)assets\//,                // bundles front générés
  /\.sqlite(-wal|-shm)?$/i,
  /\.(css|map|lock)$/i,            // P0.1 : feuilles de style / sourcemaps / lockfiles polluent l'index
  /\.min\.[a-z0-9]+$/i,            // artefacts minifiés
  /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|eot|mp[34]|webm|zip|tar|gz|bz2|xz)$/i,
];

/** Heuristique runtime : un chunk contient-il un secret évident ? */
const SECRET_HEURISTICS = [
  /AKIA[0-9A-Z]{16}/,                 // AWS access key
  /sk-[A-Za-z0-9]{20,}/,              // OpenAI / Anthropic-style
  /xox[bpoa]-[0-9A-Za-z-]{20,}/,      // Slack
  /ghp_[A-Za-z0-9]{30,}/,             // GitHub PAT
  /AIza[0-9A-Za-z\-_]{20,}/,          // Google API key
  /(?:^|\s)(?:password|passwd|api_?key|secret|token)\s*[:=]\s*['"][^'"]{8,}['"]/i,
];

export function isBlocked(relPath: string): boolean {
  for (const pat of BLOCKLIST_PATTERNS) {
    if (pat.test(relPath)) return true;
  }
  return false;
}

export function containsSecretHeuristic(text: string): boolean {
  for (const pat of SECRET_HEURISTICS) {
    if (pat.test(text)) return true;
  }
  return false;
}

// P0.1 : on n'indexe que le code SÉMANTIQUE (chunkable proprement). On retire
// css/js/mjs/cjs/html/jsx : feuilles de style + bundles produisent des chunks
// illisibles (fragments de règles, code minifié) qui polluaient « Activité récente ».
const ALLOWED_CODE_EXT = new Set([
  ".ts", ".tsx", ".py", ".sh", ".yaml", ".yml",
  ".json", ".rs", ".go", ".sql",
]);
const ALLOWED_DOC_EXT = new Set([".md", ".mdx", ".txt"]);

export interface IndexStats {
  scanned: number;
  indexed: number;
  skipped_blocked: number;
  skipped_secret: number;
  skipped_too_large: number;
  errors: number;
  by_source: Record<string, number>;
  duration_ms: number;
}

interface WalkOptions {
  /** Sous-dossiers à explorer (relatifs au repo root). */
  roots?: string[];
  /** Si true, on supprime tout puis re-indexe. Sinon delta par mtime. */
  full?: boolean;
}

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    const rel = relative(REPO_ROOT, p);
    if (isBlocked(rel)) continue;
    if (e.isDirectory()) {
      yield* walk(p);
    } else if (e.isFile()) {
      yield p;
    }
  }
}

async function indexFile(
  absPath: string,
  source: ChunkSource,
  priority_boost: number,
  stats: IndexStats,
): Promise<void> {
  const relPath = relative(REPO_ROOT, absPath);
  stats.scanned += 1;

  if (isBlocked(relPath)) {
    stats.skipped_blocked += 1;
    return;
  }

  let st;
  try {
    st = await stat(absPath);
  } catch {
    stats.errors += 1;
    return;
  }
  if (st.size > MAX_FILE_BYTES) {
    stats.skipped_too_large += 1;
    return;
  }

  let text: string;
  try {
    text = await readFile(absPath, "utf8");
  } catch {
    stats.errors += 1;
    return;
  }
  if (text.trim().length === 0) return;

  if (containsSecretHeuristic(text)) {
    stats.skipped_secret += 1;
    insertAuditEvent("memory_v2.skip.secret_heuristic", "memory_v2_indexer", {
      path: relPath,
      source,
    });
    return;
  }

  // upsert : supprime les chunks existants pour ce path
  removeChunksForPath(relPath);

  const chunks = chunkFile(absPath, text);
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    if (containsSecretHeuristic(c.content)) {
      stats.skipped_secret += 1;
      insertAuditEvent("memory_v2.skip.secret_in_chunk", "memory_v2_indexer", {
        path: relPath,
        chunk_idx: i,
      });
      continue;
    }
    insertChunk({
      id: randomUUID(),
      source,
      source_path: relPath,
      source_rev: String(Math.floor(st.mtimeMs)),
      chunk_idx: i,
      title: c.title,
      content: c.content,
      byte_offset: c.byte_offset,
      byte_length: c.byte_length,
      priority_boost,
      source_ts: new Date(st.mtimeMs).toISOString(),
    });
    stats.indexed += 1;
    stats.by_source[source] = (stats.by_source[source] ?? 0) + 1;
  }
}

async function indexCodeRoot(stats: IndexStats): Promise<void> {
  const src = join(REPO_ROOT, "src");
  if (!existsSync(src)) return;
  // P0.1 : full-rebuild de la source `code` → supprime les chunks orphelins
  // (anciens fichiers désormais ignorés, ex *.css, ne sont plus re-visités donc
  // `removeChunksForPath` ne les nettoierait pas). Reconstruit proprement ensuite.
  db.exec(`DELETE FROM memory_v2_chunks WHERE source = 'code'`);
  for await (const p of walk(src)) {
    const ext = extname(p).toLowerCase();
    if (!ALLOWED_CODE_EXT.has(ext)) continue;
    await indexFile(p, "code", 0, stats);
  }
}

async function indexDocsRoot(stats: IndexStats): Promise<void> {
  const docs = join(REPO_ROOT, "docs");
  if (existsSync(docs)) {
    for await (const p of walk(docs)) {
      const ext = extname(p).toLowerCase();
      if (!ALLOWED_DOC_EXT.has(ext)) continue;
      const rel = relative(REPO_ROOT, p);
      const isCdc = rel.toLowerCase().includes("cdc_boby");
      await indexFile(p, isCdc ? "cdc" : "doc", isCdc ? 1.0 : 0.1, stats);
    }
  }
  // Top-level docs
  for (const name of ["README.md", "AGENTS.md", "constitution.md"]) {
    const p = join(REPO_ROOT, name);
    if (existsSync(p)) await indexFile(p, "doc", 0.2, stats);
  }
}

async function indexClassroom(stats: IndexStats): Promise<void> {
  const root = join(REPO_ROOT, "classroom", "reports");
  if (!existsSync(root)) return;
  for await (const p of walk(root)) {
    const ext = extname(p).toLowerCase();
    if (!ALLOWED_DOC_EXT.has(ext)) continue;
    await indexFile(p, "classroom", 0.1, stats);
  }
}

/** Index `git log --all` : N derniers commits (1 chunk = 1 commit). */
export function buildGitLogArgs(repoRoot: string, limit: number): string[] {
  return [
    "-C",
    repoRoot,
    "log",
    "--all",
    "--no-merges",
    "-n",
    String(limit),
    "--pretty=format:%H%x1f%ai%x1f%an%x1f%s%x1f%b%x1e",
  ];
}

function indexGit(stats: IndexStats, limit = 200): void {
  let raw: string;
  try {
    raw = execFileSync(
      "git",
      buildGitLogArgs(REPO_ROOT, limit),
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
  } catch {
    stats.errors += 1;
    return;
  }
  const records = raw.split("\x1e").map((s) => s.trim()).filter(Boolean);
  // Drop tout puis re-insert (idempotent par source=git)
  db.exec(`DELETE FROM memory_v2_chunks WHERE source = 'git'`);
  for (const rec of records) {
    const parts = rec.split("\x1f");
    if (parts.length < 4) continue;
    const [hash, date, author, subject, body = ""] = parts;
    const chunk = chunkCommit({
      hash: hash!,
      date: date!,
      author: author!,
      subject: subject!,
      body,
    });
    insertChunk({
      id: randomUUID(),
      source: "git",
      source_path: `git:${hash}`,
      source_rev: hash!,
      chunk_idx: 0,
      title: chunk.title,
      content: chunk.content,
      byte_length: chunk.byte_length,
      priority_boost: 0,
      source_ts: date,
    });
    stats.scanned += 1;
    stats.indexed += 1;
    stats.by_source.git = (stats.by_source.git ?? 0) + 1;
  }
}

interface ConversationIndexRow {
  project_id: string | null;
  cursor: number;
  id: string;
  conv: string;
  author: string;
  content: string;
  ts: string;
}

/**
 * Indexe tous les messages terminés, par pages stables de rowid.
 * La reconstruction de la source est transactionnelle : une erreur conserve
 * l'index précédent au lieu de laisser une source partiellement reconstruite.
 */
export function indexConversations(stats: IndexStats, pageSize: number): void {
  const selectPage = db.prepare(
    `SELECT m.rowid AS cursor, m.id, m.conversation_id AS conv, m.author_name AS author,
            m.content, m.created_at AS ts, c.project_id
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.status = 'done' AND length(trim(m.content)) > 0 AND m.rowid > ?
       -- Plan v3 2.5 — une discussion qui reprend une pièce jointe ne nourrit pas la mémoire des autres.
       AND NOT EXISTS (SELECT 1 FROM messages u WHERE u.conversation_id = m.conversation_id AND json_extract(u.meta, '$.from_attachment') = 1)
     ORDER BY m.rowid ASC
     LIMIT ?`,
  );
  let cursor = 0;
  let indexed = 0;
  let skippedSecret = 0;
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`DELETE FROM memory_v2_chunks WHERE source = 'conversation'`);
    while (true) {
      const rows = selectPage.all(cursor, pageSize) as unknown as ConversationIndexRow[];
      if (rows.length === 0) break;
      for (const m of rows) {
        cursor = Number(m.cursor);
        if (containsSecretHeuristic(m.content)) {
          skippedSecret += 1;
          continue;
        }
        const c = chunkMessage({
          conv_id: m.conv,
          msg_id: m.id,
          author: m.author,
          content: m.content,
        });
        if (!c) continue;
        insertChunk({
          id: randomUUID(),
          source: "conversation",
          project_id: m.project_id,
          conversation_id: m.conv,
          source_path: `conv:${m.conv}:${m.id}`,
          source_rev: m.id,
          chunk_idx: 0,
          title: c.title,
          content: c.content,
          byte_length: c.byte_length,
          priority_boost: 0,
          source_ts: m.ts,
        });
        indexed += 1;
      }
      if (rows.length < pageSize) break;
    }
    db.exec("COMMIT");
  } catch {
    try { db.exec("ROLLBACK"); } catch { /* aucune transaction ouverte */ }
    stats.errors += 1;
    return;
  }
  stats.scanned += indexed;
  stats.indexed += indexed;
  stats.skipped_secret += skippedSecret;
  stats.by_source.conversation = (stats.by_source.conversation ?? 0) + indexed;
}

let _isIndexing = false;
let _lastRun: { startedAt: string; stats: IndexStats } | null = null;

export function isIndexing(): boolean {
  return _isIndexing;
}

export function lastRun(): { startedAt: string; stats: IndexStats } | null {
  return _lastRun;
}

/** Lance une indexation full du repo. Concurrency safe via flag. */
export async function runFullIndex(_opts: WalkOptions = {}): Promise<IndexStats> {
  if (_isIndexing) {
    throw new Error("memory_v2 indexer already running");
  }
  _isIndexing = true;
  const t0 = Date.now();
  const stats: IndexStats = {
    scanned: 0,
    indexed: 0,
    skipped_blocked: 0,
    skipped_secret: 0,
    skipped_too_large: 0,
    errors: 0,
    by_source: {},
    duration_ms: 0,
  };
  const startedAt = new Date().toISOString();
  try {
    await indexCodeRoot(stats);
    await indexDocsRoot(stats);
    await indexClassroom(stats);
    indexGit(stats, 200);
    indexConversations(stats, 500);
  } finally {
    stats.duration_ms = Date.now() - t0;
    _isIndexing = false;
    _lastRun = { startedAt, stats };
    insertAuditEvent("memory_v2.index.run", "memory_v2_indexer", {
      ...stats,
      repo_root: REPO_ROOT,
    });
  }
  return stats;
}

let _cronStarted = false;
let _cronTimer: NodeJS.Timeout | null = null;

/** Schedule un re-index horaire (no-op si désactivé via env). */
export function startHourlyReindex(): void {
  if (_cronStarted) return;
  if (process.env.BOBY_MEMORY_V2_CRON === "0") return;
  _cronStarted = true;
  const ONE_HOUR = 60 * 60 * 1000;
  _cronTimer = setInterval(() => {
    runFullIndex().catch((err) => {
      insertAuditEvent("memory_v2.cron.error", "memory_v2_indexer", {
        error: String(err),
      });
    });
  }, ONE_HOUR);
  // unref pour ne pas bloquer le process exit
  _cronTimer.unref?.();
}

export function stopHourlyReindex(): void {
  if (_cronTimer) {
    clearInterval(_cronTimer);
    _cronTimer = null;
  }
  _cronStarted = false;
}

export function getRepoRoot(): string {
  return REPO_ROOT;
}
