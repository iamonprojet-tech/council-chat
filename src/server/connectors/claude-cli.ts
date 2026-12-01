// Tier 1 — connecteur Claude via le CLI officiel `claude` (mode -p / headless).
// Utilise l'authentification de l'abonnement Claude déjà configurée sur la
// machine. Pas de scraping, pas de clé API en clair.
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { claudeProvenance } from "./claude_provenance.ts";
import { randomUUID } from "node:crypto";
import { cliAvailable, ENV_PROFILES, runCli, runCliStream, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";
import { registerCliRun } from "../cli_hooks/bridge.ts";
import { cliMissingDetail } from "./user_messages.ts";
import { resolveModel } from "./model_catalog.ts";
import { observeClaudeRateLimit } from "../usage/quotas.ts";

import { ATELIER_FALLBACK_NOTE, atelierClaudeArgs, atelierEnv, checkAtelierSandbox } from "./atelier_native.ts";
import { ouvrirPont } from "../navigateur/pont.ts";
import { SERVEUR } from "../navigateur/outils.ts";

const CLI = process.env.CLAUDE_CLI || "claude";
// Modèle épinglé : sans `--model`, le CLI claude prenait son défaut (Sonnet) →
// le membre Claude du council ne tournait PAS sur le modèle le plus puissant.
// `opus` = alias "dernier Opus" (= claude-opus-5 au 2026-07-26, vérifié via
// `claude -p --model opus --output-format json`), future-proof.
// Override via CLAUDE_CLI_MODEL.
const CLI_MODEL = process.env.CLAUDE_CLI_MODEL || "opus";
// Effort explicite : ne dépend pas du réglage interactif du compte Claude.
// Override via CLAUDE_REASONING_EFFORT (low|medium|high|xhigh|max).
const REASONING = process.env.CLAUDE_REASONING_EFFORT || "high";
// L'alias ne dit pas au modèle QUI il est : on le résout pour l'identité du
// prompt (même règle que agentic/loop.ts). Sous override, on affiche la valeur
// brute — jamais une identité inventée.
const labelOf = (model: string): string => (model === "opus" ? "claude-opus-5-5" : model === "sonnet" ? "claude-sonnet-5-5" : model === "haiku" ? "claude-haiku-5-5" : model);

// Un participant de chat ne modifie rien et n'exécute rien sur la machine. Sans cette liste,
// les règles personnelles de l'utilisateur (~/.claude/settings.json, ex. Bash(python3:*))
// s'appliquaient : un tour de chat écrivait hors du dossier courant (mesuré le 29 nov. 2026).
export const CHAT_DENIED_TOOLS = "Bash,Edit,Write,NotebookEdit";

export function buildClaudeCliArgs(contextPath?: string, settingsPath?: string, model = CLI_MODEL, chatGuard = false): string[] {
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--include-partial-messages",
    "--verbose",
    "--model", model,
    "--effort", REASONING,
  ];
  if (contextPath) {
    args.push("--allowedTools", "Read,Glob,Grep");
    args.push("--disallowedTools", "Bash,Edit,Write,WebSearch,WebFetch");
  } else if (chatGuard) {
    args.push("--disallowedTools", CHAT_DENIED_TOOLS);
  }
  // Spec 008 — fichier `--settings` par run (hooks + statusLine), seulement si le pont est ON.
  if (settingsPath) args.push("--settings", settingsPath);
  return args;
}

/**
 * Erreur d'un événement `result` en échec. Seule la déconnexion est conservée
 * (« Not logged in · Please run /login ») pour que la santé la reconnaisse ;
 * tout autre texte du fournisseur reste hors du message.
 */
export function claudeResultError(ev: { result?: unknown }): Error {
  return typeof ev.result === "string" && /not logged in/iu.test(ev.result)
    ? new Error("claude: not logged in")
    : new Error("claude a renvoyé une erreur applicative");
}

export class ClaudeCliConnector implements Connector {
  readonly id = "claude";
  readonly displayName = "Claude";
  readonly tier = 1 as const;
  readonly kind = "cli";
  readonly supportsAtelier = true;

