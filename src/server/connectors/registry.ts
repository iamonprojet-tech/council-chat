// Registre des connecteurs : instanciation, kill switch, cooldown et état.
//
// Profil Workspace : aucun connecteur facturé à l'usage n'est chargé par
// défaut. Le council utilise les CLI officiels authentifiés par abonnement/OAuth
// et, lorsqu'ils sont explicitement configurés, les modèles locaux.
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
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function buildConnectors(): Connector[] {
  const roster: Connector[] = [
    new ClaudeCliConnector(),
    new CodexCliConnector(),
    new GeminiCliConnector(),
    new KimiCliConnector(),
  ];

  // Les modèles locaux restent invisibles tant qu'ils ne sont pas réellement
  // configurés. Cela évite les cartes KO et les health checks inutiles.
  if (process.env.BOBY_LOCAL_VLLM_URL?.trim()) {
    roster.push(new BobyLocalConnector());
  }
  if (
    envEnabled("BOBY_ENABLE_OLLAMA") ||
    Boolean(process.env.OLLAMA_MODEL?.trim()) ||
    Boolean(process.env.OLLAMA_HOST?.trim())
  ) {
    roster.push(new OllamaConnector());
  }

  // Le mock reste disponible pour les tests et smoke checks, mais il est caché
  // du conseil utilisateur par son propre hideFromCouncil.
  roster.push(new MockConnector());
  return roster.map((connector) => withBoundedContext(connector));
}

const CONNECTORS = buildConnectors();
const byId = new Map(CONNECTORS.map((connector) => [connector.id, connector]));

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
// Les routes/settings existantes conservent leur contrat, même si le profil
// Workspace ne charge aucun connecteur Tier 2.
export function tier2Enabled(): boolean {
  const setting = getSetting("tier2_enabled");
  if (setting !== null) return setting === "1";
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

// --- Vue sérialisable pour le frontend -------------------------------------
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
  return Promise.all(
    CONNECTORS.map((connector) => connectorInfo(connector, connector.tier < 2)),
  );
}
