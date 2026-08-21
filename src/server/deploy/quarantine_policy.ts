// Politique de bascule — déclaration EXPLICITE des quarantaines attendues.
//
// La gate de bascule exige `degraded:false`. Or cinq jobs historiques DOIVENT
// être gelés au premier boot du candidat : c'est le comportement correct, aucun
// reçu n'est fabriqué. Sans mécanisme, les deux exigences se contredisent et il
// ne reste que deux issues malhonnêtes — mentir sur la santé, ou déployer les
// yeux fermés.
//
// La sortie est de RENDRE COMPTE : la release déclare, fichier à l'appui, quels
// gels elle attend et pour quel motif. Ces gels-là sont acquittés durablement,
// donc non dégradants ; **tout le reste** l'est encore. Trois garde-fous
// empêchent cet acquittement de devenir un tapis sous lequel balayer :
//
//   1. il est nominatif — un job_id précis, pas un motif générique ;
//   2. il est lié au MOTIF — le même job gelé pour une autre raison redevient
//      dégradant (`reason_mismatch`) ;
//   3. il EXPIRE — passé `expires_at`, le gel non traité redevient dégradant.
//
// Le fichier de politique est une donnée de release, pas du code : il vit dans
// `deploy/release/quarantine-policy.json` et est relu à chaque boot.

import { readFileSync } from "node:fs";
import { ackQuarantine, listQuarantineAcks, revokeQuarantineAck } from "../jobs/quarantine.ts";

export const QUARANTINE_POLICY_SCHEMA = "boby.quarantine-policy.v1";

/** Chemin par défaut, relatif à la racine du dépôt. */
export const QUARANTINE_POLICY_PATH = "deploy/release/quarantine-policy.json";

export interface ExpectedQuarantine {
  jobId: string;
  reason: string;
}

export interface QuarantinePolicy {
  releaseId: string;
  ackedBy: string;
  expiresAt: string;
  expected: ExpectedQuarantine[];
}

export class QuarantinePolicyError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "QuarantinePolicyError";
    this.code = code;
  }
}

const ID = /^[A-Za-z0-9:._-]{1,128}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

function fail(message: string, code: string): never {
  throw new QuarantinePolicyError(message, code);
}

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== "string" || !ID.test(value)) {
    fail(`champ ${key} invalide dans la politique de quarantaine`, "POLICY_FIELD_INVALID");
  }
  return value;
}

/** Valide la forme du document. Toute anomalie échoue fermé. */
export function parseQuarantinePolicy(raw: string): QuarantinePolicy {
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    fail("politique de quarantaine illisible", "POLICY_UNREADABLE");
  }
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    fail("politique de quarantaine malformée", "POLICY_MALFORMED");
  }
  const root = document as Record<string, unknown>;
  if (root.schema_version !== QUARANTINE_POLICY_SCHEMA) {
    fail(`schema_version inattendu: ${String(root.schema_version)}`, "POLICY_SCHEMA_UNEXPECTED");
  }
  const expiresAt = root.expires_at;
  if (typeof expiresAt !== "string" || !ISO_INSTANT.test(expiresAt)) {
    fail("expires_at invalide dans la politique de quarantaine", "POLICY_FIELD_INVALID");
  }
  const entries = root.expected;
  if (!Array.isArray(entries)) {
    fail("expected doit être un tableau", "POLICY_FIELD_INVALID");
  }
  const seen = new Set<string>();
  const expected: ExpectedQuarantine[] = [];
  for (const item of entries) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      fail("entrée expected malformée", "POLICY_MALFORMED");
    }
    const entry = item as Record<string, unknown>;
    const jobId = readString(entry, "job_id");
    const reason = readString(entry, "reason");
    if (seen.has(jobId)) fail(`job_id dupliqué dans expected: ${jobId}`, "POLICY_DUPLICATE");
    seen.add(jobId);
    expected.push({ jobId, reason });
  }
  return {
    releaseId: readString(root, "release_id"),
    ackedBy: readString(root, "acked_by"),
    expiresAt,
    expected,
  };
}

/** Lit et valide le fichier de politique. */
export function loadQuarantinePolicy(path: string): QuarantinePolicy {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    fail(
      `politique de quarantaine introuvable (${path}): ${error instanceof Error ? error.message : String(error)}`,
      "POLICY_MISSING",
    );
  }
  return parseQuarantinePolicy(raw);
}

export interface PolicyApplication {
  releaseId: string;
  /** Acquittements créés ou mis à jour. */
  applied: string[];
  /** Acquittements retirés parce qu'ils ne sont plus déclarés. */
  revoked: string[];
  /** True si la politique elle-même est périmée : rien n'est acquitté. */
  expired: boolean;
}

/**
 * Applique la politique de façon IDEMPOTENTE : les jobs déclarés sont acquittés,
 * et tout acquittement portant le même `acked_by` mais absent de la déclaration
 * est RETIRÉ. Un acquittement posé à la main par un opérateur (autre `acked_by`)
 * n'est jamais touché.
 *
 * Si la politique est expirée, aucun acquittement n'est posé — le candidat
 * démarre dégradé, ce qui est le comportement voulu : une politique périmée ne
 * doit pas continuer à verdir la gate.
 */
export function applyQuarantinePolicy(
  policy: QuarantinePolicy,
  nowIso: string,
): PolicyApplication {
  if (!ISO_INSTANT.test(nowIso)) fail("horodatage invalide", "POLICY_FIELD_INVALID");
  const result: PolicyApplication = {
    releaseId: policy.releaseId,
    applied: [],
    revoked: [],
    expired: policy.expiresAt <= nowIso,
  };
  const declared = new Set<string>();
  if (!result.expired) {
    for (const entry of policy.expected) {
      declared.add(entry.jobId);
      ackQuarantine({
        jobId: entry.jobId,
        reason: entry.reason,
        ackedBy: policy.ackedBy,
        expiresAt: policy.expiresAt,
        note: `politique de bascule ${policy.releaseId}`,
        nowIso,
      });
      result.applied.push(entry.jobId);
    }
  }
  for (const ack of listQuarantineAcks()) {
    if (ack.ackedBy !== policy.ackedBy) continue;
    if (declared.has(ack.jobId)) continue;
    if (revokeQuarantineAck(ack.jobId)) result.revoked.push(ack.jobId);
  }
  return result;
}
