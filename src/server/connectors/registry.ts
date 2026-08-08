// Registre des connecteurs : instanciation, kill switch, cooldown, état.
//
// Politique Workspace : aucun adaptateur API facturé à l'usage n'est chargé.
// Le conseil principal utilise les CLI officiels authentifiés par abonnement ou
// OAuth, ainsi qu'Ollama en local. Les anciens fichiers API restent dans le
// dépôt pour l'historique mais ne sont plus instanciés.
import { getSetting, setSetting } from "../db.ts";
import type { Connector, ConnectorInfo, HealthStatus } from "./types.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { MockConnector } from "./mock.ts";
import { OllamaConnector } from "./ollama.ts";
import { withContextWindow } from "./context-window.ts";

function bounded(connector: Connector): Connector {
  return withContextWindow(connector);
}

/**
 * Roster par défaut :
 * - Claude CLI : abonnement Claude ;
 * - Codex CLI : abonnement ChatGPT ;
 * - Gemini/Antigravity CLI : abonnement Google ;
 * - Kimi CLI : OAuth Kimi Code ;
 * - Ollama : modèle local gratuit ;
 * - Mock : tests uniquement, masqué de l'interface.
 */
const CONNECTORS: Connector[] = [
  bounded(new ClaudeCliConnector()),
  bounded(new CodexCliConnector()),
  bounded(new GeminiCliConnector()),
  bounded(new KimiCliConnector()),
  bounded(
    new OllamaConnector({
      id: "local",
      model: process.env.BOBY_LOCAL_MODEL || process.env.OLLAMA_MODEL || "qwen3:8b",
      displayName: "Local",
    }),
  ),
  new MockConnector(),
];

const byId = new Map(CONNECTORS.map((connector) => [connector.id, connector]));
const cooldowns = new Map<string, number>();

// --- Kill switch -----------------------------------------------------------
export function isKilled(id: string): boolean {
  return getSetting(`killswitch:${id}`) === "1";
}

export function setKilled(id: string, killed: boolean): void {
  setSetting(`killswitch:${id}`, killed ? "1" : "0");
}

// --- Compatibilité historique Tier 2 --------------------------------------
// Les routes/settings existants restent disponibles afin de ne pas casser les
// installations, mais aucun connecteur Tier 2 n'est chargé dans le Workspace.
export function tier2Enabled(): boolean {
  const setting = getSetting("tier2_enabled");
  if (setting !== null) return setting === "1";
  return (process.env.TIER2_ENABLED || "false") === "true";
}

export function setTier2Enabled(enabled: boolean): void {
  setSetting("tier2_enabled", enabled ? "1" : "0");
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
export function isEnabled(connector: Connector): boolean {
  if (isKilled(connector.id)) return false;
  if (connector.tier === 2 && !tier2Enabled()) return false;
  return true;
}

export function getConnector(id: string): Connector | undefined {
  return byId.get(id);
}

export function listConnectors(): Connector[] {
  return [...CONNECTORS];
}

export function getEnabledConnectors(): Connector[] {
  return CONNECTORS.filter(
    (connector) => isEnabled(connector) && !connector.hideFromCouncil,
  );
}

export function getEnabledConnectorsInternal(): Connector[] {
  return CONNECTORS.filter(isEnabled);
}

// --- Vue sérialisable pour le frontend ------------------------------------
export async function connectorInfo(
  connector: Connector,
  runHealth = true,
): Promise<ConnectorInfo> {
  let health: HealthStatus | null = null;
  if (runHealth) {
    try {
      health = await connector.healthCheck();
    } catch (error) {
      health = { ok: false, detail: `healthCheck a échoué : ${String(error)}` };
    }
  }

  const cooldownUntil = getCooldown(connector.id);
  if (cooldownUntil > 0) {
    health = {
      ...(health ?? { ok: false, detail: "en cooldown" }),
      cooldownUntil,
    };
  }

  return {
    id: connector.id,
    displayName: connector.displayName,
    tier: connector.tier,
    kind: connector.kind,
    experimental: connector.tier === 2,
    requiresManualLogin: connector.requiresManualLogin(),
    supportsGroupDebate: connector.supportsGroupDebate(),
    supportsStreaming: connector.supportsStreaming(),
    enabled: isEnabled(connector),
    hideFromCouncil: connector.hideFromCouncil === true,
    health,
  };
}

export async function allConnectorInfo(): Promise<ConnectorInfo[]> {
  return Promise.all(CONNECTORS.map((connector) => connectorInfo(connector, true)));
}