  requiresManualLogin(): boolean {
    return false; // login géré par le CLI claude lui-même
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true; // --output-format stream-json --include-partial-messages
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      sentModel: model,
      internal: {
        model,
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${labelOf(model)} (Claude Max, effort ${REASONING})`,
        }),
        contextPath: req.contextPath,
        atelierPath: req.atelierPath,
        noTools: req.noTools === true,
        signal: req.signal,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    // stream-json + include-partial-messages → events SSE Anthropic en JSONL :
    // les `content_block_delta` portent le texte token par token (et le
    // thinking). --verbose est requis par le CLI pour ce format de sortie.
    // Profil d'outils READ-ONLY pour le mode contexte projet. Allowlist
    // ET denylist explicites (audit Codex v0.2.1) : --allowedTools n'est
    // pas une garantie dure quand des MCP utilisateur sont chargés.
    // Spec 008 — pont hooks (kind chat = lecture seule) ; null tant que cli_hooks.enabled est OFF.
    // Plan v3 2.5 — tour avec pièce jointe : ni pont de hooks ni `--settings`, le prompt ne quitte pas `conversation_files`.
    let atelierPath = (handle.internal as { atelierPath?: string }).atelierPath;
    let fellBack = false;
    if (atelierPath) {
      try { await checkAtelierSandbox(CLI, "claude", atelierPath, (handle.internal as { signal?: AbortSignal }).signal); }
      catch { atelierPath = undefined; fellBack = true; yield { delta: ATELIER_FALLBACK_NOTE }; }
    }
    const noTools = fellBack || (!atelierPath && (handle.internal as { noTools?: boolean }).noTools === true);
    const hooks = noTools ? null : registerCliRun({ runId: `chat-${randomUUID()}`, kind: atelierPath ? "atelier" : "chat", agent: "claude" });
    const args = buildClaudeCliArgs(atelierPath ? undefined : (handle.internal as { contextPath?: string }).contextPath, atelierPath ? undefined : hooks?.host.settingsPath, (handle.internal as { model?: string }).model, !atelierPath);
    // Aucun outil intégré ni MCP, session non écrite sur disque, hooks et réglages perso ignorés (CLI 2.1.299).
    if (noTools) args.push("--tools", "", "--strict-mcp-config", "--no-session-persistence", "--safe-mode");
    if (atelierPath) args.push(...atelierClaudeArgs(atelierPath, hooks?.host.settingsPath));
    const env = atelierPath ? atelierEnv(atelierPath) : safeEnv(ENV_PROFILES.claude);
    // Navigateur tenu par boby, offert à l'IA comme outil le temps de cette réponse (éteint par défaut).
    const nav = atelierPath ? await ouvrirPont(atelierPath, (handle.internal as { signal?: AbortSignal }).signal) : null;
    if (nav) args.push(...nav.claudeArgs, "--allowedTools", `mcp__${SERVEUR}`);
    let buf = "";
    let streamedText = false;
    let resultFallback = "";
    // Parse une ligne JSONL et yield le(s) delta(s) correspondant(s).
    const handleLine = function* (line: string): Generator<ReplyChunk> {
      const t = line.trim();
      if (!t.startsWith("{")) return;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(t);
      } catch {
        return; // ligne JSON partielle/non terminée : ignorée
      }
      const provenance = claudeProvenance(ev);
      if (Object.keys(provenance).length) yield { delta: "", provenance };
      if (ev.type === "stream_event" && ev.event?.type === "content_block_delta") {
        const d = ev.event.delta;
        if (d?.type === "text_delta" && typeof d.text === "string") {
          streamedText = true;
          yield { delta: d.text };
        } else if (d?.type === "thinking_delta" && typeof d.thinking === "string") {
          yield { delta: "", thinking: d.thinking };
        }
      } else if (ev.type === "result") {
        hooks?.observeOutputLine(t);
        if (ev.is_error) throw claudeResultError(ev);
        if (typeof ev.result === "string") resultFallback = ev.result;
      } else if (ev.type === "rate_limit_event") {
        observeClaudeRateLimit(ev); // jauge d'abonnement (usage/quotas.ts)
      }
    };
    try {
      // Brief 1 v0.89.4 → PR-V099 : timeout 120s (prompts longs, débats multi-round).
      for await (const chunk of runCliStream(CLI, args, {
        input: (handle.internal as { prompt: string }).prompt,
        cwd: atelierPath ?? (handle.internal as { contextPath?: string }).contextPath,
        timeoutMs: atelierPath ? 300_000 : 120_000,
        killDescendantsOnExit: !!atelierPath,
        env: hooks ? { ...env, ...hooks.host.env } : env,
        signal: (handle.internal as { signal?: AbortSignal }).signal,
      })) {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          yield* handleLine(line);
        }
      }
      if (buf.trim()) yield* handleLine(buf);
    } finally {
      hooks?.finish(null);
      await nav?.fermer();
    }
    // Fallback : si aucun text_delta n'a streamé (vieille CLI sans partial
    // messages), on renvoie le `result` complet capté à la fin.
    if (!streamedText && resultFallback) yield { delta: resultFallback };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    if (!ok) return { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
    // `claude auth status` (CLI officiel ≥ 2.1.41) : code 0 si connecté, code 1
    // et `"loggedIn": false` sinon ; aucun jeton consommé. Un statut illisible
    // (ancien CLI, délai) laisse la connexion « non vérifiée », jamais « perdue ».
    let loggedIn: unknown;
    try {
      const status = await runCli(CLI, ["auth", "status"], { timeoutMs: 8_000, env: safeEnv(ENV_PROFILES.claude) });
      loggedIn = status.code === 0 ? true : (JSON.parse(status.stdout) as { loggedIn?: unknown }).loggedIn;
    } catch {
      // La sortie brute n'est jamais exposée.
    }
    if (loggedIn === true) {
      return { ok: true, available: true, authenticated: true, inference_tested: false, failed: false, detail: `CLI \`${CLI}\` disponible et connecté.` };
    }
    if (loggedIn === false) {
      return {
        ok: false, available: true, authenticated: false, inference_tested: false, failed: true, needsLogin: true,
        detail: "Claude est installé mais pas connecté à votre compte : dans un terminal, lancez `claude auth login`.",
      };
    }
    return { ok: true, detail: `CLI \`${CLI}\` disponible.` };
  }
}
