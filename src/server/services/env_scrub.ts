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

const ADAPTER_SECRET_ENV_VARS = [
  "E2B_API_KEY",
  "HIGGSFIELD_API_KEY",
  "TAVILY_API_KEY",
  "PERPLEXITY_API_KEY",
  "BROWSERBASE_API_KEY",
  "BROWSERBASE_PROJECT_ID",
];

/**
 * Retourne une copie de process.env sans les env vars qui contiennent des
 * creds adapter chargées dynamiquement depuis la DB. À utiliser à la
 * place de `{...process.env}` dans tout spawn de sous-processus.
 *
 * Les credentials de boot (.env du repo) restent dans cette copie : on ne
 * filtre que les vars listées ici. Si tu ajoutes un adapter à
 * ADAPTER_ENV_VAR dans routes.ts/bootstrap.ts, pense à ajouter sa var ici.
 */
export function scrubbedEnv(extra: NodeJS.ProcessEnv | Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ADAPTER_SECRET_ENV_VARS) {
    delete out[k];
  }
  return { ...out, ...extra };
}

/** Pour tests. */
export function listScrubbed(): readonly string[] {
  return ADAPTER_SECRET_ENV_VARS;
}
