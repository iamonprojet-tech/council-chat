// Registre des connecteurs : instanciation, kill switch, cooldown, état.
// Le kill switch et l'activation globale du Tier 2 sont persistés en base
// (table settings). Le cooldown Tier 2 est tenu en mémoire (process courant).
import { getSetting, setSetting } from "../db.ts";
import { getBreakerState, resetBreaker } from "../health/circuit_breaker.ts";
import type { Connector, ConnectorInfo, HealthStatus } from "./types.ts";
import { MockConnector } from "./mock.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { DeepSeekApiConnector } from "./deepseek_api.ts";
import { GrokApiConnector } from "./grok_api.ts";
import { MiniMaxApiConnector } from "./minimax_api.ts";
// 2026-06-04 — Consolidation roster (Bibi) : Mistral/Qwen/GLM retirés du
// council (« uniquement les meilleurs »). Imports conservés commentés pour
// réintégration éventuelle.
// import { MistralApiConnector } from "./mistral_api.ts";
// import { QwenApiConnector } from "./qwen_api.ts";
// import { GlmApiConnector } from "./glm_api.ts";
// PR-PERF v0.94.0 — boby-local (Qwen3.6 27B sur pod) et PerplexityChat
// retirés du council pour alléger le pool et focus sur les IAs SOTA cloud.
// Fichiers conservés pour réintégration ultérieure (cf. BobyLocalConnector,
// PerplexityChatConnector). Import à dé-commenter quand prêt à revenir.
// import { BobyLocalConnector } from "./boby-local.ts";
// import { PerplexityChatConnector } from "./perplexity-chat.ts";

// Conseil 7 IAs cloud SOTA + utility/local/mock connectors.
// 2026-06-04 — Roster consolidé (Bibi) : Claude · GPT · Gemini · Grok · Kimi ·
// DeepSeek · MiniMax. Mistral/Qwen/GLM retirés (« uniquement les meilleurs »).
// boby-local (cerveau souverain) + connecteur cyber à réintégrer en 1B.
const CONNECTORS: Connector[] = [
  new ClaudeCliConnector(),
  new CodexCliConnector(),
  new GeminiCliConnector(),
  new KimiCliConnector(),
  new DeepSeekApiConnector(),
  new GrokApiConnector(),
  new MiniMaxApiConnector(),
  // 2026-06-04 — soft-removed (consolidation roster) :
  // new MistralApiConnector(),
  // new QwenApiConnector(),
  // new GlmApiConnector(),
  // new BobyLocalConnector(),   // PR-PERF v0.94.0 — soft-removed (réintégration 1B)
  // new PerplexityChatConnector(), // PR-PERF v0.94.0 — soft-removed
  new MockConnector(),
];

const byId = new Map(CONNECTORS.map((c) => [c.id, c]));

const INFERENCE_SENTINEL = "BOBY_HEALTH_OK";
const DEFAULT_INFERENCE_TIMEOUT_MS = 45_000;
export const INFERENCE_HEALTH_TTL_MS = 15 * 60_000;
const inferenceHealth = new Map<string, HealthStatus>();
const inferenceProbes = new Map<string, Promise<HealthStatus>>();

// Cooldown Tier 2 : id -> timestamp epoch ms jusqu'auquel le connecteur est gelé.
const cooldowns = new Map<string, number>();

// --- Kill switch -----------------------------------------------------------
export function isKilled(id: string): boolean {
  return getSetting(`killswitch:${id}`) === "1";
}
export function setKilled(id: string, killed: boolean): void {
  inferenceHealth.delete(id);
  setSetting(`killswitch:${id}`, killed ? "1" : "0");
}

// --- Activation globale du Tier 2 ------------------------------------------
export function tier2Enabled(): boolean {
  const s = getSetting("tier2_enabled");
  if (s !== null) return s === "1";
  return (process.env.TIER2_ENABLED || "false") === "true";
}
export function setTier2Enabled(on: boolean): void {
  setSetting("tier2_enabled", on ? "1" : "0");
}

// --- Cooldown --------------------------------------------------------------
export function setCooldown(id: string, until: number): void {
  cooldowns.set(id, until);
}
export function getCooldown(id: string): number {
  const until = cooldowns.get(id) ?? 0;
  if (until <= Date.now()) {
    cooldowns.delete(id);
    return 0;
  }
  return until;
}
export function clearCooldown(id: string): void {
  cooldowns.delete(id);
}

// --- Disponibilité ---------------------------------------------------------
/** Un connecteur est "enabled" s'il n'est pas tué et (Tier 2) globalement activé. */
export function isEnabled(c: Connector): boolean {
  if (isKilled(c.id)) return false;
  if (c.tier === 2 && !tier2Enabled()) return false;
  return true;
}

