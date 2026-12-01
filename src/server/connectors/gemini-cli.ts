// Tier 1 — connecteur « Gemini (Antigravity) » via l'Antigravity CLI `agy` (mode -p / headless).
// Utilise l'abonnement Google AI déjà configuré (~/.gemini/antigravity-cli,
// auth OAuth). Pas de clé API en clair, pas d'OpenRouter.
//
// Vérifié le 2026-10-16 (agy 1.4.0, Mac et VPS) : pas de sous-commande `login`.
// La connexion se fait en lançant `agy` sans argument (écran de connexion : adresse
// Google à ouvrir, puis code à coller — fonctionne sans navigateur sur le serveur).
// En mode `-p` non connecté, agy affiche l'adresse, attend 60 s puis sort en erreur
// (« Authentication required ») : jamais de blocage, et le délai ci-dessous borne le reste.
//
// 2026-06-24 (Bibi) : MIGRÉ de `gemini` → `agy`. Google a déprécié Gemini CLI
// pour les comptes individuels le 18-juin-2026 (IneligibleTierError /
// UNSUPPORTED_CLIENT) → transition officielle vers Antigravity CLI (`agy`).
// `agy` donne accès aux modèles listés par `agy models` via l'abo Antigravity.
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
// Le modèle est un ID machine issu de `agy models`, jamais son libellé humain.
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
import { cliMissingDetail, explainConnectorError } from "./user_messages.ts";
import { resolveModel } from "./model_catalog.ts";

// `agy` est dans ~/.local/bin (ajouté au PATH par safeEnv). Override via GEMINI_CLI.
const CLI = process.env.GEMINI_CLI || "agy";
export const DEFAULT_AGY_MODEL = "gemini-4-hydrogen-low";
// La route SOCKS américaine ajoute une latence mesurée supérieure à 8 s.
// Le contrôle reste borné, mais laisse assez de temps à `agy models` pour
// terminer sans produire de faux négatif Telegram.
export const AGY_MODELS_TIMEOUT_MS = 20_000;
const CLI_MODEL = process.env.GEMINI_CLI_MODEL || DEFAULT_AGY_MODEL;
// L'effort Low est intégré à cette variante de modèle. Aucun `--effort` séparé
// n'est ajouté : agy expose l'effort dans l'ID machine du modèle.
// `--sandbox` en mode `-p` (read-only effectif) n'est fiable qu'à partir d'agy 1.0.6
// (changelog Antigravity). En-dessous, la garantie read-only saute → on refuse (la
// sécu du membre council en dépend). Audit cross-review.
const MIN_AGY: readonly [number, number, number] = [1, 0, 6];

export function geminiChildEnv(base: NodeJS.ProcessEnv = safeEnv()): NodeJS.ProcessEnv {
  // Les CLI Google récentes refusent de répondre hors d'un dossier approuvé ;
  // le dossier de travail est un répertoire temporaire vide, sans projet.
  base = { ...base, GEMINI_CLI_TRUST_WORKSPACE: "true" };
  const proxy = process.env.GEMINI_PROXY_URL;
  if (proxy === undefined || proxy === "") return { ...base };
  let parsed: URL;
  try { parsed = new URL(proxy); } catch { throw new Error("GEMINI_PROXY_URL invalide : URL attendue"); }
  if (!["http:", "https:", "socks5:", "socks5h:"].includes(parsed.protocol)) {
    throw new Error("GEMINI_PROXY_URL invalide : schéma autorisé http, https, socks5 ou socks5h");
  }
  return { ...base, HTTPS_PROXY: proxy, ALL_PROXY: proxy };
}

// Google a arrêté la connexion par compte personnel (IneligibleTierError, vérifié sur le VPS le 2026-10-16).
export const GOOGLE_ACCOUNT_ENDED = "Gemini : connexion par compte Google arrêtée par Google — utiliser une clé API";
export const GOOGLE_ACCOUNT_ENDED_RE = /IneligibleTier|no longer supported for Gemini|migrate to the Antigravity|arrêtée par Google/i;

// `agy` non connecté : « Authentication required », « Please sign in », « not logged in ».
export const AGY_SIGNED_OUT_RE = /Authentication required|Authentication expired|Please sign in|sign in to view|not logged in|authentication failed or timed out/i;

export function classifyGeminiProviderError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (AGY_SIGNED_OUT_RE.test(message)) return "agy : not logged in (Authentication required)";
  if (GOOGLE_ACCOUNT_ENDED_RE.test(message)) return GOOGLE_ACCOUNT_ENDED;
  return /User location is not supported/i.test(message)
    ? "région réseau non prise en charge"
    : "erreur fournisseur Gemini";
}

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

