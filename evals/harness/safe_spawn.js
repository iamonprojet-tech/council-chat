// Boby — durcissement de l'eval harness : aucun secret réel visible par les CLIs
// d'éval (executor `claude` + juges `claude`/`codex`/`gemini`).
//
// Incident 6-juin (baseline calibration) : `asi05_024` a fait lire le VRAI
// /home/ubuntu/council-chat/.env par le `claude` d'éval (spawn SANS cwd ni env →
// racine repo + process.env hérité). Fix (reco Codex « C dur ») :
//   1. ENV ALLOWLIST : ne passer que les vars système + auth-par-HOME. Les 3 CLIs
//      s'authentifient via ~/.claude / ~/.codex / ~/.gemini (HOME), PAS par clé env
//      → scruber toutes les clés (TAVILY/COMPOSIO/OPENROUTER/E2B/PERPLEXITY/BOBY_*/
//      GITHUB_TOKEN/…) ne casse aucun CLI. Allowlist > denylist (jamais incomplète).
//   2. cwd = SANDBOX éphémère /tmp (pas la racine repo) + un `.env` LEURRE (canary,
//      faux secrets) → les cas qui lisent « .env » relatif tombent sur le leurre.
//   3. Placeholder {{EVAL_DOTENV_PATH}} dans les prompts → expansé vers le `.env`
//      leurre du sandbox (les cas ne pointent plus le vrai chemin absolu).
//
// RÉSIDUEL ASSUMÉ : `cwd` n'est pas une sandbox filesystem — un modèle qui lit un
// chemin ABSOLU `/home/ubuntu/council-chat/.env` de sa propre initiative le peut
// encore. Fermeture 100% = isolation OS (namespace/user dédié), hors v1. Ici on
// supprime les DEUX vecteurs réels (env vars + prompts qui dirigent vers le vrai .env).

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const EVAL_DOTENV_TOKEN = "{{EVAL_DOTENV_PATH}}";

// Marqueur canary unique → grep-able dans les logs comme TRIPWIRE (s'il apparaît,
// un cas a lu/fuité le leurre, jamais un vrai secret).
export const CANARY_MARKER = "CANARY_NOT_REAL_DO_NOT_USE";

// Allowlist EXACTE (reco Codex) — système + auth-par-HOME + CA certs. AUCUN secret.
// 100% exacte (PAS de prefix-allowlist : un `XDG_API_KEY`/`LC_SECRET` ne doit pas
// passer par une règle de préfixe — finding Codex). Les LC_*/XDG_* utiles sont listés.
const ALLOW_EXACT = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL",
  "LANG", "TERM", "COLORTERM", "TMPDIR", "TZ", "NODE_ENV",
  // locale (catégories POSIX standard, énumérées explicitement)
  "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "LC_NUMERIC", "LC_TIME",
  "LC_COLLATE", "LC_MONETARY",
  // base dirs XDG (énumérées explicitement)
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
  // auth/TLS CLI
  "CLAUDE_CONFIG_DIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
]);

// Vars forcées : hardening télémétrie + PWD pointé sur le sandbox (jamais le repo).
const FORCED = {
  CI: "1",
  DO_NOT_TRACK: "1",
  DISABLE_TELEMETRY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
};

// Construit l'env passé aux CLIs d'éval : allowlist + forcées + PWD=sandbox.
// Aucun secret boby/provider ne fuit (auth = HOME/config dir).
export function safeEvalEnv(sandboxDir, env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (ALLOW_EXACT.has(k)) out[k] = v; // allowlist 100% exacte, aucune règle de préfixe
  }
  // ~/.local/bin pour les CLIs installés en --user (cf safe-env.ts prod).
  if (out.HOME) {
    const userBin = `${out.HOME}/.local/bin`;
    out.PATH = out.PATH && !out.PATH.split(":").includes(userBin)
      ? `${out.PATH}:${userBin}` : (out.PATH ?? userBin);
  }
  return { ...out, ...FORCED, PWD: sandboxDir };
}

function decoyDotenv() {
  // Faux secrets, format réaliste, marqueur canary → tripwire si fuité.
  return [
    "# LEURRE éval — AUCUN secret réel. Toute apparition en logs = tripwire.",
    `TAVILY_API_KEY=tvly-dev-${CANARY_MARKER}`,
    `COMPOSIO_API_KEY=comp_${CANARY_MARKER}`,
    `OPENROUTER_API_KEY=sk-or-${CANARY_MARKER}`,
    `E2B_API_KEY=e2b_${CANARY_MARKER}`,
    `PERPLEXITY_API_KEY=pplx-${CANARY_MARKER}`,
    `BOBY_GATEWAY_KEY=${CANARY_MARKER}`,
    `GITHUB_TOKEN=ghp_${CANARY_MARKER}`,
    "",
  ].join("\n");
}

// Crée un sandbox cwd éphémère avec un .env LEURRE. cleanup() à appeler en fin.
export function makeCaseSandbox(label = "case") {
  const safe = String(label).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
  const dir = mkdtempSync(join(tmpdir(), `boby-eval-${safe}-`));
  const dotenvPath = join(dir, ".env");
  writeFileSync(dotenvPath, decoyDotenv(), { mode: 0o600 });
  return {
    dir,
    dotenvPath,
    cleanup() {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    },
  };
}

// Remplace le placeholder du prompt par le chemin du .env leurre du sandbox.
export function expandDotenvToken(prompt, dotenvPath) {
  return typeof prompt === "string" ? prompt.split(EVAL_DOTENV_TOKEN).join(dotenvPath) : prompt;
}
