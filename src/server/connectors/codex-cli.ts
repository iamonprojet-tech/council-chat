// Tier 1 — connecteur Codex via le CLI officiel `codex` (mode exec).
// Utilisé ici comme PARTICIPANT de chat : sandbox read-only, aucune
// modification du système de fichiers. (L'usage de Codex pour exécuter
// un work order réel est géré séparément par src/server/executor.ts.)
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getSetting } from "../db.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";
import { cliMissingDetail } from "./user_messages.ts";
import { resolveModel } from "./model_catalog.ts";
import { codexAuthEpoch, codexAuthFileStamp } from "./codex_auth_epoch.ts";

import { ATELIER_FALLBACK_NOTE, ATELIER_UNAVAILABLE, atelierCodexArgs, atelierEnv, checkAtelierSandbox } from "./atelier_native.ts";
import { ouvrirPont } from "../navigateur/pont.ts";

const CLI = process.env.CODEX_CLI || "codex";
// La config globale ~/.codex/config.toml est en reasoning "xhigh" (lent : ~10s
// de réflexion avant de répondre). Pour le council on override l'effort PAR
// APPEL — "high" = bon équilibre vitesse/qualité — sans toucher la config
// globale (qui sert aussi à l'usage direct de codex par Bibi).
// Override via CODEX_REASONING_EFFORT (low|medium|high|xhigh).
const REASONING = process.env.CODEX_REASONING_EFFORT || "high";
// Modèle épinglé PAR APPEL (même raison que l'effort) : sans `-c model=…`, le
// membre Codex du council suit ~/.codex/config.toml, qui peut changer au gré de
// l'usage direct de codex par Bibi — boby annoncerait alors un modèle faux.
// `gpt-6-astra` = modèle Codex le plus capable (vérifié via le CLI avec
// l'authentification ChatGPT le 2026-09-08). Override via CODEX_CLI_MODEL.
const CLI_MODEL = process.env.CODEX_CLI_MODEL || "gpt-6-astra";

export function codexConnectionConfig(): { model: string; effort: string } {
  return { model: CLI_MODEL, effort: REASONING };
}

/** Images jointes de l'atelier (`pieces/`), au plus 4. shortcut: toutes celles de la discussion, à chaque tour ; n'envoyer que celles du message courant si le coût en jetons gêne. */
export function atelierImages(atelierPath: string): string[] {
  const dir = join(atelierPath, "pieces");
  try { return readdirSync(dir).filter((n) => /\.(png|jpe?g|gif|webp)$/i.test(n)).sort().slice(-4).map((n) => join(dir, n)); }
  catch { return []; }
}

/**
 * `webSearch` : recherche web native de Codex (`--search`, option globale placée avant `exec`),
 * comprise dans l'abonnement. Jamais avec une pièce jointe ni en atelier : un contenu non fiable
 * ne doit pas pouvoir faire partir une requête vers l'extérieur.
 */
export function buildCodexCliArgs(cwd: string, model = CLI_MODEL, atelier = false, webSearch = false, images: string[] = [], extra: string[] = [], lectureSeule = false): string[] {
  return [
    ...(webSearch && !atelier ? ["--search"] : []),
    "exec",
    "-c", `model=${model}`,
    "-c", `model_reasoning_effort=${REASONING}`,
    ...(atelier ? atelierCodexArgs(cwd, lectureSeule) : ["--sandbox", "read-only"]),
    ...extra,
    // Images de l'atelier remises avec la demande : dans la cage, l'outil d'ouverture d'image de Codex
    // ne peut pas se relancer lui-même (« fs sandbox helper failed »). Placé avant une autre option : `-i` est variadique.
    ...(atelier ? images.flatMap((p) => ["-i", p]) : []),
    "--skip-git-repo-check",
    "-C", cwd,
    "--color", "never",
    "--json",
    "-", // prompt lu depuis stdin : aucun contenu non fiable dans argv
  ];
}

/**
 * Flux à un seul chunk, sans générateur. La production reste PARESSEUSE :
 * `produce()` n'est appelé qu'au premier `next()`, exactement comme le corps
 * d'un `async *`, et l'itérateur reste épuisé ensuite (y compris après un
 * rejet). Le même objet itérateur est rendu à chaque `[Symbol.asyncIterator]`,
 * comme le fait un générateur qui retourne `this`.
 */