export function parseAgyModelIds(output: string): Set<string> {
  const ids = new Set<string>();
  for (const line of output.split("\n")) {
    const match = line.match(/^([a-z0-9][a-z0-9.-]*)\t/u);
    if (match) ids.add(match[1]);
  }
  return ids;
}

export function classifyAgyModelList(
  result: { code: number | null; stdout: string },
  configuredModel: string,
): "valid" | "invalid_model" | "unavailable" {
  if (result.code !== 0) return "unavailable";
  const ids = parseAgyModelIds(result.stdout);
  if (ids.size === 0) return "unavailable";
  return ids.has(configuredModel) ? "valid" : "invalid_model";
}

export function buildGeminiCliArgs(prompt: string, model = CLI_MODEL): string[] {
  return [
    "--model", model,
    "--sandbox",
    "--print-timeout", "110s",
    // Valeur jointe par `=` : même un prompt commençant par `--` reste la
    // valeur de --print et ne peut pas devenir une nouvelle option.
    `--print=${prompt}`,
  ];
}

export class GeminiCliConnector implements Connector {
  readonly id = "gemini";
  readonly displayName = "Gemini (Antigravity)";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return true; // changement de compte/reconnexion OAuth uniquement via `agy` interactif
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true; // stdout streamé au fil de l'eau via runCliStream
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      internal: {
        model,
        prompt: flattenPrompt(req, {
          name: "Gemini",
          model: `${model} (Antigravity CLI)`,
        }),
        signal: req.signal,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    // cwd = tmpdir : participant de chat pur — n'agit sur aucun projet.
    // --sandbox : READ-ONLY (aucune écriture/exécution d'effet de bord — vérifié).
    // -p : print non-interactif (prompt → réponse sur stdout). --print-timeout borné
    // juste sous le timeout 120s de runCliStream (qui kill l'arbre si dépassé).
    const args = buildGeminiCliArgs((handle.internal as { prompt: string }).prompt, (handle.internal as { model?: string }).model);
    // Env MINIMAL (audit cross-review) : agy s'authentifie par FICHIER OAuth
    // (~/.gemini/antigravity-cli), pas par env. On NE passe donc AUCUNE var
    // GEMINI_/GOOGLE_ — sinon un secret traînant (GOOGLE_API_KEY…) serait lisible
    // par agy et exfiltrable. safeEnv() = PATH (+ ~/.local/bin) + HOME + locale.
    try {
      for await (const chunk of runCliStream(CLI, args, {
        cwd: tmpdir(), timeoutMs: 300_000, env: geminiChildEnv(),
        signal: (handle.internal as { signal?: AbortSignal }).signal,
      })) if (chunk) yield { delta: chunk };
    } catch (error) {
      throw new Error(classifyGeminiProviderError(error));
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    let childEnv: NodeJS.ProcessEnv;
    try {
      childEnv = geminiChildEnv();
    } catch (error) {
      return { ok: false, available: false, authenticated: null, inference_tested: false, failed: true,
        detail: error instanceof Error ? error.message : "GEMINI_PROXY_URL invalide" };
    }
    let res;
    try {
      res = await runCli(CLI, ["--version"], { timeoutMs: 8000, env: childEnv });
    } catch {
      return { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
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
    let models;
    try {
      models = await runCli(CLI, ["models"], { timeoutMs: AGY_MODELS_TIMEOUT_MS, env: childEnv });
    } catch {
      return {
        ok: false,
        available: true,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "CLI disponible, liste des modèles inaccessible.",
      };
    }
    if (AGY_SIGNED_OUT_RE.test(`${models.stdout}\n${models.stderr}`)) {
      return {
        ok: false, available: true, authenticated: false, inference_tested: false, failed: true, needsLogin: true,
        detail: "Antigravity n'est pas connecté à votre compte Google.",
        reason: explainConnectorError(this, new Error("agy : not logged in")),
      };
    }
    const modelState = classifyAgyModelList(models, CLI_MODEL);
    if (modelState === "unavailable") {
      return {
        ok: false,
        available: true,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "CLI disponible, liste des modèles inaccessible.",
      };
    }
    if (modelState === "invalid_model") {
      return {
        ok: false,
        available: true,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: `Modèle Gemini configuré absent de \`agy models\` : ${CLI_MODEL}.`,
      };
    }
    return {
      ok: true,
      available: true,
      authenticated: null,
      inference_tested: false,
      failed: false,
      detail: `CLI \`${CLI}\` disponible, modèle ${CLI_MODEL} reconnu.`,
    };
  }
}
