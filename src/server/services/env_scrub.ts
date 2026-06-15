// Sécurité v0.97.2 (audit Codex sur PR-COHESION) — scrubber pour empêcher
// la fuite des creds adapter injectées dynamiquement dans process.env
// vers les sous-processus spawné (terminal pty, pod runner, classroom job).
//
// Pourquoi ce fichier existe :
// Quand Bibi installe E2B/Higgsfield/Tavily/Perplexity via l'UI marketplace,
// la cred décryptée est injectée dans process.env pour que l'adapter built-in
// la lise. Mais 3 services (terminal_pty, pod_runner, classroom_job) spawn
// des sous-processus en héritant {...process.env}. Sans scrub → la clé
// fuite dans :
//   - le terminal interactif (Bibi peut faire `echo $E2B_API_KEY` mais OK
//     en single-user, par contre toute commande qui fork un sub-shell
//     hérite aussi)
//   - les jobs RunPod (pas attendu)
//   - les classroom jobs (lance des LLM CLI externes)
//
// Garantie : boby = mono-user (Bibi). Cette protection est de l'hygiène,
// pas une défense contre Bibi lui-même. Si tu rends boby multi-user un
// jour, refais le design des creds.

// Liste explicite (documentaire) des creds connues. NB : ne plus s'y fier
// seule — l'audit sécu 31-mai a montré qu'elle périme à chaque nouvelle clé
// (COMPOSIO_API_KEY, OPENROUTER_API_KEY, FAL/BRAVE, OAuth secrets, bot token…
// fuyaient toutes dans le terminal pty interactif). On combine donc cette
// liste avec un scrub PAR MOTIF (isSecretEnvKey) auto-maintenu.
const ADAPTER_SECRET_ENV_VARS = [
  // Master key AES/HMAC — aucun suffixe du motif ne la capte (`_KEY` seul n'y
  // est pas) ; ajout explicite (audit sécu 2026-06-15, F10). Aucun sous-process
  // (terminal/pod/classroom/MCP) n'en a besoin.
  "BOBY_GATEWAY_KEY",
  "E2B_API_KEY",
  "HIGGSFIELD_API_KEY",
  "TAVILY_API_KEY",
  "PERPLEXITY_API_KEY",
  "BROWSERBASE_API_KEY",
  "BROWSERBASE_PROJECT_ID",
  "OPENROUTER_API_KEY",
  "COMPOSIO_API_KEY",
  "COMPOSIO_GMAIL_MCP_URL",
  "COMPOSIO_GITHUB_MCP_URL",
  "FAL_API_KEY",
  "FAL_KEY",
  "BRAVE_SEARCH_API_KEY",
  "TELEGRAM_BOT_TOKEN",
];

// Motifs de clés secrètes : tout subprocess (terminal pty, pod runner,
// classroom job) hérite d'un env SANS aucune cred applicative. Les agents CLI
// (claude/codex/gemini) qui ONT besoin de leur clé passent par safeEnv()
// (process.ts, allowlist), PAS par scrubbedEnv — donc on peut être agressif ici.
const SECRET_KEY_PATTERN =
  /(_API_KEY|_APIKEY|_TOKEN|_SECRET|SECRET_KEY|_ACCESS_KEY|_CLIENT_SECRET|_BOT_TOKEN|_PRIVATE_KEY|_PASSWORD|_MCP_URL|_CONNECTED_ACCOUNT_ID)$/i;
const SECRET_KEY_SUBSTR = /(^|_)(SECRET|TOKEN|PASSWORD|APIKEY)(_|$)/i;

/** True si le nom de variable d'env ressemble à un secret applicatif. */
export function isSecretEnvKey(key: string): boolean {
  if (ADAPTER_SECRET_ENV_VARS.includes(key)) return true;
  return SECRET_KEY_PATTERN.test(key) || SECRET_KEY_SUBSTR.test(key);
}

/**
 * Retourne une copie de process.env sans les env vars qui ressemblent à des
 * creds (liste explicite ∪ motif). À utiliser à la place de `{...process.env}`
 * dans TOUT spawn de sous-processus (terminal, pod, classroom).
 *
 * `extra` est appliqué APRÈS le scrub : un appelant qui a légitimement besoin
 * d'injecter une clé (ex: classroom → LLM CLI) la passe explicitement et elle
 * survit (override volontaire et tracé).
 */
export function scrubbedEnv(extra: NodeJS.ProcessEnv | Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (isSecretEnvKey(k)) continue;
    out[k] = v;
  }
  return { ...out, ...extra };
}

/** Pour tests (liste explicite seulement ; le scrub réel inclut aussi le motif). */
export function listScrubbed(): readonly string[] {
  return ADAPTER_SECRET_ENV_VARS;
}