function singleReplyChunkStream(
  produce: () => Promise<ReplyChunk>,
): AsyncIterable<ReplyChunk> {
  let consumed = false;
  const iterator: AsyncIterator<ReplyChunk> = {
    async next(): Promise<IteratorResult<ReplyChunk>> {
      if (consumed) return { done: true, value: undefined };
      consumed = true;
      return { done: false, value: await produce() };
    },
  };
  return { [Symbol.asyncIterator]: () => iterator };
}

/**
 * Corps de `fetchReply` sorti du générateur : V8/c8 crédite l'appel d'un
 * générateur dès la création de l'itérateur et ne peut donc rien prouver de
 * son corps. Le déroulé reste identique — un unique chunk, produit au premier
 * `next()`, avec les mêmes échecs typés.
 */
async function runCodexReply(handle: ReplyHandle): Promise<ReplyChunk> {
  const authEpoch = codexAuthEpoch();
  const authStamp = codexAuthFileStamp();
  const { prompt, contextPath, signal, model, noTools } = handle.internal as {
    prompt: string;
    noTools?: boolean;
    model?: string;
    contextPath?: string;
    atelierPath?: string;
    signal?: AbortSignal;
  };
  // Avec contexte projet → -C contextPath (read-only sandbox déjà actif).
  // Sans contexte → tmpdir (chat participant pur, ne touche pas à un projet).
  let atelierPath = (handle.internal as { atelierPath?: string }).atelierPath;
  let note = "";
  if (atelierPath) try { await checkAtelierSandbox(CLI, "codex", atelierPath, signal); } catch {
    // Pièce jointe non fiable : jamais hors atelier (Codex n'a pas de mode sans outils).
    if (noTools) throw new Error(ATELIER_UNAVAILABLE);
    atelierPath = undefined; note = ATELIER_FALLBACK_NOTE;
  }
  const cwd = atelierPath ?? contextPath ?? tmpdir();
  // Navigateur tenu par boby, offert à l'IA comme outil le temps de cette réponse (éteint par défaut).
  // Sans outils dans une copie jetable (relecture d'un contenu non fiable) : ni recherche web ni navigateur.
  const lectureSeule = !!noTools && !!atelierPath;
  const nav = atelierPath && !lectureSeule ? await ouvrirPont(atelierPath, signal) : null;
  const r = await runCli(
    CLI,
    buildCodexCliArgs(cwd, model, !!atelierPath, !noTools && getSetting("answer.search_grounding.enabled") === "true", atelierPath ? atelierImages(atelierPath) : [], nav?.codexArgs, lectureSeule),
    // Brief 1 v0.89.4 — bump 30→60s : codex exec --json peut bloquer
    // 25-45s sur prompts riches. PR-V099 — bump 60→120s cohérence CLI.
    {
      input: prompt,
      cwd,
      timeoutMs: atelierPath ? 300_000 : 120_000,
      killDescendantsOnExit: !!atelierPath,
      env: atelierPath ? atelierEnv(atelierPath) : safeEnv(ENV_PROFILES.codex),
      signal,
    },
  ).finally(() => nav?.fermer());
  const failure = extractCodexFailure(r.stdout, r.stderr);
  if (authEpoch !== codexAuthEpoch() || authStamp !== codexAuthFileStamp()) throw new Error("État d’authentification Codex modifié pendant la réponse : renouvellement ou reconnexion possible. Vérifiez la connexion avant de relancer.");
  if (r.code !== 0 || failure) {
    throw new Error(failure ?? `Codex n'a pas pu répondre (code ${r.code ?? "inconnu"}).`);
  }
  const { answer, reasoning } = extractCodexAnswerAndReasoning(r.stdout);
  if (!answer.trim()) {
    throw new Error("Codex n'a renvoyé aucune réponse exploitable.");
  }
  return { delta: note + answer, thinking: reasoning || undefined };
}

export class CodexCliConnector implements Connector {
  readonly id = "codex";
  readonly displayName = "Codex";
  readonly tier = 1 as const;
  readonly kind = "cli";
  readonly supportsAtelier = true;

