// Spec 009 — Store des skills : upsert idempotent par sha256, versions, matrice de
// transitions, télémétrie d'usage. Toute écriture passe ici (jamais depuis une
// route ni un adapter directement). Aucune suppression : `archived` marque.
//
// Audit (db.insertAuditEvent, hash-chain, payload redacté) : nom + version +
// sha256, jamais le corps d'une skill.

import { insertAuditEvent } from "../db.ts";
import { db } from "../db.ts";
import {
  getSkillRow,
  listSkillRows,
  listSkillVersionRows,
  type SkillCreatedBy,
  type SkillRow,
  type SkillStatus,
  type SkillVersionRow,
} from "./schema.ts";
import type { ValidatedSkill } from "./validate.ts";

export { getSkillRow as getSkill, listSkillRows as listSkills, listSkillVersionRows as listSkillVersions };
export type { SkillRow, SkillStatus, SkillVersionRow };

export interface SkillProvenance {
  createdBy: SkillCreatedBy;
  /** `driver_identity.model` ou id de connecteur pour un agent ; null sinon. */
  detail?: string | null;
  conversationId?: string | null;
  runId?: string | null;
}

export type UpsertOutcome = "created" | "updated" | "unchanged";

export type TransitionResult =
  | { ok: true; skill: SkillRow }
  | { ok: false; status: 404 | 409; error: string };

function iso(now?: Date): string {
  return (now ?? new Date()).toISOString();
}

function auditPayload(skill: SkillRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: skill.name, version: skill.version, content_sha256: skill.content_sha256, status: skill.status, ...extra };
}

function authorOf(prov: SkillProvenance): string {
  return prov.createdBy === "user" ? "user" : `agent:${prov.detail ?? "inconnu"}`;
}

function insertVersion(name: string, version: number, author: string, sha: string, at: string): void {
  db.prepare(
    "INSERT INTO skill_versions (name, version, author, content_sha256, created_at) VALUES (?,?,?,?,?)",
  ).run(name, version, author, sha, at);
}

/**
 * Crée ou met à jour une skill depuis un contenu VALIDÉ.
 *  - inconnue ⇒ `draft`, version 1 ;
 *  - sha256 identique ⇒ aucune écriture ;
 *  - contenu nouveau ⇒ version +1 ; statut inchangé pour un fichier, `draft` si
 *    `forceDraft` (écriture par un agent) ou si la skill était `invalid`.
 */
