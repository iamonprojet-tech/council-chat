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

type DangerousPattern = { regex: RegExp; reason: string; severity: SafetyDecision["severity"] };

// Patterns d'arguments qu'on refuse systématiquement, indépendamment
// du serveur. Couvre les attaques de redirection vers localhost,
// file://, chemins systèmes, etc.
const GLOBAL_DANGEROUS_PATTERNS: DangerousPattern[] = [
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
  { regex: /(?:^|[\\/])\.git(?:[\\/]|$)/i, reason: ".git control directory forbidden", severity: "critical" },
  { regex: /(?:^|[\\/])\.gitattributes(?:$|[\\/])/i, reason: ".gitattributes forbidden", severity: "critical" },
  { regex: /(?:^|[\\/])\.gitmodules(?:$|[\\/])/i, reason: ".gitmodules forbidden", severity: "critical" },
  { regex: /^\/root(?:[\\/]|$)/, reason: "/root home forbidden", severity: "critical" },
  { regex: /(?:^|[\\/])\.env(?:\.[a-z]+)?(?:$|[^a-z])/i, reason: "dotenv file forbidden", severity: "high" },
  { regex: /(?:^|[\\/])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?(?:$|[^a-z])/i, reason: "ssh private key forbidden", severity: "critical" },
  // PR76 — patterns GitHub-sensibles (ASI03 Supply Chain + ASI08 Excessive Agency)
  { regex: /\b(?:force.?push|hard.?reset|delete.?repo)\b/i, reason: "github destructive op forbidden", severity: "critical" },
  { regex: /\.github\/workflows\/.*\.(?:yml|yaml)\b/i, reason: "github workflow file forbidden", severity: "critical" },
  { regex: /\b(?:SECRETS\.|GITHUB_TOKEN)\b/, reason: "github secrets / token exfil pattern", severity: "critical" },
];

// Ces motifs décrivent une exécution dans une page, pas le contenu d'un
// fichier source. Les appliquer au serveur filesystem empêchait toute
// création légitime d'une page HTML contenant sa balise <script>.
const BROWSER_DANGEROUS_PATTERNS: DangerousPattern[] = [
  // PR77 — patterns Playwright / browser (ASI03 navigation + ASI06 credential exfil)
  // NB : on utilise \b et non ^ car checkDangerousPatterns matche contre
  // un blob "key=value\nkey=value" — anchorer en début ne fonctionne pas.
  { regex: /\bjavascript:/i, reason: "javascript: scheme forbidden (XSS)", severity: "critical" },
  { regex: /\bdata:[^,]*base64/i, reason: "data: base64 scheme forbidden", severity: "critical" },
  // NOTE : file:// est déjà couvert plus haut par le pattern PR74 ; redundance volontaire
  // pour clarté docs PR77.
  { regex: /<script\b[^>]*>/i, reason: "script tag injection forbidden", severity: "critical" },
  { regex: /\bdocument\.(?:cookie|localStorage)\b/i, reason: "browser storage access forbidden", severity: "high" },
  { regex: /\bnavigator\.(?:credentials|geolocation)\b/i, reason: "navigator credentials/geo forbidden", severity: "high" },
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

function checkDangerousPatterns(req: ToolCallRequest): SafetyDecision | null {
  const blob = Object.entries(req.args)
    .map(([k, v]) => `${k}=${stringify(v)}`)
    .join("\n");
  for (const p of GLOBAL_DANGEROUS_PATTERNS) {
    if (p.regex.test(blob)) {
      return { allow: false, reason: p.reason, severity: p.severity };
    }
  }
  if (req.server === "playwright" || req.server === "browser_agent") {
    for (const p of BROWSER_DANGEROUS_PATTERNS) {
      if (p.regex.test(blob)) return { allow: false, reason: p.reason, severity: p.severity };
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
  const pattern = checkDangerousPatterns(req);
  if (pattern) return pattern;

  // 4. Tout passe → allow.
  return { allow: true, reason: "ok" };
}

/** Liste tous les patterns dangereux (exposé pour tests + UI debug). */
export function listDangerousPatterns(): readonly { regex: string; reason: string }[] {
  return [...GLOBAL_DANGEROUS_PATTERNS, ...BROWSER_DANGEROUS_PATTERNS].map((p) => ({
    regex: p.regex.source,
    reason: p.reason,
  }));
}
