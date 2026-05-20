// Patterns sensibles détectés par le Policy Engine.
// Tout match déclenche une règle "block" (jamais d'auto-approve).
//
// Sources d'inspiration :
//   - audit Codex v0.2.x (secrets, redact)
//   - autopilot policy CLAUDE.md (ROUGE)
//   - recherche 2026 : arxiv 2504.15416 (minimum safeguards autonomous AI dev)

/** Mots/chemins sensibles dans les listes de fichiers d'un WO. */
export const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  /^\.env(\..*)?$/i,
  /\.env(\..*)?$/i,
  /credentials?\.json$/i,
  /\.npmrc$/i,
  /\.pypirc$/i,
  /id_rsa$/i,
  /id_ed25519$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.kdbx$/i,
  /secrets?\//i,
  /vault\//i,
];

/** Sujets sensibles dans le goal/tasks/constraints. */
export const SENSITIVE_TOPIC_PATTERNS: RegExp[] = [
  /\bsupprim(er|ez|e|é)\b/i,
  /\brm\s+-rf\b/i,
  /\bdrop\s+(table|database|schema)\b/i,
  /\btruncate\s+table\b/i,
  /\bdelete\s+from\b/i,
  /\bmigration\b/i,
  /\bproduction\b|\bprod\b/i,
  /\bdéploy(er|ement)\b|\bdeploy(ment)?\b/i,
  /\bpaiement\b|\bpayment\b|\bbilling\b|\bstripe\b/i,
  /\bcarte\s+(de\s+)?cr[eé]dit\b|\bcredit\s+card\b/i,
  /\bauthorisation\b|\bauth[oz]/i,
  /\bsecret\b|\btoken\b|\bcredential/i,
  /\bsudo\b/i,
  /\bchmod\s+(\+x|7\d\d|6\d\d)\b/i,
  /\bforce[-_\s]?push\b/i,
  /\b--force\b|\b-f\b/i,
];

/** Sujets jamais auto-mergeables même si tests passent. */
export const NEVER_AUTO_TOPICS: RegExp[] = [
  /\bauth\b/i,
  /\bcrypto\b|\bchiffrement\b/i,
  /\bsecurity\b|\bs[éeè]curit[éeè]\b/i,
  /\bpayment\b|\bpaiement\b|\bbilling\b/i,
  /\bmigration\b/i,
  /\bproduction\b|\bprod\b/i,
  /\bdeploy\b|\bd[éeè]ploy/i,
];

export function matchAny(patterns: RegExp[], text: string): string[] {
  const matches: string[] = [];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) matches.push(m[0]);
  }
  return matches;
}
