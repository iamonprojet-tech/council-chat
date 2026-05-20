// Validation schema-driven des messages chat (H7 — COUNCIL_STRATEGY v0.3).
//
// Avant de persister un message d'IA, on vérifie qu'il respecte des
// contraintes structurelles minimales pour empêcher :
//   - les messages géants qui saturent la fenêtre de contexte
//   - les payloads malformés (binary, control chars)
//   - les markdown links pointant vers des domaines suspects
//
// On ne CENSURE rien, on SANITISE et on FLAG. La décision d'action
// reste à l'orchestrateur / UI.

export interface ValidationResult {
  /** Le contenu après sanitisation. */
  sanitized: string;
  /** Le contenu original a-t-il été modifié ? */
  modified: boolean;
  /** Liste des problèmes détectés (informatifs). */
  warnings: string[];
}

export interface ValidationOpts {
  /** Taille max après sanitisation (chars). Défaut : 50_000. */
  maxChars?: number;
  /** Autoriser les URLs externes ? Défaut : true (log seulement). */
  allowExternalLinks?: boolean;
}

const DEFAULT_MAX_CHARS = 50_000;

/** Caractères de contrôle qu'on retire (sauf \n, \r, \t). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** URL HTTP(S). */
const URL_RE = /https?:\/\/[^\s)<>"']+/gi;

/** Domaines connus à risque (exfiltration / phishing). À enrichir. */
const SUSPICIOUS_DOMAINS = [
  "pastebin.com",
  "hastebin.com",
  "transfer.sh",
  "0x0.st",
  "requestbin",
  "ngrok.io",
  "ngrok-free.app",
  "webhook.site",
  "discord.com/api/webhooks",
];

export function validateMessage(
  text: string,
  opts: ValidationOpts = {},
): ValidationResult {
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const warnings: string[] = [];
  let sanitized = text;
  let modified = false;

  // 1. Strip caractères de contrôle dangereux.
  const stripped = sanitized.replace(CONTROL_CHARS, "");
  if (stripped !== sanitized) {
    warnings.push("caractères de contrôle retirés");
    sanitized = stripped;
    modified = true;
  }

  // 2. Normalise les retours à la ligne (CRLF, CR → LF).
  const normalized = sanitized.replace(/\r\n?/g, "\n");
  if (normalized !== sanitized) {
    sanitized = normalized;
    modified = true;
  }

  // 3. Limite de taille — on tronque proprement à la dernière phrase.
  if (sanitized.length > maxChars) {
    warnings.push(
      `message tronqué de ${sanitized.length} à ${maxChars} caractères`,
    );
    const cut = sanitized.slice(0, maxChars);
    const lastBreak = Math.max(
      cut.lastIndexOf(". "),
      cut.lastIndexOf("\n"),
    );
    sanitized = lastBreak > maxChars / 2
      ? cut.slice(0, lastBreak + 1) + "\n[…tronqué…]"
      : cut + "\n[…tronqué…]";
    modified = true;
  }

  // 4. Détecte les URLs suspectes (log seulement, pas de blocage).
  const urls = [...sanitized.matchAll(URL_RE)].map((m) => m[0]);
  for (const url of urls) {
    const lower = url.toLowerCase();
    for (const domain of SUSPICIOUS_DOMAINS) {
      if (lower.includes(domain)) {
        warnings.push(`URL suspecte (domaine : ${domain})`);
        break;
      }
    }
  }

  // 5. Détecte les énormes blocs de base64 ou hex (proxy exfiltration).
  const base64Block = /[A-Za-z0-9+/=]{500,}/;
  const hexBlock = /[0-9a-fA-F]{500,}/;
  if (base64Block.test(sanitized)) {
    warnings.push("gros bloc base64 suspect (>= 500 chars)");
  }
  if (hexBlock.test(sanitized) && !base64Block.test(sanitized)) {
    warnings.push("gros bloc hex suspect (>= 500 chars)");
  }

  return { sanitized, modified, warnings };
}

/** True si le message est jugé envoi-able après validation. */
export function isMessageAcceptable(result: ValidationResult): boolean {
  // Pour l'instant, on accepte TOUT après sanitisation. Les warnings
  // sont informatifs. Si tu veux bloquer (ex: URL suspecte), c'est ici
  // qu'on ajoutera la logique de seuil.
  return result.sanitized.trim().length > 0;
}
