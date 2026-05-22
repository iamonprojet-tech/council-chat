// Hash-chain SHA256 sur les events de job — un patch malicieux (ou un
// bug) ne peut pas réécrire l'historique sans casser la chaîne en aval.
//
// Chaque event hash = SHA256(prev_hash || job_id || seq || from || to || payload_canon || created_at).
// Le tout premier event d'un job utilise prev_hash = GENESIS_HASH (sha256 de "boby-jobs-v3").
//
// payload_canon = JSON.stringify avec clés triées (canonicalisation déterministe).
// Sans ça, deux serializations valides du même payload donneraient deux hashes différents.

import { createHash } from "node:crypto";

import type { JobState } from "./state-machine.ts";

/** Hash racine de toute chaîne d'events. Identique pour tous les jobs. */
export const GENESIS_HASH: string = createHash("sha256")
  .update("boby-jobs-v3")
  .digest("hex");

export interface EventHashInput {
  prevHash: string;
  jobId: string;
  seq: number;
  fromState: JobState | null; // null pour le premier event (création du job)
  toState: JobState;
  payload: unknown;
  createdAt: string; // ISO 8601
}

/** Sérialise un payload de façon déterministe (clés triées récursivement). */
export function canonicalizePayload(payload: unknown): string {
  return JSON.stringify(payload, sortReplacer);
}

function sortReplacer(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    sorted[k] = obj[k];
  }
  return sorted;
}

/** Calcule le hash d'un event. Fonction pure, déterministe. */
export function computeEventHash(input: EventHashInput): string {
  const h = createHash("sha256");
  h.update(input.prevHash);
  h.update("|");
  h.update(input.jobId);
  h.update("|");
  h.update(String(input.seq));
  h.update("|");
  h.update(input.fromState ?? "");
  h.update("|");
  h.update(input.toState);
  h.update("|");
  h.update(canonicalizePayload(input.payload));
  h.update("|");
  h.update(input.createdAt);
  return h.digest("hex");
}
