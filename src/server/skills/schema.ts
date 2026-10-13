// Spec 009 — Schéma SQLite de la bibliothèque de skills (sidecar des fichiers).
//
// Les fichiers `data/skills/<nom>/SKILL.md` restent canoniques ; la base porte
// les métadonnées, le statut, la provenance et la télémétrie d'usage (patron
// Hermes `skill_usage.py`). Tables créées à l'import (patron memory_v2/schema.ts).
// JAMAIS de DELETE : `archived` conserve fichier, ligne et versions.

import { db } from "../db.ts";

export type SkillStatus = "draft" | "active" | "stale" | "archived" | "invalid";
export type SkillCreatedBy = "user" | "agent";

export const SKILL_STATUSES: readonly SkillStatus[] = ["draft", "active", "stale", "archived", "invalid"];

export interface SkillRow {
  name: string;
  description: string;
  status: SkillStatus;
  always_apply: boolean;
  user_invocable: boolean;
  pinned: boolean;
  flagged: boolean;
  invalid_reason: string | null;
  created_by: SkillCreatedBy;
  created_by_detail: string | null;
  conversation_id: string | null;
  run_id: string | null;
  version: number;
  content_sha256: string;
  body: string;
  metadata: Record<string, string | number | boolean>;
  references: string[];
  inject_count: number;
  invoke_count: number;
  view_count: number;
  last_used_at: string | null;
  last_invoked_at: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  archive_reason: string | null;
}

export interface SkillVersionRow {
  version: number;
  author: string;
  content_sha256: string;
  created_at: string;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS skills (
    name              TEXT PRIMARY KEY,
    description       TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT 'draft',  -- draft|active|stale|archived|invalid
    always_apply      INTEGER NOT NULL DEFAULT 0,
    user_invocable    INTEGER NOT NULL DEFAULT 1,
    pinned            INTEGER NOT NULL DEFAULT 0,
    flagged           INTEGER NOT NULL DEFAULT 0,
    invalid_reason    TEXT,
    created_by        TEXT NOT NULL DEFAULT 'user',   -- user|agent
    created_by_detail TEXT,
    conversation_id   TEXT,
    run_id            TEXT,
    version           INTEGER NOT NULL DEFAULT 1,
    content_sha256    TEXT NOT NULL,
    body              TEXT NOT NULL DEFAULT '',
    metadata_json     TEXT NOT NULL DEFAULT '{}',
    references_json   TEXT NOT NULL DEFAULT '[]',
    inject_count      INTEGER NOT NULL DEFAULT 0,
    invoke_count      INTEGER NOT NULL DEFAULT 0,
    view_count        INTEGER NOT NULL DEFAULT 0,
    last_used_at      TEXT,
    last_invoked_at   TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    archived_at       TEXT,
    archive_reason    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_skills_status ON skills(status, name);

  CREATE TABLE IF NOT EXISTS skill_versions (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL REFERENCES skills(name),
    version        INTEGER NOT NULL,
    author         TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    UNIQUE(name, version)
  );
`);

interface DbSkillRow {
  name: string;
  description: string;
  status: string;
  always_apply: number;
  user_invocable: number;
  pinned: number;
  flagged: number;
  invalid_reason: string | null;
  created_by: string;
  created_by_detail: string | null;
  conversation_id: string | null;
  run_id: string | null;
  version: number;
  content_sha256: string;
  body: string;
  metadata_json: string;
  references_json: string;
  inject_count: number;
  invoke_count: number;
  view_count: number;
  last_used_at: string | null;
  last_invoked_at: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  archive_reason: string | null;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToSkill(r: DbSkillRow): SkillRow {
  return {
    name: r.name,
    description: r.description,
    status: (SKILL_STATUSES as readonly string[]).includes(r.status) ? (r.status as SkillStatus) : "invalid",
    always_apply: r.always_apply === 1,
    user_invocable: r.user_invocable === 1,
    pinned: r.pinned === 1,
    flagged: r.flagged === 1,
    invalid_reason: r.invalid_reason,
    created_by: r.created_by === "agent" ? "agent" : "user",
    created_by_detail: r.created_by_detail,
    conversation_id: r.conversation_id,
    run_id: r.run_id,
    version: Number(r.version),
    content_sha256: r.content_sha256,
    body: r.body,
    metadata: parseJson(r.metadata_json, {}),
    references: parseJson(r.references_json, []),
    inject_count: Number(r.inject_count),
    invoke_count: Number(r.invoke_count),
    view_count: Number(r.view_count),
    last_used_at: r.last_used_at,
    last_invoked_at: r.last_invoked_at,
    created_at: r.created_at,
    updated_at: r.updated_at,
    archived_at: r.archived_at,
    archive_reason: r.archive_reason,
  };
}

export function getSkillRow(name: string): SkillRow | null {
  const row = db.prepare("SELECT * FROM skills WHERE name = ?").get(name) as unknown as DbSkillRow | undefined;
  return row ? rowToSkill(row) : null;
}

/** Tri `status` puis `name` (contrat GET /api/skills). */
export function listSkillRows(status?: SkillStatus): SkillRow[] {
  const rows = (status
    ? db.prepare("SELECT * FROM skills WHERE status = ? ORDER BY status, name").all(status)
    : db.prepare("SELECT * FROM skills ORDER BY status, name").all()) as unknown as DbSkillRow[];
  return rows.map(rowToSkill);
}

export function listSkillVersionRows(name: string): SkillVersionRow[] {
  const rows = db
    .prepare("SELECT version, author, content_sha256, created_at FROM skill_versions WHERE name = ? ORDER BY version")
    .all(name) as unknown as Array<{ version: number; author: string; content_sha256: string; created_at: string }>;
  return rows.map((r) => ({ ...r, version: Number(r.version) }));
}

export function isSkillStatus(value: unknown): value is SkillStatus {
  return typeof value === "string" && (SKILL_STATUSES as readonly string[]).includes(value);
}