export function getConnector(id: string): Connector | undefined {
  return byId.get(id);
}
export function listConnectors(): Connector[] {
  return [...CONNECTORS];
}
/**
 * Connecteurs activés visibles dans le council UI.
 * Exclut les hideFromCouncil (mock) tout en gardant l'accès direct via
 * getConnector() pour tests/smoke/eval.
 */
export function getEnabledConnectors(): Connector[] {
  return CONNECTORS.filter((c) => isEnabled(c) && !c.hideFromCouncil);
}
/** Tous les connecteurs enabled (y compris hideFromCouncil) — pour internals. */
export function getEnabledConnectorsInternal(): Connector[] {
  return CONNECTORS.filter(isEnabled);
}

/** Seule une inférence représentative réussie rend un membre routable. */
export function isConnectorOperational(c: Connector): boolean {
  // Les connecteurs internes (mock de tests/évals) ne sont jamais annoncés dans
  // le council et gardent leur chemin historique explicite.
  return c.hideFromCouncil === true || (
    currentInferenceHealth(c.id)?.ok === true &&
    getCooldown(c.id) === 0 &&
    getBreakerState(c.id).state === "closed"
  );
}

export function getOperationalConnectors(): Connector[] {
  return getEnabledConnectors().filter(isConnectorOperational);
}

export function markConnectorInferenceSuccess(c: Connector): void {
  inferenceHealth.set(c.id, {
    ok: true,
    available: true,
    authenticated: true,
    inference_tested: true,
    failed: false,
    tested_at: new Date().toISOString(),
    detail: "Disponible, authentifié, inférence testée avec succès.",
  });
}

export function markConnectorInferenceFailure(c: Connector, error: unknown): void {
  const prior = inferenceHealth.get(c.id) ?? {
    ok: false,
    available: true,
    authenticated: null,
    inference_tested: true,
    failed: true,
    detail: "Inférence testée : échec fournisseur non catégorisé.",
  };
  inferenceHealth.set(c.id, failedInference({ ...prior, authenticated: null }, error, false));
}

function preflightHealth(result: HealthStatus): HealthStatus {
  const available = result.available ?? result.ok;
  if (!result.ok) {
    return {
      ...result,
      ok: false,
      available,
      authenticated: result.authenticated ?? null,
      inference_tested: result.inference_tested ?? false,
      failed: result.failed ?? true,
    };
  }
  return {
    ok: false,
    available,
    authenticated: result.authenticated ?? null,
    inference_tested: false,
    failed: false,
    detail: "Disponible, inférence non testée.",
  };
}

export function failedInference(preflight: HealthStatus, error: unknown, timedOut: boolean): HealthStatus {
  const message = error instanceof Error ? error.message : String(error);
  const authFailed = /\b(?:401|unauthori[sz]ed|unauthenticated|not logged in|login required|authentication failed|invalid_grant|session (?:expired|revoked)|credentials? (?:expired|revoked))\b/iu.test(message);
  return {
    ok: false,
    available: preflight.available !== false,
    authenticated: authFailed ? false : (preflight.authenticated ?? null),
    inference_tested: true,
    failed: true,
    tested_at: new Date().toISOString(),
    needsLogin: authFailed || undefined,
    detail: /User location is not supported|région réseau non prise en charge/iu.test(message)
      ? "Inférence testée : région réseau non prise en charge."
      : timedOut
      ? "Inférence testée : délai dépassé."
      : authFailed
        ? "Inférence testée : authentification refusée."
        : "Inférence testée : échec fournisseur non catégorisé.",
  };
}

export function isFreshSuccessfulInference(
  health: HealthStatus,
  now = Date.now(),
): boolean {
  if (health.ok !== true || health.inference_tested !== true || !health.tested_at) return false;
  const testedAt = Date.parse(health.tested_at);
  const age = now - testedAt;
  return Number.isFinite(testedAt) && age >= 0 && age <= INFERENCE_HEALTH_TTL_MS;
}

function currentInferenceHealth(id: string): HealthStatus | undefined {
  const health = inferenceHealth.get(id);
  if (health?.ok === true && !isFreshSuccessfulInference(health)) {
    inferenceHealth.delete(id);
    return undefined;
  }
  return health;
}

/**
 * Sonde unique, bornée et représentative du vrai chemin d'un participant.
 * Aucune sortie fournisseur brute n'est renvoyée à l'UI.
 */
