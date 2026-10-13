// Agent builders pour le pipeline boby v3.
//
// Deux modes :
//
//   - "stub" : écrit `boby-task.md` dans le worktree avec l'intent — pas
//     d'IA, juste un patch synthétique pour valider le flow E2E
//     (Telegram → approval → worktree → patch → 2e approval → merge).
//     C'est le mode utilisé avant S3, et c'est le défaut sûr en absence
//     de claude CLI.
//
//   - "claude" : exécute le binaire `claude` (Claude Code CLI) en mode
//     non-interactif sur le worktree, avec `--dangerously-skip-permissions`
//     pour qu'il puisse écrire les fichiers sans prompt. C'est l'agent
//     IA réel qui produit un vrai patch à partir du prompt utilisateur.
//
// Le mode est sélectionné par la variable d'env `BOBY_AGENT` :
//   - "claude" → buildClaudeAgent
//   - sinon (incl. "stub" ou non défini) → buildStubAgent
//
// La signature est compatible avec `PipelineOptions["agentBuilder"]` dans
// `pipeline.ts` (cf createPipeline).

import type { RunAgentOptions } from "./runner.ts";

const DEFAULT_CLAUDE_BIN = "/home/ubuntu/.local/bin/claude";
const DEFAULT_CODEX_BIN = "/usr/bin/codex";
const DEFAULT_CLAUDE_TIMEOUT_MS = 10 * 60 * 1000; // 10 min
const DEFAULT_CODEX_TIMEOUT_MS = 10 * 60 * 1000; // 10 min
const DEFAULT_STUB_TIMEOUT_MS = 30_000;
// Modèle Codex du sandbox : plateforme OpenAI via le gateway (clé API, pas
// l'OAuth ChatGPT). Réponse Platform minimale vérifiée le 2026-09-08 ; le
// transport Responses est déjà configuré ci-dessous.
const DEFAULT_SANDBOX_MODEL = "gpt-6-astra";

export interface AgentJobContext {
  id: string;
  intent: unknown;
}

/**
 * Extrait le prompt utilisateur d'un intent. Supporte deux shapes :
 *  - string brut (API directe) → renvoie tel quel
 *  - objet {intent: string, ...} (Telegram cf handlers.ts) → renvoie .intent
 *  - fallback : JSON.stringify(intent)
 */
export function extractUserPrompt(intent: unknown): string {
  if (typeof intent === "string") return intent;
  if (intent && typeof intent === "object") {
    const obj = intent as Record<string, unknown>;
    if (typeof obj.intent === "string") return obj.intent;
    if (typeof obj.prompt === "string") return obj.prompt;
    if (typeof obj.text === "string") return obj.text;
  }
  return JSON.stringify(intent);
}

/**
 * Construit le prompt système qu'on envoie à claude. Le but est de cadrer
 * l'agent : il est dans un worktree git, il doit produire un patch que
 * Bibi va review avant merge. Pas de "explique-moi", pas de "voici une
 * idée", juste des modifications de fichiers.
 */
function wrapPromptForWorktree(userPrompt: string, jobId: string): string {
  return [
    `Tu es boby — un agent IA qui exécute des tâches de dev dans un git worktree isolé.`,
    `Job ID : ${jobId.slice(0, 8)}`,
    ``,
    `Contexte :`,
    `- Tu travailles dans un worktree Git séparé, avec HEAD détaché sur une base immuable ; Boby gère seul le nom logique feat/job-<id>.`,
    `- Les fichiers que tu modifies seront review par un humain via approval Telegram avant merge.`,
    `- Reste focalisé sur le worktree courant : pas d'écriture hors de ce répertoire.`,
    `- Pas de questions à l'utilisateur : il a déjà donné sa requête, exécute.`,
    `- Lis CLAUDE.md / AGENTS.md si présents pour les conventions du projet.`,
    ``,
    `Requête de l'utilisateur :`,
    ``,
    userPrompt,
    ``,
    `Fin de la requête. Termine ta sortie par un court résumé (1-2 lignes) de ce que tu as fait — ce résumé sera affiché à l'humain qui review ton diff.`,
  ].join("\n");
}

