// Audit log dédié au chat council (H4 — COUNCIL_STRATEGY v0.3).
//
// L'audit existant (insertAuditEvent dans db.ts) couvre les
// événements infra (run, work order, idempotency). Ce module en
// complète l'usage avec des événements SÉCURITÉ liés au chat :
//
//   - chat.injection.detected
//   - chat.message.sanitized
//   - chat.message.oversized
//   - chat.suspicious.url
//
// Tous les événements passent par insertAuditEvent (table append-only,
// trigger SQL bloque UPDATE — déjà en place).
import { insertAuditEvent, type AuditEvent } from "../db.ts";
import type { InjectionHit, InjectionVerdict } from "./prompt_injection.ts";
import type { ValidationResult } from "./message_validation.ts";

export function logInjectionDetected(
  source: string,
  connectorId: string,
  verdict: InjectionVerdict,
  hits: InjectionHit[],
): AuditEvent {
  return insertAuditEvent("chat.injection.detected", source, {
    connectorId,
    verdict,
    hitCount: hits.length,
    categories: [...new Set(hits.map((h) => h.category))],
    topConfidence: hits.length > 0
      ? Math.max(...hits.map((h) => h.confidence))
      : 0,
    // On NE log PAS le contenu des matches dans l'audit (risque
    // re-fuite). Juste les patterns identifiés.
    patterns: hits.map((h) => h.pattern),
  });
}

export function logMessageSanitized(
  source: string,
  connectorId: string,
  result: ValidationResult,
): AuditEvent {
  return insertAuditEvent("chat.message.sanitized", source, {
    connectorId,
    warnings: result.warnings,
    sanitizedLength: result.sanitized.length,
  });
}

export function logSuspiciousActivity(
  source: string,
  kind: "url" | "base64-blob" | "hex-blob" | "oversized",
  connectorId: string,
  details: Record<string, unknown>,
): AuditEvent {
  return insertAuditEvent(`chat.suspicious.${kind}`, source, {
    connectorId,
    ...details,
  });
}