async function runConnectorInferenceProbe(
  c: Connector,
  options: { timeoutMs?: number },
): Promise<HealthStatus> {
  let rawPreflight: HealthStatus;
  try {
    rawPreflight = await c.healthCheck();
  } catch {
    rawPreflight = { ok: false, detail: "Préflight du connecteur en échec." };
  }
  const preflight = preflightHealth(rawPreflight);
  if (!rawPreflight.ok) {
    inferenceHealth.set(c.id, preflight);
    return preflight;
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_INFERENCE_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | null = null;
  try {
    const consume = async (): Promise<void> => {
      const handle = await c.sendMessage({
        prompt: `Réponds exactement ${INFERENCE_SENTINEL}, sans outil ni explication.`,
        history: [],
        system: "Sonde technique bornée de disponibilité.",
        signal: controller.signal,
      });
      let response = "";
      for await (const chunk of c.fetchReply(handle)) {
        response += chunk.delta;
        if (response.length > 512) throw new Error("health sentinel absent");
      }
      if (response.trim() !== INFERENCE_SENTINEL) throw new Error("health sentinel absent");
    };
    await Promise.race([
      consume(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error("health inference timeout"));
        }, timeoutMs);
      }),
    ]);
    resetBreaker(c.id);
    markConnectorInferenceSuccess(c);
    const health = inferenceHealth.get(c.id)!;
    return health;
  } catch (error) {
    const health = failedInference(preflight, error, timedOut);
    inferenceHealth.set(c.id, health);
    return health;
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

export function probeConnectorInference(
  c: Connector,
  options: { timeoutMs?: number } = {},
): Promise<HealthStatus> {
  const existing = inferenceProbes.get(c.id);
  if (existing) return existing;
  const probe = runConnectorInferenceProbe(c, options).finally(() => {
    if (inferenceProbes.get(c.id) === probe) inferenceProbes.delete(c.id);
  });
  inferenceProbes.set(c.id, probe);
  return probe;
}

/** Au plus une inférence par membre visible et activé, en parallèle. */
export async function probeAllConnectorInfo(): Promise<ConnectorInfo[]> {
  await Promise.all(
    CONNECTORS.filter((c) => !c.hideFromCouncil && isEnabled(c)).map((c) =>
      probeConnectorInference(c),
    ),
  );
  return Promise.all(CONNECTORS.map((c) => connectorInfo(c, true)));
}

export function _resetInferenceHealthForTest(): void {
  inferenceHealth.clear();
  inferenceProbes.clear();
}

// --- Vue sérialisable pour le frontend -------------------------------------
// runHealth = false évite de lancer un navigateur Playwright (Tier 2) à
// chaque listing : le health check Tier 2 est déclenché à la demande.
export async function connectorInfo(
  c: Connector,
  runHealth = true,
): Promise<ConnectorInfo> {
  let health: HealthStatus | null = null;
  const tested = currentInferenceHealth(c.id);
  if (runHealth) {
    try {
      const rawPreflight = await c.healthCheck();
      const preflight = preflightHealth(rawPreflight);
      if (rawPreflight.ok) {
        health = tested ?? preflight;
      } else {
        health = preflight;
        inferenceHealth.set(c.id, preflight);
      }
    } catch (err) {
      health = {
        ok: false,
        available: false,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "Préflight du connecteur en échec.",
      };
      inferenceHealth.set(c.id, health);
    }
  } else if (tested) {
    health = tested;
  }
  const cd = getCooldown(c.id);
  if (cd > 0) {
    health = {
      ...(health ?? {
        ok: false,
        available: false,
        authenticated: null,
        inference_tested: false,
        failed: true,
        detail: "Connecteur en cooldown.",
      }),
      ok: false,
      failed: true,
      cooldownUntil: cd,
      detail: "Connecteur en cooldown.",
    };
  }
  if (
    c.hideFromCouncil !== true &&
    health?.ok === true &&
    getBreakerState(c.id).state !== "closed"
  ) {
    health = {
      ...health,
      ok: false,
      failed: true,
      detail: "Inférence précédemment réussie, mais circuit de routage ouvert.",
    };
  }
  return {
    id: c.id,
    displayName: c.displayName,
    tier: c.tier,
    kind: c.kind,
    experimental: c.tier === 2,
    requiresManualLogin: c.requiresManualLogin(),
    supportsGroupDebate: c.supportsGroupDebate(),
    supportsStreaming: c.supportsStreaming(),
    enabled: isEnabled(c),
    hideFromCouncil: c.hideFromCouncil === true,
    health,
  };
}

export async function allConnectorInfo(): Promise<ConnectorInfo[]> {
  // Health auto pour Tier 0/1 (rapide) ; Tier 2 à la demande seulement.
  return Promise.all(CONNECTORS.map((c) => connectorInfo(c, c.tier < 2)));
}