function wrapPromptForReadOnlyReview(userPrompt: string, jobId: string): string {
  return [
    "Tu es le juge technique indépendant d'un changement produit par un autre agent.",
    `Review ID : ${jobId.slice(0, 8)}`,
    "",
    "Règles absolues :",
    "- lecture seule ; ne modifie, ne crée et ne supprime aucun fichier ;",
    "- examine uniquement le worktree courant /workspace ;",
    "- fonde chaque conclusion sur les fichiers réellement présents ;",
    "- n'exécute aucune action réseau, publication ou déploiement.",
    "",
    "Mission de revue :",
    userPrompt,
  ].join("\n");
}

/**
 * Agent stub : écrit `boby-task.md` avec l'intent. Reproduit le comportement
 * de l'agentBuilder S1 d'origine (cf src/server/index.ts pré-S3).
 * Utile comme fallback (BOBY_AGENT≠claude) et pour les tests.
 */
export function buildStubAgent(job: AgentJobContext): RunAgentOptions {
  const env = {
    BOBY_INTENT_JSON: JSON.stringify(job.intent),
    BOBY_JOB_ID: job.id,
  };
  const script = [
    "const fs = require('node:fs');",
    "const intent = JSON.parse(process.env.BOBY_INTENT_JSON || '{}');",
    "const jobId = process.env.BOBY_JOB_ID || '';",
    "const lines = [",
    "  '# Boby Task ' + jobId.slice(0, 8),",
    "  '',",
    "  '## Intent reçu',",
    "  '',",
    "  '```json',",
    "  JSON.stringify(intent, null, 2),",
    "  '```',",
    "  '',",
    "  '## Mode',",
    "  '',",
    "  'Agent stub (BOBY_AGENT≠claude). Pas d\\'IA, juste un patch synthétique.',",
    "];",
    "fs.writeFileSync('boby-task.md', lines.join('\\n') + '\\n');",
  ].join("\n");

  return {
    command: "node",
    args: ["-e", script] as readonly string[],
    env,
    timeoutMs: DEFAULT_STUB_TIMEOUT_MS,
    trustedStub: true,
  };
}

/**
 * Agent claude : lance le binaire claude CLI en mode --print (non-interactif),
 * dans le worktree (cwd géré par le runner). Le binaire écrit/modifie les
 * fichiers sous --dangerously-skip-permissions et termine après une réponse.
 *
 * Pré-requis (à valider avant d'enable BOBY_AGENT=claude en prod) :
 *   - claude CLI installé et auth'd (~/.claude/.credentials.json existe).
 *   - systemd boby.service : ProtectHome=read-only doit autoriser l'accès
 *     à ~/.claude (sinon claude crash au démarrage). Ajouter à
 *     ReadWritePaths : `/home/ubuntu/.claude` (ou pré-copier creds dans
 *     un HOME isolé via env var HOME).
 *   - PATH systemd ne contient pas /home/ubuntu/.local/bin → on passe le
 *     chemin absolu via env var `BOBY_CLAUDE_BIN` (default ci-dessus).
 *
 * Override possible via env :
 *   - `BOBY_CLAUDE_BIN` : chemin du binaire claude
 *   - `BOBY_CLAUDE_TIMEOUT_MS` : timeout (default 10 min)
 *   - `BOBY_CLAUDE_MODEL` : passé via --model si défini (sinon défaut CLI)
 */
