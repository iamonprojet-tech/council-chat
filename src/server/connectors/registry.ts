// Registre des connecteurs : instanciation, kill switch, cooldown, état.
//
// Politique workspace : le conseil principal utilise uniquement les CLI
// authentifiés par abonnement/OAuth. Les modèles locaux sont opt-in. Les
// anciens adaptateurs API restent disponibles dans l'historique du dépôt mais
// ne sont jamais instanciés par ce registre.
import { getSetting, setSetting } from "../db.ts";
import { withBoundedContext } from "../context/bounded_connector.ts";
import type { Connector, ConnectorInfo, HealthStatus } from "./types.ts";
import { MockConnector } from "./mock.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { BobyLocalConnector } from "./boby-local.ts";
import { OllamaConnector } from "./ollama.ts";

function envEnabled(name: string): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function buildConnectors(): Connector[] {
  const connectors: Connector[] = [
    new ClaudeCliConnector(),
    new CodexCliConnector(),
    new GeminiCliConnector(),
    new KimiCliConnector(),
  ];

  // Un modèle local absent ne doit pas ralentir le boot ni polluer la santé.
  if (process.env.BOBY_LOCAL_VLLM_URL?.trim()) {
    connectors.push(new BobyLocalConnector());
  }
  if (envEnabled("BOBY_ENABLE_OLLAMA") || process.env.OLLAMA_MODEL?.trim()) {
    connectors.push(new OllamaConnector());
  }

  // Le mock reste accessible aux tests mais n'apparaît jamais dans le conseil.
  connectors.push(new MockConnector());
  return connectors.map((connector) => withBoundedContext(connector));
}

const CONNECTORS = buildConnectors();
const byId = new Map(CONNECTORS.map((c) => [c.id, c]));

// Cooldown : id -> timestamp epoch ms jusqu'auquel le connecteur est gelé.
const cooldowns = new Map<string, number>();

// --- Kill switch -----------------------------------------------------------
export function isKilled(id: string): boolean {
  return getSetting(`killswitch:${id}`) === "1";
}
export function setKilled(id: string, killed: boolean): void {
  setSetting(`killswitch:${id}`, killed ? "1" : "0");
}

// --- Compatibilité historique Tier 2 --------------------------------------
// Conservé pour ne pas casser les routes/settings existants. Aucun connecteur
// Tier 2 n'est chargé dans le roster workspace.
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
/** Connecteurs activés visibles dans l'espace de travail. */
export function getEnabledConnectors(): Connector[] {
  return CONNECTORS.filter((c) => isEnabled(c) && !c.hideFromCouncil);
}
/** Tous les connecteurs enabled, y compris le mock caché, pour les tests. */
export function getEnabledConnectorsInternal(): Connector[] {
  return CONNECTORS.filter(isEnabled);
}

// --- Vue sérialisable pour le frontend -------------------------------------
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
  if (cd > 0) {
    health = {
      ...(health ?? { ok: false, detail: "en cooldown" }),
      cooldownUntil: cd,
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
  return Promise.all(CONNECTORS.map((c) => connectorInfo(c, c.tier < 2)));
}
