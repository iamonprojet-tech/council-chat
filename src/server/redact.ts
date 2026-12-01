// Redactor central : masque les secrets et tokens dans tout texte avant
// qu'il parte en log JSONL, en trace observabilité (Langfuse v0.2.1) ou en
// flux d'executor diffusé sur WebSocket.
//
// Les messages de chat « normaux » (réponses des IA aux questions) ne sont
// PAS passés au redactor pour ne pas masquer du contenu légitime que Bibi
// veut voir dans son fil.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { dataPath } from "./data_root.ts";

interface Pattern {
  kind: string;
  re: RegExp;
}

// Motifs avec préfixe explicite : faible taux de faux positifs.
// Patterns élargis suite à l'audit Codex v0.2.0.
const BUILTIN: Pattern[] = [
  // Clés Anthropic — avant OpenAI car partage le préfixe `sk-`.
  // (?<![A-Za-z0-9]) : « task-… » ou « risk-… » (mots à tiret) ne sont pas des clés.
  { kind: "anthropic-key", re: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/g },
  // OpenAI standard + fine-tune + session.
  { kind: "openai-key", re: /(?<![A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "openai-session", re: /\bsess-[A-Za-z0-9_-]{20,}/g },
  // Stripe live et test.
  { kind: "stripe-key", re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}/g },
  // GitHub : PAT classique, fine-grained, app, OAuth.
  { kind: "github-token", re: /gh[psoru]_[A-Za-z0-9]{30,}/g },
  { kind: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  // GitLab PAT.
  { kind: "gitlab-pat", re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  // Google API key.
  { kind: "google-key", re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  // AWS Access Key (classique + session ASIA).
  { kind: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  // HuggingFace.
  { kind: "huggingface-token", re: /\bhf_[A-Za-z0-9]{30,}/g },
  // npm token.
  { kind: "npm-token", re: /\bnpm_[A-Za-z0-9]{30,}/g },
  // Slack (xoxa/b/p/r/s/c).
  { kind: "slack-token", re: /\bxox[abprsc]-[A-Za-z0-9-]{10,}/g },
  // Sentry DSN.
  { kind: "sentry-dsn", re: /\bhttps?:\/\/[a-f0-9]+@[^\s/]+\/[0-9]+\b/g },
  // PEM clés privées (multi-ligne couvert par dotall).
  {
    kind: "pem-private",
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  // JWT (3 segments base64-url séparés par `.`).
  {
    kind: "jwt",
    re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  },
  // En-tête Authorization : toute la valeur (Bearer/Basic/Token + secret, ou secret nu), en texte comme en JSON.
  { kind: "auth-header", re: /(?<=Authorization["']?\s*:\s*["']?)(?:Digest\s+(?:[^\r\n"']|"[^"]*")+|(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;]+)/gi },
  // Bearer générique.
  { kind: "bearer", re: /Bearer\s+[A-Za-z0-9._\-=]{20,}/g },
  // Affectation explicite `password=...`, `secret=...`, `token=...`.
  {
    kind: "credential-assign",
    re: /\b(password|passwd|secret|token|api_?key)\s*[:=]\s*['"]?[^\s'"&]+/gi,
  },
  // Affectation type variable d'env `PREFIX_API_KEY=…`, `_TOKEN=…`, `_SECRET=…`.
  // Le motif credential-assign ci-dessus rate ces formes : `\b` ne déclenche pas
  // après un `_` (word char), donc `PERPLEXITY_API_KEY=` passait en clair.
  // Suffixes alignés sur env_scrub.ts (SECRET_KEY_PATTERN). Uppercase-only
  // (= forme des variables d'env) pour limiter les faux positifs en prose.
  // (audit sécu 2026-06-15, F2 : PERPLEXITY/COMPOSIO/OPENROUTER/BRAVE/TAVILY/FAL/E2B fuyaient.)
  {
    kind: "env-credential",
    re: /\b[A-Z][A-Z0-9_]*_(?:API_?KEY|APIKEY|KEY|TOKEN|SECRET|PASSWORD|ACCESS_KEY|CLIENT_SECRET|PRIVATE_KEY)\s*[:=]\s*['"]?[^\s'"&]+/g,
  },
  // Valeurs à préfixe distinctif (rattrape un token nu, sans `KEY=`). Composio
  // est le plus sensible (accès Gmail/GitHub OAuth). OpenRouter `sk-or-…` est
  // déjà couvert par le motif openai-key (`sk-…`).
  { kind: "perplexity-key", re: /\bpplx-[A-Za-z0-9]{20,}/g },
  { kind: "composio-key", re: /\bcomp_sk_[A-Za-z0-9._-]{16,}/g },
  { kind: "tavily-key", re: /\btvly-[A-Za-z0-9]{16,}/g },
  { kind: "e2b-key", re: /\be2b_[A-Za-z0-9]{16,}/g },
  // Clé en query string : `?api_key=…` ou `&token=…`.
  {
    kind: "url-credential",
    re: /([?&](?:api_?key|token|access_token|key)=)[^&\s]+/gi,
  },
];

let userPatterns: Pattern[] | null = null;
function loadUserPatterns(): Pattern[] {
  if (userPatterns !== null) return userPatterns;
  const path = dataPath("redact.local.json");
  if (!existsSync(path)) {
    userPatterns = [];
    return userPatterns;
  }
  try {
    const arr = JSON.parse(readFileSync(path, "utf8")) as Array<
      string | { kind?: string; pattern: string; flags?: string }
    >;
    userPatterns = arr.map((entry) => {
      if (typeof entry === "string") {
        // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- patterns de redaction issus de la config opérateur (BOBY_REDACT_PATTERNS), pas d'input externe ; le try/catch englobant neutralise un pattern invalide.
        return { kind: "user", re: new RegExp(entry, "g") };
      }
      return {
        kind: entry.kind ?? "user",
        // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- idem : pattern de config opérateur, pas d'input externe.
        re: new RegExp(entry.pattern, entry.flags ?? "g"),
      };
    });
  } catch {
    userPatterns = [];
  }
  return userPatterns;
}

// Affectation d'un mot de passe ou d'une clé : entre guillemets (8 caractères et plus), ou sans guillemets avec au
// moins un chiffre (une valeur sans chiffre est presque toujours du code : `token = getToken`).
const ASSIGNED_SECRET = /\b(?:password|passwd|api_?key|secret|token)\s*[:=]\s*(?:['"][^'"]{8,}['"]|(?=[^\s'"&]*\d)[^\s'"&()]{8,})/i;
const ASSIGNMENT_KINDS = new Set(["credential-assign", "env-credential", "url-credential"]);

/**
 * Ce texte contient-il un secret reconnaissable (clé à préfixe connu, PEM, JWT, Bearer, en-tête
 * Authorization, mot de passe affecté) ? Test de refus ou d'écartement : plus prudent sur les faux
 * positifs que `redact`, qui masque aussi les simples affectations `clé=valeur`.
 */
export function looksLikeSecret(text: string): boolean {
  return BUILTIN.some(({ kind, re }) => !ASSIGNMENT_KINDS.has(kind) && new RegExp(re.source, re.flags.replace("g", "")).test(text))
    || ASSIGNED_SECRET.test(text);
}

export interface RedactResult {
  text: string;
  hits: number;
}

/**
 * Remplace tout secret reconnu par `[REDACTED:<kind>]`. Renvoie le texte
 * redacté et le nombre de hits — utile pour audit ou pour décider d'un
 * comportement (bloquer un envoi, alerter, etc.).
 */
export function redact(input: string): RedactResult {
  if (!input) return { text: input ?? "", hits: 0 };
  let text = input;
  let hits = 0;
  for (const { kind, re } of [...BUILTIN, ...loadUserPatterns()]) {
    // Recréer un RegExp local : `g` garde l'état lastIndex entre appels.
    const local = new RegExp(re.source, re.flags);
    text = text.replace(local, (match: string, ...args: unknown[]) => {
      hits++;
      // Pour `url-credential` on garde le « ?api_key= » et on remplace la valeur.
      if (kind === "url-credential" && typeof args[0] === "string") {
        return `${args[0]}[REDACTED]`;
      }
      // Pour `credential-assign`/`env-credential` on conserve le `key=` pour la lisibilité.
      if (kind === "credential-assign" || kind === "env-credential") {
        const eq = match.indexOf("=");
        const colon = match.indexOf(":");
        const idx = eq >= 0 && (colon < 0 || eq < colon) ? eq : colon;
        if (idx > 0) return `${match.slice(0, idx + 1)} [REDACTED]`;
      }
      return `[REDACTED:${kind}]`;
    });
  }
  return { text, hits };
}

/** Variante pratique : ne renvoie que le texte. */
export function redactText(input: string): string {
  return redact(input).text;
}

/** Redact en profondeur les valeurs string d'un objet (sans toucher aux clés). */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v);
    }
    return out as unknown as T;
  }
  return value;
}
