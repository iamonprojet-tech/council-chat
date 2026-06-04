// Registre des connecteurs : instanciation, kill switch, cooldown, état.
// Le kill switch et l'activation globale du Tier 2 sont persistés en base
// (table settings). Le cooldown Tier 2 est tenu en mémoire (process courant).
import { getSetting, setSetting } from "../db.ts";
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

// Cooldown Tier 2 : id -> timestamp epoch ms jusqu'auquel le connecteur est gelé.
const cooldowns = new Map<string, number>();

// --- Kill switch -----------------------------------------------------------
export function isKilled(id: string): boolean {
  return getSetting(`killswitch:${id}`) === "1";
}
export function setKilled(id: string, killed: boolean): void {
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

// --- Vue sérialisable pour le frontend -------------------------------------
// runHealth = false évite de lancer un navigateur Playwright (Tier 2) à
// chaque listing : le health check Tier 2 est déclenché à la demande.
export async function connectorInfo(
  c: Connector,
  runHealth = true,
): Promise<ConnectorInfo> {
  let health: HealthStatus | null = null;
  if (runHealth) {
    try {
      health = await c.healthCheck();
    } catch (err) {
      health = { ok: false, detail: `healthCheck a échoué : ${String(err)}` };
    }
  }
  const cd = getCooldown(c.id);
  if (cd > 0) health = { ...(health ?? { ok: false, detail: "en cooldown" }), cooldownUntil: cd };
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
