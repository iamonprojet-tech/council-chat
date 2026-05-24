// PR74 — Safety gate pour toute tool call MCP.
//
// Default deny. Allow uniquement si :
//   1. Le serveur a été activé pour cette conv (toggle UI ON)
//   2. Tous les scopes requis par le tool sont déclarés dans la conv
//   3. Les arguments ne contiennent aucun pattern dangereux
//
// safetyVerdict() est PURE (pas d'I/O), pour permettre les tests unitaires
// faciles. Toute persistance (audit) est faite par l'appelant.
//
// IMPORTANT : ce hook est OBLIGATOIRE devant chaque dispatch d'une tool call.
// Aucune route de l'API ne doit appeler ToolAdapter.call() sans passer par
// safetyVerdict() d'abord. Le gateway.ts en force le passage.

import type { ToolCallRequest, SafetyContext, SafetyDecision } from "./types.ts";

// Patterns d'arguments qu'on refuse systématiquement, indépendamment
// du serveur. Couvre les attaques de redirection vers localhost,
// file://, chemins systèmes, etc.
const DANGEROUS_PATTERNS: { regex: RegExp; reason: string; severity: SafetyDecision["severity"] }[] = [
  { regex: /\bfile:\/\//i, reason: "file:// scheme forbidden", severity: "critical" },
  { regex: /\b127\.0\.0\.1\b|\blocalhost\b/i, reason: "localhost target forbidden", severity: "critical" },
  { regex: /\b(?:169\.254|0\.0\.0\.0)\b/i, reason: "link-local / wildcard target forbidden", severity: "critical" },
  { regex: /\/etc\/(?:passwd|shadow|sudoers)\b/i, reason: "system config path forbidden", severity: "critical" },
  { regex: /\/(?:proc|sys|dev)\/(?:self|kmsg|mem)\b/i, reason: "kernel/system pseudo-fs forbidden", severity: "critical" },
  { regex: /\.\.[\\/]/, reason: "path traversal forbidden", severity: "high" },
  { regex: /\bAWS_ACCESS_KEY|SECRET_KEY|API_KEY\b/i, reason: "credential exfiltration pattern", severity: "high" },
  // PR75 — patterns ajoutés pour le filesystem adapter
  { regex: /(?:^|[\\/])\.ssh(?:[\\/]|$)/i, reason: "ssh keys directory forbidden", severity: "critical" },
  { regex: /(?:^|[\\/])\.gnupg(?:[\\/]|$)/i, reason: "gnupg keyring forbidden", severity: "critical" },
  { regex: /^\/root(?:[\\/]|$)/, reason: "/root home forbidden", severity: "critical" },
  { regex: /(?:^|[\\/])\.env(?:\.[a-z]+)?(?:$|[^a-z])/i, reason: "dotenv file forbidden", severity: "high" },
  { regex: /(?:^|[\\/])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?(?:$|[^a-z])/i, reason: "ssh private key forbidden", severity: "critical" },
  // PR76 — patterns GitHub-sensibles (ASI03 Supply Chain + ASI08 Excessive Agency)
  { regex: /\b(?:force.?push|hard.?reset|delete.?repo)\b/i, reason: "github destructive op forbidden", severity: "critical" },
  { regex: /\.github\/workflows\/.*\.(?:yml|yaml)\b/i, reason: "github workflow file forbidden", severity: "critical" },
  { regex: /\b(?:SECRETS\.|GITHUB_TOKEN)\b/, reason: "github secrets / token exfil pattern", severity: "critical" },
  // PR77 — patterns browser-sensibles (ASI03 Supply Chain + ASI05 Improper Output Handling)
  // L'allowlist URL est appliquée côté adapter ; ces patterns couvrent les arguments
  // (selectors, text typed, URLs) quels que soient le tool browser appelé.
  // Note : `\b` au lieu de `^` car les args sont sérialisés en blob "key=value\n…"
  // avant matching (voir checkDangerousPatterns), donc l'ancre de début de string ne matche pas.
  { regex: /\bjavascript:/i, reason: "javascript: scheme forbidden (XSS injection vector)", severity: "critical" },
  { regex: /\bdata:[^,\s]*base64/i, reason: "data:base64 scheme forbidden (payload smuggling)", severity: "critical" },
  { regex: /<script\b[^>]*>/i, reason: "inline <script> tag forbidden in browser args", severity: "critical" },
  { regex: /\bdocument\.(?:cookie|localStorage)\b/i, reason: "DOM cookie/localStorage exfiltration pattern", severity: "critical" },
  { regex: /\bnavigator\.(?:credentials|geolocation)\b/i, reason: "navigator credentials/geolocation access forbidden", severity: "critical" },
];

function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function checkDangerousPatterns(args: Record<string, unknown>): SafetyDecision | null {
  const blob = Object.entries(args)
    .map(([k, v]) => `${k}=${stringify(v)}`)
    .join("\n");
  for (const p of DANGEROUS_PATTERNS) {
    if (p.regex.test(blob)) {
      return { allow: false, reason: p.reason, severity: p.severity };
    }
  }
  return null;
}

/**
 * Décide si une tool call peut être dispatchée.
 *
 * PURE FUNCTION : aucune dépendance à la DB ou au filesystem. Le caller
 * doit fournir `ctx` (en l'occurrence le gateway lit serverEnabled et
 * grantedScopes depuis l'état de la conv en SQLite).
 */
export function safetyVerdict(
  req: ToolCallRequest,
  ctx: SafetyContext,
): SafetyDecision {
  // 1. Toggle UI obligatoire.
  if (!ctx.serverEnabledForConv) {
    return {
      allow: false,
      reason: `server "${req.server}" not enabled for conversation`,
      severity: "high",
    };
  }

  // 2. Scope check : tous les requiredScopes doivent être grantés.
  const granted = new Set(ctx.grantedScopes);
  const missing = ctx.requiredScopes.filter((s) => !granted.has(s));
  if (missing.length > 0) {
    return {
      allow: false,
      reason: `missing required scopes: ${missing.join(", ")}`,
      severity: "high",
    };
  }

  // 3. Patterns d'arguments dangereux.
  const pattern = checkDangerousPatterns(req.args);
  if (pattern) return pattern;

  // 4. Tout passe → allow.
  return { allow: true, reason: "ok" };
}

/** Liste les patterns dangereux (exposé pour tests + UI debug). */
export function listDangerousPatterns(): readonly { regex: string; reason: string }[] {
  return DANGEROUS_PATTERNS.map((p) => ({ regex: p.regex.source, reason: p.reason }));
}