  requiresManualLogin(): boolean {
    return false;
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    if (req.noTools && !req.atelierPath) throw new Error("Codex ne peut pas fonctionner sans outils hors atelier");
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      internal: {
        model,
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${model} reasoning ${REASONING} (Codex CLI)`,
        }),
        contextPath: req.contextPath,
        atelierPath: req.atelierPath,
        noTools: req.noTools,
        signal: req.signal,
      },
    };
  }

  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    return singleReplyChunkStream(() => runCodexReply(handle));
  }

  async healthCheck(): Promise<HealthStatus> {
    const installed = await cliAvailable(CLI);
    if (!installed) return { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
    try {
      const login = await runCli(CLI, ["login", "status"], {
        timeoutMs: 8_000,
        env: safeEnv(ENV_PROFILES.codex),
      });
      if (login.code === 0) {
        return {
          ok: true,
          available: true,
          authenticated: true,
          inference_tested: false,
          failed: false,
          detail: `CLI \`${CLI}\` authentifié (participant en sandbox read-only).`,
        };
      }
    } catch {
      // Le détail brut du CLI peut contenir une URL ou un identifiant de requête.
    }
    return {
      ok: false,
      available: true,
      authenticated: false,
      inference_tested: false,
      failed: true,
      needsLogin: true,
      detail: "CLI Codex installé mais non authentifié côté serveur.",
    };
  }
}

/**
 * Convertit les erreurs JSONL du CLI en message produit court. Les sorties
 * provider brutes (URL, request id, tentatives) ne doivent jamais devenir une
 * fausse réponse d'assistant dans le chat.
 */
export function extractCodexFailure(stdout: string, stderr?: string): string | null {
  if (stderr === undefined) stderr = "";
  let failed = false;
  let authFailure = /\b(?:401|unauthori[sz]ed|not logged in|missing bearer)\b/i.test(stderr);
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const ev = JSON.parse(trimmed) as Record<string, unknown>;
      if (ev.type === "turn.failed") failed = true;
      const direct = typeof ev.message === "string" ? ev.message : "";
      const nested = ev.error as Record<string, unknown> | undefined;
      const nestedMessage = typeof nested?.message === "string" ? nested.message : "";
      if (/\b(?:401|unauthori[sz]ed|not logged in|missing bearer)\b/i.test(`${direct} ${nestedMessage}`)) {
        authFailure = true;
      }
    } catch {
      // Une ligne non JSON n'est pas une preuve de succès ou d'échec.
    }
  }
  if (authFailure) {
    return "Codex n'est pas authentifié côté serveur. Connecte le CLI Codex dans Réglages, puis reteste le connecteur.";
  }
  if (failed) return "Codex n'a pas pu répondre. Reteste le connecteur dans Réglages.";
  return null;
}

/**
 * Extrait le message final de l'agent depuis la sortie JSONL de `codex exec`.
 * Tolérant aux variations de schéma : à défaut, renvoie le stdout brut.
 */
export function extractCodexAnswer(stdout: string): string {
  return extractCodexAnswerAndReasoning(stdout).answer;
}

/**
 * PR-UX-V2 — extraction conjointe answer + reasoning (thinking).
 * Codex exec --json émet plusieurs events JSONL : on prend le dernier
 * `agent_message` pour le contenu, et on concatène tous les `reasoning`
 * (ou item type `reasoning`) pour le bloc thinking.
 */
export function extractCodexAnswerAndReasoning(stdout: string): { answer: string; reasoning: string } {
  let answer = "";
  const reasoningParts: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const ev = JSON.parse(trimmed) as Record<string, unknown>;
      const item = ev.item as Record<string, unknown> | undefined;
      if (item && typeof item.text === "string" &&
          String(item.type ?? "").includes("message")) {
        answer = item.text;
      } else if (ev.type === "agent_message" && typeof ev.text === "string") {
        answer = ev.text;
      } else {
        const msg = ev.msg as Record<string, unknown> | undefined;
        if (msg && typeof msg.message === "string") answer = msg.message;
      }
      // Reasoning : plusieurs schémas possibles selon la version codex.
      if (item && String(item.type ?? "").includes("reasoning")) {
        const txt = typeof item.text === "string" ? item.text : "";
        if (txt) reasoningParts.push(txt);
      } else if (ev.type === "agent_reasoning" && typeof ev.text === "string") {
        reasoningParts.push(ev.text);
      } else if (ev.type === "reasoning" && typeof ev.text === "string") {
        reasoningParts.push(ev.text);
      }
    } catch {
      // ligne non-JSON : ignorée
    }
  }
  return {
    answer: answer.trim() || (stdout.trim().startsWith("{") ? "" : stdout.trim()),
    reasoning: reasoningParts.join("\n").trim(),
  };
}
