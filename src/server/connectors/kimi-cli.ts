// Tier 1 — connecteur Kimi via le CLI officiel `kimi` (Moonshot).
// Mode non-interactif : `kimi --print --output-format stream-json --prompt …`.
// Auth : login OAuth « Kimi Code » (ou clé API) configuré une fois via
// `kimi` puis `/login`. Pas de scraping, pas de triche.
//
// Note honnêteté : l'invocation et la détection « non configuré » sont
// vérifiées. Le parsing de la sortie stream-json est tolérant mais n'a pas
// pu être validé contre une session Kimi loguée (compte personnel requis).
import { tmpdir } from "node:os";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.KIMI_CLI || "kimi";
// Pas de default forcé : le CLI Kimi pointe déjà sur le meilleur modèle
// dispo (K2 actuellement). Override via env KIMI_MODEL si Moonshot
// publie une variante (ex: kimi-k2-0905-preview, kimi-latest).
const MODEL = process.env.KIMI_MODEL;

export class KimiCliConnector implements Connector {
  readonly id = "kimi";
  readonly displayName = "Kimi";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // login fait une fois dans le CLI kimi (`kimi` puis `/login`)
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return { connectorId: this.id, internal: flattenPrompt(req) };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const prompt = handle.internal as string;
    const kimiArgs = [
      "--print",
      "--output-format", "stream-json",
      "--prompt", prompt,
      "--work-dir", tmpdir(), // participant de chat : pas d'accès projet
      // --no-thinking : désactive le mode reasoning du modèle. Bibi
      // signalait que Kimi « tournait en rond » — c'était le thinking
      // qui prenait 3-5 min par requête. Sans thinking, on tombe sur
      // ~5s de latence (test direct : 4.7s pour « bonjour »). Le
      // tradeoff : la qualité de réponse est légèrement moindre, mais
      // pour un chat de groupe c'est largement suffisant.
      "--no-thinking",
    ];
    if (MODEL) kimiArgs.push("--model", MODEL);
    const r = await runCli(
      CLI,
      kimiArgs,
      // Sans thinking, 90s est plus que suffisant. Si on dépasse,
      // c'est une vraie panne (auth ou réseau) — fail vite.
      { timeoutMs: 90_000, env: safeEnv(ENV_PROFILES.kimi) },
    );
    if (/LLM not set/i.test(r.stdout) || /LLM not set/i.test(r.stderr)) {
      throw new Error(
        "Kimi non configuré. Lance `kimi` dans un terminal puis `/login` " +
          "(OAuth « Kimi Code ») une fois.",
      );
    }
    const answer = extractKimiAnswer(r.stdout);
    if (!answer && r.code !== 0) {
      throw new Error(
        `kimi CLI a échoué (code ${r.code}) : ${(r.stderr || r.stdout).slice(0, 300)}`,
      );
    }
    yield { delta: answer };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? {
          ok: true,
          detail: `CLI \`${CLI}\` disponible. (Login : \`kimi\` puis \`/login\` si non fait.)`,
        }
      : {
          ok: false,
          detail: `CLI \`${CLI}\` introuvable. Installer : uv tool install kimi-cli`,
        };
  }
}

/** Extrait la réponse de la sortie `kimi --print --output-format stream-json`. */
function extractKimiAnswer(stdout: string): string {
  let fromJson = "";
  const plain: string[] = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("{")) {
      try {
        const txt = pickText(JSON.parse(t) as Record<string, unknown>);
        if (txt) fromJson = txt;
        continue;
      } catch {
        /* pas du JSON exploitable */
      }
    }
    // sortie texte : on écarte le cadrage TurnBegin/TurnEnd
    if (/^Turn(Begin|End)\(/.test(t) || t === "LLM not set") continue;
    plain.push(t);
  }
  return (fromJson || plain.join("\n")).trim();
}

function pickText(ev: Record<string, unknown>): string {
  if (typeof ev.text === "string") return ev.text;
  if (typeof ev.content === "string") return ev.content;
  // Kimi --print --output-format stream-json :
  //   { "role": "assistant", "content": [ {type:"think",...}, {type:"text",text:"..."} ] }
  // On ne garde QUE les blocs `text` (on jette le `think` interne).
  if (Array.isArray(ev.content)) {
    const out: string[] = [];
    for (const raw of ev.content) {
      const block = raw as Record<string, unknown> | null;
      if (block && block.type === "text" && typeof block.text === "string") {
        out.push(block.text);
      }
    }
    if (out.length > 0) return out.join("\n");
  }
  const message = ev.message as { content?: unknown } | undefined;
  if (message && typeof message.content === "string") return message.content;
  const item = ev.item as { text?: unknown } | undefined;
  if (item && typeof item.text === "string") return item.text;
  return "";
}