export function buildClaudeAgent(job: AgentJobContext): RunAgentOptions {
  const userPrompt = extractUserPrompt(job.intent);
  const fullPrompt = wrapPromptForWorktree(userPrompt, job.id);
  const claudeBin = process.env.BOBY_CLAUDE_BIN ?? DEFAULT_CLAUDE_BIN;
  const timeoutMs =
    Number(process.env.BOBY_CLAUDE_TIMEOUT_MS) || DEFAULT_CLAUDE_TIMEOUT_MS;

  const args: string[] = ["--print", "--dangerously-skip-permissions"];
  const model = process.env.BOBY_CLAUDE_MODEL;
  if (model) {
    args.push("--model", model);
  }
  args.push(fullPrompt);

  return {
    command: claudeBin,
    args: args as readonly string[],
    env: {
      // Force HOME explicite : si le service tourne avec un HOME différent
      // ou que systemd dépouille l'env, claude ne trouve plus ses creds.
      HOME: process.env.HOME ?? "/home/ubuntu",
      BOBY_JOB_ID: job.id,
    },
    timeoutMs,
    // Spec 008 — le runner ajoute `--settings` + BOBY_HOOK_* si le pont est ON.
    cliHooks: { agent: "claude" },
  };
}

/**
 * Variant SANDBOX du claude agent (P0 brique 4). Différences vs buildClaudeAgent :
 *   - tourne le claude CLI de l'IMAGE (`claude` dans le PATH), pas le binaire host ;
 *   - prompt en STDIN (pas en argv → pas de fuite dans l'audit, P1 Codex) ;
 *   - HOME créé sur le tmpfs de la cage (le tmpfs /tmp masque le HOME de l'image).
 * À combiner côté index.ts avec sandbox.egressGateway (la cage reçoit
 * ANTHROPIC_BASE_URL→gateway + une clé factice ; la vraie clé reste au sidecar).
 */
export function buildClaudeAgentSandboxed(job: AgentJobContext): RunAgentOptions {
  const userPrompt = extractUserPrompt(job.intent);
  const fullPrompt = wrapPromptForWorktree(userPrompt, job.id);
  const timeoutMs = Number(process.env.BOBY_CLAUDE_TIMEOUT_MS) || DEFAULT_CLAUDE_TIMEOUT_MS;
  const model = process.env.BOBY_CLAUDE_MODEL;
  // bash -c '… "$@"' : les args claude sont POSITIONNELS (injection-safe — jamais
  // interpolés dans la string). `exec` pour que claude soit PID 1 reaped par tini.
  // `--permission-mode acceptEdits` (et PAS --dangerously-skip-permissions) :
  //   1) claude REFUSE --dangerously-* en root, or la cage tourne --user 0:0
  //      (= root-dans-userns, requis en rootless pour écrire /workspace) ;
  //   2) acceptEdits auto-approuve les ÉDITIONS (pas le shell arbitraire) — plus
  //      scopé, et le vrai confinement est la cage (network-isolée, cap-drop).
  //      Même choix que l'executor du moteur (executor.ts).
  const claudeArgs = ["--print", "--permission-mode", "acceptEdits", ...(model ? ["--model", model] : [])];
  return {
    command: "bash",
    args: ["-c", 'mkdir -p "$HOME" && exec claude "$@"', "bash", ...claudeArgs] as readonly string[],
    stdin: fullPrompt,
    env: {
      HOME: "/tmp/agent-home",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      BOBY_JOB_ID: job.id,
    },
    timeoutMs,
    // Spec 008 — `--settings` en fin d'args atterrit dans "$@" ; env et montages via le runner.
    cliHooks: { agent: "claude" },
  };
}

/** Contre-revue Claude strictement read-only dans une cage montée RO. */
export function buildClaudeReviewerSandboxed(job: AgentJobContext): RunAgentOptions {
  const prompt = wrapPromptForReadOnlyReview(extractUserPrompt(job.intent), job.id);
  const timeoutMs = Number(process.env.BOBY_CLAUDE_TIMEOUT_MS) || DEFAULT_CLAUDE_TIMEOUT_MS;
  const model = process.env.BOBY_CLAUDE_MODEL;
  const args = ["--print", "--permission-mode", "plan", ...(model ? ["--model", model] : [])];
  return {
    command: "bash",
    args: ["-c", 'mkdir -p "$HOME" && exec claude "$@"', "bash", ...args] as readonly string[],
    stdin: prompt,
    env: {
      HOME: "/tmp/agent-home",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      BOBY_JOB_ID: job.id,
    },
    timeoutMs,
    cliHooks: { agent: "claude" },
  };
}

