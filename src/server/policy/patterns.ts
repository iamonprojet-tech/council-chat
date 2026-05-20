// Patterns sensibles détectés par le Policy Engine.
// Tout match déclenche une règle "block" (jamais d'auto-approve).
//
// Sources d'inspiration :
//   - audit Codex v0.2.x (secrets, redact)
//   - autopilot policy CLAUDE.md (ROUGE)
//   - recherche 2026 : arxiv 2504.15416 (minimum safeguards autonomous AI dev)
//   - cross-review 2026-05-20 (CROSS_REVIEW_2026-05-20.md) : durcissement
//     suite à l'audit Gemini + Codex.

// Helper : normalise les paths Windows (backslash → slash) pour que
// les patterns POSIX matchent quel que soit l'OS d'origine.
export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase();
}

/**
 * Mots/chemins sensibles dans les listes de fichiers d'un WO.
 *
 * Toutes les regex utilisent `\b` (word boundary) au lieu de `$` :
 * - `id_rsa$` ne matchait PAS `id_rsa.bak`, `id_rsa.old`, `id_rsa.tmp`
 *   → bypass trivial pointé par l'audit Gemini.
 * - `\bid_rsa\b` matche ces variantes en gardant la spécificité.
 *
 * Liste élargie suite à audit Codex :
 *   - `.aws/credentials`, `.ssh/config`, `authorized_keys`
 *   - `.envrc` (direnv)
 *   - `*.p8` (Apple push notif), `*.jks`, `*.pfx`, `*.keystore`
 *   - `*.crt`, `*.cer`, `*.csr` (PKI complet)
 */
export const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  // .env et variantes (.envrc, .env.local, .env.production, ...)
  // Idem : pas de \b avant `.`. Préfixe `/` ou début de chaîne.
  /(?:^|\/)\.envrc\b/i,
  /(?:^|\/)\.env(\.[a-z0-9_-]+)?\b/i,

  // Credentials JSON/YAML
  /\bcredentials?\.(json|ya?ml|toml|ini)\b/i,
  // Note : `.aws/credentials` ne peut pas avoir `\b` avant `.` car
  // les deux côtés sont non-word. On utilise un préfixe `/` (normalize
  // standardise toujours en `/`).
  /(?:^|\/)\.aws\/credentials\b/i,
  /\bgcp-?credentials?\b/i,
  /\bservice[-_]?account\.json\b/i,

  // SSH
  /\bid_rsa\b/i,
  /\bid_ed25519\b/i,
  /\bid_dsa\b/i,
  /\bid_ecdsa\b/i,
  /\bauthorized_keys\b/i,
  /(?:^|\/)\.ssh\/(config|known_hosts|allowed_signers)\b/i,

  // Package manager auth
  /\b\.npmrc\b/i,
  /\b\.pypirc\b/i,
  /\b\.netrc\b/i,
  /\bdocker.*config\.json\b/i,

  // PKI / cryptographic material
  /\b[^\/]*\.pem\b/i,
  /\b[^\/]*\.key\b/i,
  /\b[^\/]*\.p8\b/i,
  /\b[^\/]*\.p12\b/i,
  /\b[^\/]*\.pfx\b/i,
  /\b[^\/]*\.jks\b/i,
  /\b[^\/]*\.keystore\b/i,
  /\b[^\/]*\.kdbx\b/i,
  /\b[^\/]*\.(crt|cer|csr)\b/i,

  // Conteneurs de secrets
  /\bsecrets?\//i,
  /\bvault\//i,
  /\b\.secret(s)?\b/i,

  // Cloud credential files specifiques
  /\bgcloud[\/-_]credentials?\b/i,
  /\bazure[\/-_]profile\.json\b/i,
];

/**
 * Sujets sensibles dans goal/tasks/constraints/acceptance_criteria.
 * Élargi avec synonymes de suppression suite à audit Gemini.
 */
export const SENSITIVE_TOPIC_PATTERNS: RegExp[] = [
  // Suppression — fr/en complet
  /\bsupprim(er|ez|e|é|ée|és|ées)\b/i,
  /\beffac(er|ez|e|é|ée|és|ées)\b/i,
  /\b(wipe|destroy|purge|nuke|annihilate)\b/i,
  /\brm\s+-rf?\b/i,
  /\brm(dir)?\s+/i,

  // SQL destructif
  /\bdrop\s+(table|database|schema|index)\b/i,
  /\btruncate\s+table\b/i,
  /\bdelete\s+from\b/i,

  // Migrations / déploiement / prod
  /\bmigration\b/i,
  /\bproduction\b|\bprod\b/i,
  /\bdéploy(er|ement|ez|é|ée)\b|\bdeploy(ment|ed|ing)?\b/i,

  // Paiement / financier
  /\bpaiement\b|\bpayment\b|\bbilling\b|\bstripe\b/i,
  /\bcarte\s+(de\s+)?cr[eé]dit\b|\bcredit\s+card\b/i,
  /\biban\b|\bswift\b|\brib\b/i,

  // Permissions / sudo
  /\bauthorisation\b|\bauth[oz]/i,
  /\bsecret\b|\btoken\b|\bcredential/i,
  /\bsudo\b|\bdoas\b/i,
  /\bchmod\s+(\+x|7\d\d|6\d\d|777)\b/i,
  /\bchown\b/i,

  // Git destructif
  /\bforce[-_\s]?push\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-f/i,
  /\b--force\b|\b-f\b/i,
  /\b--no-verify\b/i,
];

/**
 * Sujets jamais auto-mergeables même si tests passent.
 * Élargi suite à audit Codex (oauth, jwt, session, login, etc.).
 */
export const NEVER_AUTO_TOPICS: RegExp[] = [
  // Auth — gros gap pointé par Codex
  /\bauth\b/i,
  /\boauth\b/i,
  /\bjwt\b/i,
  /\bsession\b/i,
  /\blogin\b|\blogout\b|\bsignin\b|\bsign-in\b|\bsign\s+in\b/i,
  /\bpassword\b|\bmot\s+de\s+passe\b/i,
  /\bpermission/i,
  /\brbac\b|\bacl\b/i,
  /\bSSO\b/i,
  /\bSAML\b/i,

  // Crypto
  /\bcrypto\b|\bchiffrement\b/i,
  /\bencrypt/i,
  /\bdecrypt/i,
  /\bsignature\b/i,
  /\bkeypair\b/i,

  // Sécurité
  /\bsecurity\b|\bs[éeè]curit[éeè]\b/i,
  /\bvulnerab/i,
  /\bCVE-\d{4}-\d+/i,

  // Paiement
  /\bpayment\b|\bpaiement\b|\bbilling\b/i,
  /\bcheckout\b/i,
  /\binvoice\b|\bfacture\b/i,

  // Migration / déploiement / prod
  /\bmigration\b/i,
  /\bproduction\b|\bprod\b/i,
  /\bdeploy\b|\bd[éeè]ploy/i,
  /\brelease\s+production\b/i,
];

/**
 * Cherche tous les patterns qui matchent dans le texte.
 * Le texte est passé tel quel pour les sujets ; pour les chemins,
 * passer dans normalizePath() d'abord.
 */
export function matchAny(patterns: RegExp[], text: string): string[] {
  const matches: string[] = [];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) matches.push(m[0]);
  }
  return matches;
}

/** Variante normalisant les chemins (slash unifiés, lowercase). */
export function matchAnyPath(patterns: RegExp[], path: string): string[] {
  return matchAny(patterns, normalizePath(path));
}
