import {
  beginAuditJsonlBuffering,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
} from "../db.ts";
import {
  consumeApprovedConfirm,
  createPendingConfirm,
  getPendingConfirm,
  verifyArgsSignature,
  type PendingConfirm,
} from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { normalizeSourceReferences, type SourceReference } from "./source-reference.ts";

export const MEMORY_QUALIFICATION_TOOL_ID = "continuity.memory.qualify";

export type QualifiedMemoryTier = "CORE" | "VERIFIED";

export interface QualifiedMemoryFact {
  memory_id: string;
  tier: QualifiedMemoryTier;
  content: string;
  source_references: SourceReference[];
}

interface MemoryRow {
  id: string;
  project_id: string;
  title: string;
  content: string;
  source_type: string;
  source_id: string | null;
  status: string;
}

interface QualificationRow extends MemoryRow {
  tier: QualifiedMemoryTier;
  evidence_ref_json: string;
  content_sha256: string;
  confirmation_id: string;
  qualified_by: string;
  qualified_at: string;
}

function memoryContentHash(row: Pick<MemoryRow, "title" | "content" | "source_type" | "source_id">): string {
  return sha256Canonical({
    title: row.title,
    content: row.content,
    source_type: row.source_type,
    source_id: row.source_id,
  });
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`qualification mémoire: ${field} requis`);
  }
  return value.trim();
}

function getActiveMemory(memoryId: string): MemoryRow {
  const memory = db.prepare(
    `SELECT id, project_id, title, content, source_type, source_id, status
     FROM memory_items WHERE id=?`,
  ).get(memoryId) as MemoryRow | undefined;
  if (!memory || memory.status !== "active") throw new Error("qualification mémoire: memory active introuvable");
  return memory;
}

function normalizeEvidenceReferences(references: SourceReference[]): SourceReference[] {
  return references.length === 0 ? [] : normalizeSourceReferences(references);
}

function qualificationArgs(
  memory: MemoryRow,
  tier: QualifiedMemoryTier,
  sourceReferences: SourceReference[],
): Record<string, unknown> {
  return {
    memory_id: memory.id,
    project_id: memory.project_id,
    tier,
    content_sha256: memoryContentHash(memory),
    source_references: sourceReferences,
  };
}

export function requestMemoryQualification(input: {
  memory_id: string;
  tier: QualifiedMemoryTier;
  source_references: SourceReference[];
  user_id: string;
}): PendingConfirm {
  if (input.tier !== "CORE" && input.tier !== "VERIFIED") throw new Error("qualification mémoire: tier invalide");
  const memory = getActiveMemory(input.memory_id);
  const references = normalizeEvidenceReferences(input.source_references);
  if (input.tier === "VERIFIED" && !references.some((reference) =>
    "test_run_id" in reference || "artifact_id" in reference || "checkpoint_id" in reference)) {
    throw new Error("qualification mémoire VERIFIED: preuve test/artefact/checkpoint requise");
  }
  return createPendingConfirm({
    user_id: requireText(input.user_id, "user_id"),
    tool_id: MEMORY_QUALIFICATION_TOOL_ID,
    args: qualificationArgs(memory, input.tier, references),
    risk_level: "high",
    reason: `Qualification mémoire ${memory.id} comme ${input.tier}`,
  });
}