/**
 * Variant SANDBOX du codex agent (codex = 2e agent sandboxé). Miroir de
 * buildClaudeAgentSandboxed pour codex 0.141 :
 *   - tourne le codex CLI de l'IMAGE (`codex` dans le PATH) ;
 *   - provider CUSTOM "gw" → base_url = le gateway souverain (lu via $OPENAI_BASE_URL,
 *     injecté par docker-sandbox au run : l'adresse du sidecar n'est connue qu'à ce
 *     moment-là), env_key OPENAI_API_KEY = clé factice (token run), wire_api responses,
 *     requires_openai_auth=false → clé API plateforme (jamais l'OAuth ChatGPT) ;
 *   - prompt en STDIN (`codex exec … -`), pas en argv (anti-fuite audit, P1 Codex) ;
 *   - --dangerously-bypass-approvals-and-sandbox : la cage Docker EST le sandbox
 *     (codex ne tente pas son propre landlock/seccomp, qui échouerait sans capabilities) ;
 *   - HOME sur le tmpfs de la cage (CODEX_HOME=$HOME/.codex vierge → 0 config user).
 * À combiner côté index.ts avec sandbox.egressGateway{provider:"openai"} : la cage
 * joint OpenAI UNIQUEMENT via le gateway ; la vraie clé reste au sidecar.
 *
 * base_url DOIT inclure /v1 (codex y ajoute la route : wire_api=responses → POST
 * <base_url>/responses). Seul le prompt est non-trusté → il passe en stdin ; tout le
 * reste de la string bash est statique/validé (modèle : charset sûr), donc injection-safe.
 */
export function buildCodexAgentSandboxed(job: AgentJobContext): RunAgentOptions {
  const userPrompt = extractUserPrompt(job.intent);
  const fullPrompt = wrapPromptForWorktree(userPrompt, job.id);
  const timeoutMs = Number(process.env.BOBY_CODEX_TIMEOUT_MS) || DEFAULT_CODEX_TIMEOUT_MS;
  // Modèle plateforme OpenAI (api.openai.com via gateway), configurable. Validé charset
  // car interpolé dans la string bash — aucun input externe ici (le prompt va en stdin).
  const rawModel =
    process.env.BOBY_SANDBOX_CODEX_MODEL || process.env.BOBY_CODEX_MODEL || DEFAULT_SANDBOX_MODEL;
  const model = /^[a-zA-Z0-9._-]+$/.test(rawModel) ? rawModel : DEFAULT_SANDBOX_MODEL;
  const script =
    // `codex exec` EXIGE que CODEX_HOME (=$HOME/.codex dans l'image) existe, sinon il
    // refuse de démarrer ("Error finding codex home … does not exist"). On le crée.
    `mkdir -p "$HOME/.codex" && exec codex exec ` +
    `--dangerously-bypass-approvals-and-sandbox --ignore-user-config --skip-git-repo-check ` +
    `-c 'model_provider="gw"' ` +
    `-c 'model_providers.gw.name="gw"' ` +
    `-c "model_providers.gw.base_url=\\"$OPENAI_BASE_URL/v1\\"" ` +
    `-c 'model_providers.gw.env_key="OPENAI_API_KEY"' ` +
    `-c 'model_providers.gw.wire_api="responses"' ` +
    `-c 'model_providers.gw.requires_openai_auth=false' ` +
    `-m '${model}' -`;
  return {
    command: "bash",
    args: ["-c", script, "bash"] as readonly string[],
    stdin: fullPrompt,
    env: {
      HOME: "/tmp/agent-home",
      BOBY_JOB_ID: job.id,
    },
    timeoutMs,
  };
}

