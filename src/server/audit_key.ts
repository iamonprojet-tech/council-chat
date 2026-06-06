// src/server/audit_key.ts — clé de la chaîne d'audit HMAC-keyed (item 3, audit Codex).
//
// Pourquoi ce module séparé : `db.ts` ne peut PAS importer `getGatewayMasterKey`
// (credentials.ts) car credentials.ts importe déjà `db` depuis db.ts → cycle.
// On résout par INJECTION : index.ts appelle `setAuditKeyResolver(getGatewayMasterKey)`
// au boot (après chargement de credentials), et db.ts importe `getAuditKey` d'ici
// (aucun import de db ni credentials ici → pas de cycle).
//
// Sécurité (audit Codex Q3c/Q3d) :
//   - On NE réutilise PAS la master key brute : on dérive une SOUS-CLÉ dédiée via
//     HKDF-SHA256 (label "boby.audit-chain.v1"). Compromission d'un usage ne
//     donne pas l'autre, et le rôle "signe la chaîne d'audit" est isolé.
//   - HMAC-keyed n'apporte une VRAIE tamper-evidence que si la master key n'est
//     PAS dans la même DB volée → la migration EXIGE d'abord la purge de
//     `settings.gateway.master_key` (sinon = théâtre de sécurité). Cf CDC/runbook.
//   - La défense ultime contre réécriture DB complète reste un ancrage externe
//     WORM/R2 (non câblé ici — étape suivante).

import { createHmac, hkdfSync } from "node:crypto";

const HKDF_INFO = "boby.audit-chain.v1";
const SUBKEY_BYTES = 32;

let resolver: (() => Buffer) | null = null;
let cachedSubkey: Buffer | null = null;

/**
 * Injecté au boot par index.ts : `setAuditKeyResolver(getGatewayMasterKey)`.
 * Le resolver renvoie la master key (env-first en prod). Idempotent.
 */
export function setAuditKeyResolver(fn: () => Buffer): void {
  resolver = fn;
  cachedSubkey = null; // re-dérivera à la prochaine demande
}

/**
 * Sous-clé HMAC dédiée à la chaîne d'audit, dérivée de la master key par HKDF.
 * Renvoie `null` si aucun resolver n'est encore injecté (boot très tôt, ou
 * dev/test sans clé) → l'appelant décide (insert avant activation = SHA256 ;
 * APRÈS activation = fail-closed, jamais de fallback silencieux).
 */
export function getAuditKey(): Buffer | null {
  if (cachedSubkey) return cachedSubkey;
  if (!resolver) return null;
  const master = resolver(); // peut throw (ex: prod sans BOBY_GATEWAY_KEY = FATAL en amont)
  // HKDF-Expand/Extract : salt vide (master déjà haute entropie, 256 bits), info = label.
  const sub = hkdfSync("sha256", master, Buffer.alloc(0), HKDF_INFO, SUBKEY_BYTES);
  cachedSubkey = Buffer.from(sub);
  return cachedSubkey;
}

/** HMAC-SHA256(sous-clé, message) en hex. Throw si la clé est absente (fail-closed). */
export function hmacEventHash(message: string): string {
  const key = getAuditKey();
  if (!key) {
    throw new Error(
      "audit chain HMAC actif mais clé indisponible (fail-closed) — " +
        "BOBY_GATEWAY_KEY absente ? resolver non injecté ? Cf boot invariant.",
    );
  }
  return createHmac("sha256", key).update(message).digest("hex");
}

/** Test-only : remet à zéro resolver + cache (isolation entre tests). */
export function resetAuditKeyForTest(): void {
  resolver = null;
  cachedSubkey = null;
}
