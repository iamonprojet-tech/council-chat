// Tier 1 — connecteur Gemini via l'Antigravity CLI `agy` (mode -p / headless).
// Utilise l'abonnement Antigravity déjà configuré (~/.gemini/antigravity-cli,
// auth OAuth). Pas de clé API en clair, pas d'OpenRouter.
//
// 2026-06-24 (Bibi) : MIGRÉ de `gemini` → `agy`. Google a déprécié Gemini CLI
// pour les comptes individuels le 18-juin-2026 (IneligibleTierError /
// UNSUPPORTED_CLIENT) → transition officielle vers Antigravity CLI (`agy`).
// `agy` donne accès à Gemini 3.5 Flash / 3.1 Pro via l'abo Antigravity.
//
// Sécurité (membre de council = ne doit PAS agir) :
//   - `--sandbox` : mode READ-ONLY EFFECTIF. Vérifié infalsifiable (fichier témoin) :
//     `agy -p` SANS flag crée vraiment un fichier (exécution shell réelle) ; AVEC
//     `--sandbox` l'écriture est BLOQUÉE. agy peut lire (comme le claude council en
//     `--allowedTools Read,Glob,Grep`) mais pas écrire/exécuter d'effet de bord.
//     C'est le bar du council (cf claude-cli.ts, codex-cli.ts `--sandbox read-only`).
//   - cwd = tmpdir (vide) → un listing éventuel ne voit rien d'utile.
//   - --print-timeout borné + timeout 120s : le circuit breaker du council prend
//     le relais en cas de lenteur.
//   - Vérifié sous le sandbox systemd réel (ProtectHome=ro/PrivateTmp/ProtectSystem=strict).
//
// Modèle par défaut : « Gemini 3.5 Flash (High) » (récent + quota-friendly sous la
// charge du council). « Gemini 3.1 Pro (High) » meilleur mais plus gourmand → dispo
// via GEMINI_CLI_MODEL. `agy models` liste les modèles disponibles sur l'abo.
import { tmpdir } from "node:os";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { runCli, runCliStream, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

// `agy` est dans ~/.local/bin (ajouté au PATH par safeEnv). Override via GEMINI_CLI.
const CLI = process.env.GEMINI_CLI || "agy";
const CLI_MODEL = process.env.GEMINI_CLI_MODEL || "Gemini 3.5 Flash (High)";
// L'effort High est intégré à cette variante de modèle. `agy --effort high`
// est volontairement omis : la CLI le refuse avec un modèle déjà suffixé
// "(High)" (vérifié en appel réel).
// `--sandbox` en mode `-p` (read-only effectif) n'est fiable qu'à partir d'agy 1.0.6
// (changelog Antigravity). En-dessous, la garantie read-only saute → on refuse (la
// sécu du membre council en dépend). Audit cross-review.
const MIN_AGY: readonly [number, number, number] = [1, 0, 6];

/** Vrai si la sortie `agy --version` indique une version >= MIN_AGY (sinon refus). */
export function agyMeetsMinVersion(versionOutput: string): boolean {
  const m = versionOutput.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false; // version illisible → refus (fail-closed)
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if (v[i] > MIN_AGY[i]) return true;
    if (v[i] < MIN_AGY[i]) return false;
  }
  return true; // exactement égal
}

export function buildGeminiCliArgs(prompt: string): string[] {
  return [
    "--model", CLI_MODEL,
    "--sandbox",
    "--print-timeout", "110s",
    // Valeur jointe par `=` : même un prompt commençant par `--` reste la
    // valeur de --print et ne peut pas devenir une nouvelle option.
    `--print=${prompt}`,
  ];
}

export class GeminiCliConnector implements Connector {
  readonly id = "gemini";
  readonly displayName = "Gemini";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // auth gérée par l'abo Antigravity (OAuth ~/.gemini/antigravity-cli)
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true; // stdout streamé au fil de l'eau via runCliStream
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return {
      connectorId: this.id,
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${CLI_MODEL} (Antigravity CLI, effort High intégré)`,
        }),
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt } = handle.internal as { prompt: string };
    // cwd = tmpdir : participant de chat pur — n'agit sur aucun projet.
    // --sandbox : READ-ONLY (aucune écriture/exécution d'effet de bord — vérifié).
    // -p : print non-interactif (prompt → réponse sur stdout). --print-timeout borné
    // juste sous le timeout 120s de runCliStream (qui kill l'arbre si dépassé).
    const args = buildGeminiCliArgs(prompt);
    // Env MINIMAL (audit cross-review) : agy s'authentifie par FICHIER OAuth
    // (~/.gemini/antigravity-cli), pas par env. On NE passe donc AUCUNE var
    // GEMINI_/GOOGLE_ — sinon un secret traînant (GOOGLE_API_KEY…) serait lisible
    // par agy et exfiltrable. safeEnv() = PATH (+ ~/.local/bin) + HOME + locale.
    for await (const chunk of runCliStream(
      CLI,
      args,
      { cwd: tmpdir(), timeoutMs: 120_000, env: safeEnv() },
    )) {
      if (chunk) yield { delta: chunk };
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    let res;
    try {
      res = await runCli(CLI, ["--version"], { timeoutMs: 8000, env: safeEnv() });
    } catch {
      return { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
    }
    if (res.code !== 0) {
      return { ok: false, detail: `CLI \`${CLI}\` introuvable ou en erreur.` };
    }
    if (!agyMeetsMinVersion(res.stdout)) {
      return {
        ok: false,
        detail: `\`${CLI}\` ${res.stdout.trim().slice(0, 20)} < ${MIN_AGY.join(".")} : --sandbox -p non fiable (read-only). Faire \`agy update\`.`,
      };
    }
    return { ok: true, detail: `CLI \`${CLI}\` ${res.stdout.trim().slice(0, 20)} dispo (modèle ${CLI_MODEL}, abo Antigravity, --sandbox read-only).` };
  }
}