export function qualifyMemoryForContinuity(input: {
  memory_id: string;
  tier: QualifiedMemoryTier;
  source_references: SourceReference[];
  confirm_id: string;
  user_id: string;
}): QualifiedMemoryFact {
  if (input.tier !== "CORE" && input.tier !== "VERIFIED") throw new Error("qualification mémoire: tier invalide");
  const memory = getActiveMemory(input.memory_id);
  const references = normalizeEvidenceReferences(input.source_references);
  if (input.tier === "VERIFIED" && !references.some((reference) =>
    "test_run_id" in reference || "artifact_id" in reference || "checkpoint_id" in reference)) {
    throw new Error("qualification mémoire VERIFIED: preuve test/artefact/checkpoint requise");
  }
  const pending = getPendingConfirm(input.confirm_id);
  if (!pending || pending.user_id !== input.user_id || pending.tool_id !== MEMORY_QUALIFICATION_TOOL_ID) {
    throw new Error("qualification mémoire: confirmation humaine incompatible");
  }
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    throw new Error("qualification mémoire: confirmation illisible");
  }
  if (!verifyArgsSignature(args, pending.args_signature)
      || canonicalJson(args) !== canonicalJson(qualificationArgs(memory, input.tier, references))) {
    throw new Error("qualification mémoire: confirmation altérée ou liée à une autre mémoire");
  }
  const existing = db.prepare(
    `SELECT m.id, m.project_id, m.title, m.content, m.source_type, m.source_id, m.status,
            q.tier, q.evidence_ref_json, q.content_sha256, q.confirmation_id,
            q.qualified_by, q.qualified_at
     FROM memory_items m JOIN continuity_memory_qualifications q ON q.memory_id=m.id
     WHERE m.id=?`,
  ).get(memory.id) as QualificationRow | undefined;
  if (pending.status === "used" && existing?.confirmation_id === input.confirm_id) {
    return qualificationToFact(existing);
  }
  if (pending.status !== "approved" || !pending.decided_at) {
    throw new Error(`qualification mémoire: confirmation non approuvée (${pending.status})`);
  }

  beginAuditJsonlBuffering();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = getActiveMemory(input.memory_id);
    if (memoryContentHash(current) !== memoryContentHash(memory)) {
      throw new Error("qualification mémoire: contenu modifié après la demande");
    }
    const consumed = consumeApprovedConfirm(input.confirm_id, input.user_id);
    if (!consumed.ok) throw new Error(`qualification mémoire: ${consumed.error ?? "confirmation non consommable"}`);
    const storedReferences = normalizeSourceReferences([
      ...references,
      { decision_id: input.confirm_id },
    ]);
    db.prepare(
      `INSERT INTO continuity_memory_qualifications
         (memory_id, tier, evidence_ref_json, content_sha256, confirmation_id, qualified_by, qualified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      current.id,
      input.tier,
      canonicalJson(storedReferences as unknown as JsonValue),
      memoryContentHash(current),
      input.confirm_id,
      input.user_id,
      pending.decided_at,
    );
    db.exec("COMMIT");
    flushAuditJsonlBuffer();
  } catch (error) {
    db.exec("ROLLBACK");
    discardAuditJsonlBuffer();
    throw error;
  }
  return listQualifiedMemoryFacts(memory.project_id).find((fact) => fact.memory_id === memory.id)!;
}

export function listQualifiedMemoryFacts(projectId: string): QualifiedMemoryFact[] {
  const rows = db.prepare(
    `SELECT m.id, m.project_id, m.title, m.content, m.source_type, m.source_id, m.status,
            q.tier, q.evidence_ref_json, q.content_sha256, q.confirmation_id,
            q.qualified_by, q.qualified_at
     FROM memory_items m
     JOIN continuity_memory_qualifications q ON q.memory_id=m.id
     WHERE m.project_id=? AND m.status='active'
     ORDER BY m.id ASC`,
  ).all(projectId) as unknown as QualificationRow[];
  return rows.map(qualificationToFact);
}

export function assertQualifiedMemoryFact(fact: QualifiedMemoryFact): QualifiedMemoryFact {
  const row = db.prepare(
    `SELECT m.id, m.project_id, m.title, m.content, m.source_type, m.source_id, m.status,
            q.tier, q.evidence_ref_json, q.content_sha256, q.confirmation_id,
            q.qualified_by, q.qualified_at
     FROM memory_items m
     JOIN continuity_memory_qualifications q ON q.memory_id=m.id
     WHERE m.id=? AND m.status='active'`,
  ).get(fact.memory_id) as QualificationRow | undefined;
  if (!row || row.tier !== fact.tier) throw new Error(`mémoire ${fact.memory_id}: non qualifiée CORE/VERIFIED`);
  const canonical = qualificationToFact(row);
  if (canonical.content !== fact.content) throw new Error(`mémoire ${fact.memory_id}: contenu différent de la source canonique`);
  return canonical;
}

function qualificationToFact(row: QualificationRow): QualifiedMemoryFact {
  if (memoryContentHash(row) !== row.content_sha256) {
    throw new Error(`mémoire ${row.id}: qualification obsolète ou corrompue`);
  }
  const evidence = JSON.parse(row.evidence_ref_json) as SourceReference[];
  return {
    memory_id: row.id,
    tier: row.tier,
    content: row.content,
    source_references: normalizeSourceReferences([...evidence, { memory_id: row.id }]),
  };
}
