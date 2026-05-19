// Persistance locale SQLite via le module natif node:sqlite.
// Aucune dépendance native à compiler : node:sqlite est intégré à Node >= 22.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const DB_PATH = resolve(process.cwd(), "data/council.sqlite");
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    mode        TEXT NOT NULL DEFAULT 'direct',   -- direct | group | debate
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,                -- user | assistant | judge | system
    author_id       TEXT NOT NULL,                -- 'user' | connector id | 'judge'
    author_name     TEXT NOT NULL,
    tier            INTEGER NOT NULL DEFAULT 1,   -- 0 mock | 1 stable | 2 experimental
    round           INTEGER NOT NULL DEFAULT 0,   -- 0 hors débat ; 1/2/3 en débat
    content         TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'done', -- pending|streaming|done|error|cooldown
    meta            TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

  CREATE TABLE IF NOT EXISTS work_orders (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    payload         TEXT NOT NULL,                -- JSON conforme au work_order schema
    status          TEXT NOT NULL DEFAULT 'draft',-- draft | approved | rejected
    created_at      TEXT NOT NULL,
    decided_at      TEXT
  );

  CREATE TABLE IF NOT EXISTS executor_runs (
    id            TEXT PRIMARY KEY,
    work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    executor      TEXT NOT NULL,                  -- claude-code | codex
    project_path  TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'queued', -- queued|running|done|error
    exit_code     INTEGER,
    started_at    TEXT,
    finished_at   TEXT,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// Types du modèle
// ---------------------------------------------------------------------------
export type Mode = "direct" | "group" | "debate";
export type MsgStatus = "pending" | "streaming" | "done" | "error" | "cooldown";

export interface Conversation {
  id: string;
  title: string;
  mode: Mode;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "judge" | "system";
  author_id: string;
  author_name: string;
  tier: number;
  round: number;
  content: string;
  status: MsgStatus;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface WorkOrderRow {
  id: string;
  conversation_id: string | null;
  payload: string;
  status: "draft" | "approved" | "rejected";
  created_at: string;
  decided_at: string | null;
}

export interface ExecutorRun {
  id: string;
  work_order_id: string;
  executor: "claude-code" | "codex";
  project_path: string;
  status: "queued" | "running" | "done" | "error";
  exit_code: number | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

const now = (): string => new Date().toISOString();

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------
export function createConversation(title: string, mode: Mode): Conversation {
  const c: Conversation = {
    id: randomUUID(),
    title,
    mode,
    created_at: now(),
    updated_at: now(),
  };
  db.prepare(
    "INSERT INTO conversations (id,title,mode,created_at,updated_at) VALUES (?,?,?,?,?)",
  ).run(c.id, c.title, c.mode, c.created_at, c.updated_at);
  return c;
}

export function listConversations(): Conversation[] {
  return db
    .prepare("SELECT * FROM conversations ORDER BY updated_at DESC")
    .all() as unknown as Conversation[];
}

export function getConversation(id: string): Conversation | null {
  return (db
    .prepare("SELECT * FROM conversations WHERE id = ?")
    .get(id) as unknown as Conversation) ?? null;
}

export function touchConversation(id: string): void {
  db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now(), id);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
export interface NewMessage {
  conversation_id: string;
  role: Message["role"];
  author_id: string;
  author_name: string;
  tier?: number;
  round?: number;
  content?: string;
  status?: MsgStatus;
  meta?: Record<string, unknown>;
}

export function insertMessage(m: NewMessage): Message {
  const row: Message = {
    id: randomUUID(),
    conversation_id: m.conversation_id,
    role: m.role,
    author_id: m.author_id,
    author_name: m.author_name,
    tier: m.tier ?? 1,
    round: m.round ?? 0,
    content: m.content ?? "",
    status: m.status ?? "done",
    meta: m.meta ?? {},
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO messages
       (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.conversation_id, row.role, row.author_id, row.author_name,
    row.tier, row.round, row.content, row.status, JSON.stringify(row.meta),
    row.created_at,
  );
  touchConversation(row.conversation_id);
  return row;
}

export function updateMessage(
  id: string,
  patch: { content?: string; status?: MsgStatus; meta?: Record<string, unknown> },
): void {
  if (patch.content !== undefined) {
    db.prepare("UPDATE messages SET content = ? WHERE id = ?").run(patch.content, id);
  }
  if (patch.status !== undefined) {
    db.prepare("UPDATE messages SET status = ? WHERE id = ?").run(patch.status, id);
  }
  if (patch.meta !== undefined) {
    db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(
      JSON.stringify(patch.meta), id,
    );
  }
}

interface RawMessage extends Omit<Message, "meta"> { meta: string; }

export function listMessages(conversationId: string): Message[] {
  const rows = db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid")
    .all(conversationId) as unknown as RawMessage[];
  return rows.map((r) => ({ ...r, meta: safeParse(r.meta) }));
}

// ---------------------------------------------------------------------------
// Work orders
// ---------------------------------------------------------------------------
export function insertWorkOrder(
  conversationId: string | null,
  payload: unknown,
): WorkOrderRow {
  const row: WorkOrderRow = {
    id: randomUUID(),
    conversation_id: conversationId,
    payload: JSON.stringify(payload),
    status: "draft",
    created_at: now(),
    decided_at: null,
  };
  db.prepare(
    "INSERT INTO work_orders (id,conversation_id,payload,status,created_at,decided_at) VALUES (?,?,?,?,?,?)",
  ).run(row.id, row.conversation_id, row.payload, row.status, row.created_at, row.decided_at);
  return row;
}

export function getWorkOrder(id: string): WorkOrderRow | null {
  return (db
    .prepare("SELECT * FROM work_orders WHERE id = ?")
    .get(id) as unknown as WorkOrderRow) ?? null;
}

export function decideWorkOrder(id: string, status: "approved" | "rejected"): void {
  db.prepare("UPDATE work_orders SET status = ?, decided_at = ? WHERE id = ?")
    .run(status, now(), id);
}

// ---------------------------------------------------------------------------
// Executor runs
// ---------------------------------------------------------------------------
export function insertRun(
  workOrderId: string,
  executor: ExecutorRun["executor"],
  projectPath: string,
): ExecutorRun {
  const row: ExecutorRun = {
    id: randomUUID(),
    work_order_id: workOrderId,
    executor,
    project_path: projectPath,
    status: "queued",
    exit_code: null,
    started_at: null,
    finished_at: null,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO executor_runs
       (id,work_order_id,executor,project_path,status,exit_code,started_at,finished_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.work_order_id, row.executor, row.project_path, row.status,
    row.exit_code, row.started_at, row.finished_at, row.created_at,
  );
  return row;
}

export function updateRun(
  id: string,
  patch: Partial<Pick<ExecutorRun, "status" | "exit_code" | "started_at" | "finished_at">>,
): void {
  for (const [k, v] of Object.entries(patch)) {
    db.prepare(`UPDATE executor_runs SET ${k} = ? WHERE id = ?`).run(v as never, id);
  }
}

export function getRun(id: string): ExecutorRun | null {
  return (db
    .prepare("SELECT * FROM executor_runs WHERE id = ?")
    .get(id) as unknown as ExecutorRun) ?? null;
}

// ---------------------------------------------------------------------------
// Settings (clé/valeur)
// ---------------------------------------------------------------------------
export function getSetting(key: string): string | null {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    "INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = ?",
  ).run(key, value, value);
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}