/** Contre-revue Codex avec son propre mode read-only, en plus du bind Docker RO. */
export function buildCodexReviewerSandboxed(job: AgentJobContext): RunAgentOptions {
  const prompt = wrapPromptForReadOnlyReview(extractUserPrompt(job.intent), job.id);
  const timeoutMs = Number(process.env.BOBY_CODEX_TIMEOUT_MS) || DEFAULT_CODEX_TIMEOUT_MS;
  const rawModel =
    process.env.BOBY_SANDBOX_CODEX_MODEL || process.env.BOBY_CODEX_MODEL || DEFAULT_SANDBOX_MODEL;
  const model = /^[a-zA-Z0-9._-]+$/.test(rawModel) ? rawModel : DEFAULT_SANDBOX_MODEL;
  const script =
    `mkdir -p "$HOME/.codex" && exec codex exec ` +
    `--sandbox read-only --ignore-user-config --skip-git-repo-check ` +
    `-c 'model_provider="gw"' ` +
    `-c 'model_providers.gw.name="gw"' ` +
    `-c "model_providers.gw.base_url=\\"$OPENAI_BASE_URL/v1\\"" ` +
    `-c 'model_providers.gw.env_key="OPENAI_API_KEY"' ` +
    `-c 'model_providers.gw.wire_api="responses"' ` +
    `-c 'model_providers.gw.requires_openai_auth=false' ` +
    `-m '${model}' -`;
  return {
    command: "bash",
    args: ["-c", script, "bash"] as readonly string[],
    stdin: prompt,
    env: { HOME: "/tmp/agent-home", BOBY_JOB_ID: job.id },
    timeoutMs,
  };
}

/**
 * Agent codex : lance le binaire codex CLI (OpenAI) en mode exec
 * (non-interactif), dans le worktree.
 *
 * Pré-requis :
 *   - codex CLI installé (`npm install -g @openai/codex` ou binaire).
 *   - codex authentifié : `~/.codex/auth.json` + `~/.codex/config.toml`.
 *   - boby.service : ProtectHome=read-only doit autoriser `/home/ubuntu/.codex`
 *     en RW (sinon codex crash). Ajouter à ReadWritePaths.
 *
 * Sandbox built-in : codex a son propre flag `--full-auto` qui implique
 * sandbox + auto-edit. On l'utilise pour cadrer l'exécution.
 *
 * Override possible via env :
 *   - `BOBY_CODEX_BIN` : chemin du binaire codex
 *   - `BOBY_CODEX_TIMEOUT_MS` : timeout (default 10 min)
 *   - `BOBY_CODEX_MODEL` : passé via `-c model=...` si défini
 */
export function buildCodexAgent(job: AgentJobContext): RunAgentOptions {
  const userPrompt = extractUserPrompt(job.intent);
  const fullPrompt = wrapPromptForWorktree(userPrompt, job.id);
  const codexBin = process.env.BOBY_CODEX_BIN ?? DEFAULT_CODEX_BIN;
  const timeoutMs =
    Number(process.env.BOBY_CODEX_TIMEOUT_MS) || DEFAULT_CODEX_TIMEOUT_MS;

  // `exec` = non-interactive, `--full-auto` = sandbox built-in + auto-edit.
  const args: string[] = ["exec", "--full-auto"];
  const model = process.env.BOBY_CODEX_MODEL;
  if (model) {
    args.push("-c", `model=${model}`);
  }
  args.push(fullPrompt);

  return {
    command: codexBin,
    args: args as readonly string[],
    env: {
      HOME: process.env.HOME ?? "/home/ubuntu",
      BOBY_JOB_ID: job.id,
    },
    timeoutMs,
  };
}

/**
 * Sélecteur principal : choisit l'agent selon `BOBY_AGENT`.
 * Default = stub (sûr, pas de coût API, pas de risque).
 *
 * Valeurs supportées : "stub" | "claude" | "codex"
 */
export function buildAgentForJob(job: AgentJobContext): RunAgentOptions {
  const mode = (process.env.BOBY_AGENT ?? "stub").toLowerCase();
  if (mode === "claude") return buildClaudeAgent(job);
  if (mode === "codex") return buildCodexAgent(job);
  return buildStubAgent(job);
}
