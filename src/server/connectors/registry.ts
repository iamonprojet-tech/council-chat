// Registre des connecteurs : instanciation, kill switch, cooldown, état.
//
// Politique workspace : le conseil principal utilise uniquement des CLI
// authentifiés par abonnement/OAuth, plus le mock caché pour les tests. Les
// anciens adaptateurs API restent dans le dépôt pour l'historique et un éventuel
// usage explicite, mais ne sont ni instanciés ni visibles par défaut.
import { getSetting, setSetting } from "../db.ts";
import type { Connector, ConnectorInfo, HealthStatus } from "./types.ts";
import { MockConnector } from "./mock.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { withBoundContext } from "./context-bound.ts";

/**
 * Roster volontairement réduit :
 * - Claude CLI : abonnement Claude ;
 * - Codex CLI : abonnement ChatGPT ;
 * - Gemini/Antigravity CLI : abonnement Google ;
 * - Kimi CLI : OAuth Kimi Code ;
 * - Mock : tests uniquement, masqué du conseil.
 *
 * Aucun connecteur HTTP facturé à l'usage n'est chargé dans le processus.
 */
const CONNECTORS: Connector[] = [
  withBoundContext(new ClaudeCliConnector()),
  withBoundContext(new CodexCliConnector()),
  withBoundContext(new GeminiCliConnector()),
  withBoundContext(new KimiCliConnector()),
  withBoundContext(new MockConnector()),
];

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
