// Tier 1 — connecteur OpenCode via le CLI officiel `opencode` (paquet npm `opencode-ai`).
// Mode non interactif : `opencode run -m <modèle> --format json`, message sur stdin.
//
// Vérifié le 2026-10-16 (opencode-ai 1.18.34, publiée le 2026-09-30) :
//   - les modèles `opencode/*-free` répondent sans compte ni clé ;
//   - OpenCode ne sait pas couper ses outils (config `permission: {"*": "deny"}` ou
//     `tools` tous à faux → HTTP 403 du palier gratuit). Le profil ci-dessous interdit
//     donc écriture, commande, web et sortie du dossier de travail (un dossier temporaire
//     vide) ; OpenCode reste hors des tours avec fichiers joints (absent de NO_TOOLS_CLI) ;
//   - certains modèles gratuits ne rendent jamais la main (nemotron-3-ultra-free,
//     nemotron-3.5-lightning-free : 50 s sans un octet) : le délai ci-dessous est la seule garde.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskRequest, Connector, HealthStatus, ReplyChunk, ReplyHandle } from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";
import { cliMissingDetail } from "./user_messages.ts";
import { modelLabel, resolveModel } from "./model_catalog.ts";

const CLI = process.env.OPENCODE_CLI || "opencode";
export const DEFAULT_OPENCODE_MODEL = "opencode/big-pickle";
const CLI_MODEL = process.env.OPENCODE_CLI_MODEL || DEFAULT_OPENCODE_MODEL;
const timeoutMs = (): number => Number(process.env.OPENCODE_TIMEOUT_MS) || 90_000;

// Profil sans effet de bord. `*: deny` est refusé par le palier gratuit (403) : on liste.
const OPENCODE_CONFIG = JSON.stringify({
  autoupdate: false,
  share: "disabled",
  permission: { edit: "deny", bash: "deny", webfetch: "deny", websearch: "deny", external_directory: "deny", task: "deny" },
});

// XDG_CONFIG_HOME vers le dossier de travail vide : la config globale de l'utilisateur (serveurs MCP, plugins) n'est pas lue ; la connexion (XDG_DATA_HOME, sous HOME) reste.
export function buildOpencodeEnv(configHome?: string): NodeJS.ProcessEnv {
  return { ...safeEnv(ENV_PROFILES.opencode), ...(configHome ? { XDG_CONFIG_HOME: configHome } : {}), OPENCODE_CONFIG_CONTENT: OPENCODE_CONFIG, OPENCODE_DISABLE_AUTOUPDATE: "1" };
}

export function buildOpencodeArgs(model: string): string[] {
  return ["run", "-m", model, "--format", "json"];
}

/** Réponse et erreur d'une sortie `--format json` (un objet JSON par ligne). */
export function parseOpencodeOutput(stdout: string): { answer: string; error: string | null } {
  let answer = "";
  let error: string | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as { type?: string; part?: { type?: string; text?: string }; error?: { data?: { message?: string }; message?: string; name?: string } };
      if (ev.type === "text" && typeof ev.part?.text === "string") answer += ev.part.text;
      else if (ev.type === "error") error = ev.error?.data?.message ?? ev.error?.message ?? ev.error?.name ?? "erreur OpenCode";
    } catch { /* ligne de journal */ }
  }
  // Certains modèles gratuits laissent une balise de raisonnement fermante en tête.
  return { answer: answer.replace(/^\s*<\/think>\s*/u, "").trim(), error };
}

export class OpencodeCliConnector implements Connector {
  readonly id = "opencode";
  readonly displayName = "OpenCode";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean { return false; } // modèles gratuits : aucun compte
  supportsGroupDebate(): boolean { return true; }
  supportsStreaming(): boolean { return false; }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      internal: { model, prompt: flattenPrompt(req, { name: this.displayName, model: `${modelLabel(this.id, model)} (OpenCode)` }), signal: req.signal },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { model, prompt, signal } = handle.internal as { model: string; prompt: string; signal?: AbortSignal };
    const workDir = await mkdtemp(join(tmpdir(), "boby-opencode-"));
    let r: Awaited<ReturnType<typeof runCli>>;
    try {
      r = await runCli(CLI, buildOpencodeArgs(model), { cwd: workDir, input: prompt, timeoutMs: timeoutMs(), env: buildOpencodeEnv(workDir), signal });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
    const { answer, error } = parseOpencodeOutput(r.stdout);
    if (error) throw new Error(`opencode : ${error}`);
    if (r.code !== 0) throw new Error(`opencode a échoué (code ${r.code}).`);
    if (!answer) throw new Error("opencode n'a renvoyé aucune réponse.");
    yield { delta: answer };
  }

  async healthCheck(): Promise<HealthStatus> {
    return (await cliAvailable(CLI))
      ? { ok: true, available: true, detail: `CLI \`${CLI}\` disponible (modèles gratuits, sans compte).` }
      : { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
  }
}