export function upsertSkill(
  v: ValidatedSkill,
  prov: SkillProvenance,
  opts: { now?: Date; forceDraft?: boolean } = {},
): { skill: SkillRow; outcome: UpsertOutcome } {
  const at = iso(opts.now);
  const existing = getSkillRow(v.name);
  if (!existing) {
    db.prepare(
      `INSERT INTO skills (name, description, status, always_apply, user_invocable, flagged, created_by,
         created_by_detail, conversation_id, run_id, version, content_sha256, body, metadata_json,
         references_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      v.name, v.description, "draft", v.alwaysApply ? 1 : 0, v.userInvocable ? 1 : 0, v.flagged ? 1 : 0,
      prov.createdBy, prov.detail ?? null, prov.conversationId ?? null, prov.runId ?? null,
      1, v.contentSha256, v.body, JSON.stringify(v.metadata), JSON.stringify(v.references), at, at,
    );
    insertVersion(v.name, 1, authorOf(prov), v.contentSha256, at);
    const skill = getSkillRow(v.name)!;
    insertAuditEvent("skill.created", prov.createdBy, auditPayload(skill, { flagged: skill.flagged, created_by_detail: skill.created_by_detail }));
    return { skill, outcome: "created" };
  }
  if (existing.content_sha256 === v.contentSha256 && existing.status !== "invalid") {
    return { skill: existing, outcome: "unchanged" };
  }
  const version = existing.version + 1;
  const status: SkillStatus = opts.forceDraft || existing.status === "invalid" ? "draft" : existing.status;
  db.prepare(
    `UPDATE skills SET description=?, status=?, always_apply=?, user_invocable=?, flagged=?, invalid_reason=NULL,
       version=?, content_sha256=?, body=?, metadata_json=?, references_json=?, updated_at=?
     WHERE name=?`,
  ).run(
    v.description, status, v.alwaysApply ? 1 : 0, v.userInvocable ? 1 : 0, v.flagged ? 1 : 0,
    version, v.contentSha256, v.body, JSON.stringify(v.metadata), JSON.stringify(v.references), at, v.name,
  );
  insertVersion(v.name, version, authorOf(prov), v.contentSha256, at);
  const skill = getSkillRow(v.name)!;
  insertAuditEvent("skill.updated", prov.createdBy, auditPayload(skill, { previous_status: existing.status, flagged: skill.flagged }));
  return { skill, outcome: "updated" };
}

/** Fichier illisible ou hors format : ligne `invalid` (jamais injectée), motif conservé. */
export function markSkillInvalid(
  name: string,
  reason: string,
  contentSha256: string,
  opts: { now?: Date } = {},
): { skill: SkillRow; outcome: UpsertOutcome } {
  const at = iso(opts.now);
  const existing = getSkillRow(name);
  if (existing && existing.status === "invalid" && existing.content_sha256 === contentSha256) {
    return { skill: existing, outcome: "unchanged" };
  }
  if (!existing) {
    db.prepare(
      `INSERT INTO skills (name, status, invalid_reason, created_by, version, content_sha256, created_at, updated_at)
       VALUES (?, 'invalid', ?, 'user', 0, ?, ?, ?)`,
    ).run(name, reason, contentSha256, at, at);
  } else {
    db.prepare(
      "UPDATE skills SET status='invalid', invalid_reason=?, content_sha256=?, updated_at=? WHERE name=?",
    ).run(reason, contentSha256, at, name);
  }
  const skill = getSkillRow(name)!;
  insertAuditEvent("skill.rejected", "user", auditPayload(skill, { reason, previous_status: existing?.status ?? null }));
  return { skill, outcome: existing ? "updated" : "created" };
}

function notFound(name: string): TransitionResult {
  return { ok: false, status: 404, error: `skill inconnue : ${name}` };
}

function setStatus(
  name: string,
  status: SkillStatus,
  at: string,
  extra: { archivedAt?: string | null; reason?: string | null; lastUsedAt?: string } = {},
): SkillRow {
  const sets = ["status=?", "updated_at=?"];
  const params: Array<string | null> = [status, at];
  if (extra.archivedAt !== undefined) {
    sets.push("archived_at=?", "archive_reason=?");
    params.push(extra.archivedAt, extra.reason ?? null);
  }
  // Activation / restauration explicites par Bibi : nouvelle référence pour le cycle
  // de vie, sinon une skill ancienne repasse `stale` (voire `archived`) au balayage suivant.
  if (extra.lastUsedAt !== undefined) {
    sets.push("last_used_at=?");
    params.push(extra.lastUsedAt);
  }
  db.prepare(`UPDATE skills SET ${sets.join(", ")} WHERE name=?`).run(...params, name);
  return getSkillRow(name)!;
}

/** draft / stale / archived → active. 409 si `invalid` ou déjà `active`. */
export function activateSkill(name: string, opts: { now?: Date; actor?: string } = {}): TransitionResult {
  const s = getSkillRow(name);
  if (!s) return notFound(name);
  if (s.status === "invalid") return { ok: false, status: 409, error: `skill invalide : ${s.invalid_reason ?? "motif inconnu"}` };
  if (s.status === "active") return { ok: false, status: 409, error: "déjà active" };
  const at = iso(opts.now);
  const skill = setStatus(name, "active", at, { archivedAt: null, reason: null, lastUsedAt: at });
  insertAuditEvent("skill.activated", opts.actor ?? "user", auditPayload(skill, { previous_status: s.status }));
  return { ok: true, skill };
}

/**
 * → archived. 409 si déjà archivée, épinglée ou `invalid` : une skill `invalid` ne
 * sort de cet état que par une revalidation réussie (fichier corrigé ⇒ `draft`),
 * jamais par archive → restore. Fichier et versions conservés.
 */
export function archiveSkill(name: string, reason: string | null, opts: { now?: Date; actor?: string } = {}): TransitionResult {
  const s = getSkillRow(name);
  if (!s) return notFound(name);
  if (s.status === "archived") return { ok: false, status: 409, error: "déjà archivée" };
  if (s.status === "invalid") {
    return { ok: false, status: 409, error: `skill invalide : corrige le fichier puis rescanne (${s.invalid_reason ?? "motif inconnu"})` };
  }
  if (s.pinned) return { ok: false, status: 409, error: "skill épinglée : désépingle-la avant d'archiver" };
  const at = iso(opts.now);
  const skill = setStatus(name, "archived", at, { archivedAt: at, reason });
  insertAuditEvent("skill.archived", opts.actor ?? "user", auditPayload(skill, { previous_status: s.status, reason }));
  return { ok: true, skill };
}

/** archived → active. 409 sinon. */
export function restoreSkill(name: string, opts: { now?: Date; actor?: string } = {}): TransitionResult {
  const s = getSkillRow(name);
  if (!s) return notFound(name);
  if (s.status !== "archived") return { ok: false, status: 409, error: `statut ${s.status} : seule une skill archivée se restaure` };
  const at = iso(opts.now);
  const skill = setStatus(name, "active", at, { archivedAt: null, reason: null, lastUsedAt: at });
  insertAuditEvent("skill.restored", opts.actor ?? "user", auditPayload(skill));
  return { ok: true, skill };
}

/** Épingle : immunise contre `stale` et l'archivage automatique. */
export function pinSkill(name: string, pinned: boolean, opts: { now?: Date; actor?: string } = {}): TransitionResult {
  const s = getSkillRow(name);
  if (!s) return notFound(name);
  db.prepare("UPDATE skills SET pinned=?, updated_at=? WHERE name=?").run(pinned ? 1 : 0, iso(opts.now), name);
  const skill = getSkillRow(name)!;
  insertAuditEvent("skill.pinned", opts.actor ?? "user", auditPayload(skill, { pinned }));
  return { ok: true, skill };
}

/** Transition pilotée par le cycle de vie (lifecycle.ts) : active → stale, stale → archived. */
export function lifecycleTransition(
  name: string,
  status: "stale" | "archived",
  opts: { now?: Date; reason?: string },
): SkillRow | null {
  const s = getSkillRow(name);
  if (!s) return null;
  const at = iso(opts.now);
  const skill = status === "archived"
    ? setStatus(name, "archived", at, { archivedAt: at, reason: opts.reason ?? null })
    : setStatus(name, "stale", at);
  insertAuditEvent(status === "archived" ? "skill.archived" : "skill.stale", "lifecycle",
    auditPayload(skill, { previous_status: s.status, reason: opts.reason ?? null, auto: true }));
  return skill;
}

/** Tout usage ramène `stale → active` (patron Hermes curator). */
function reviveIfStale(name: string, at: string): void {
  const s = getSkillRow(name);
  if (!s || s.status !== "stale") return;
  const skill = setStatus(name, "active", at);
  insertAuditEvent("skill.activated", "lifecycle", auditPayload(skill, { previous_status: "stale", via: "usage" }));
}

export function recordSkillInjection(names: string[], now?: Date): void {
  const at = iso(now);
  const stmt = db.prepare("UPDATE skills SET inject_count = inject_count + 1, last_used_at=? WHERE name=?");
  for (const name of names) {
    stmt.run(at, name);
    reviveIfStale(name, at);
  }
}

export function recordSkillInvocation(name: string, now?: Date): void {
  const at = iso(now);
  db.prepare("UPDATE skills SET invoke_count = invoke_count + 1, last_invoked_at=?, last_used_at=? WHERE name=?").run(at, at, name);
  reviveIfStale(name, at);
}

export function recordSkillView(name: string, now?: Date): void {
  const at = iso(now);
  db.prepare("UPDATE skills SET view_count = view_count + 1, last_used_at=? WHERE name=?").run(at, name);
  reviveIfStale(name, at);
}
