// Registre des connecteurs du workspace : abonnements officiels + modèles locaux.
//
// Politique V1 : aucun connecteur facturé à l'appel n'est chargé dans le runtime.
// Claude, Codex, Gemini et Kimi utilisent leur CLI officielle et l'authentification
// déjà liée aux abonnements. Les modèles locaux sont opt-in par variable d'env.
import { getSetting, setSetting } from "../db.ts";
import { withBoundedContext } from "../context/bounded_connector.ts";
import type {
  AskRequest,
  Connector,
  ConnectorInfo,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
  Tier,
} from "./types.ts";
import { MockConnector } from "./mock.ts";
import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";

function envEnabled(name: string): boolean {
  return ["1", "true", "yes", "on"].includes((process.env[name] ?? "").trim().toLowerCase());
}

/**
 * Proxy léger pour les modèles locaux optionnels.
 *
 * Le module lourd n'est importé qu'au premier appel réel. Sur un VPS où aucun
 * runtime local n'est configuré, ni Ollama ni boby-local ne sont chargés dans
 * le processus : démarrage plus rapide, moins de dépendances et tests
 * d'isolation préservés.
 */
class LazyConnector implements Connector {
  private instance: Promise<Connector> | null = null;

  constructor(
    readonly id: string,
    readonly displayName: string,
    readonly tier: Tier,
    readonly kind: string,
    private readonly capabilities: {
      manualLogin: boolean;
      groupDebate: boolean;
      streaming: boolean;
    },
    private readonly load: () => Promise<Connector>,
  ) {}

  private getInstance(): Promise<Connector> {
    this.instance ??= this.load();
    return this.instance;
  }

  requiresManualLogin(): boolean {
    return this.capabilities.manualLogin;
  }
  supportsGroupDebate(): boolean {
    return this.capabilities.groupDebate;
  }
  supportsStreaming(): boolean {
    return this.capabilities.streaming;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return (await this.getInstance()).sendMessage(req);
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const connector = await this.getInstance();
    for await (const chunk of connector.fetchReply(handle)) yield chunk;
  }

  async healthCheck(): Promise<HealthStatus> {
    return (await this.getInstance()).healthCheck();
  }
}

function buildConnectors(): Connector[] {
  const visible: Connector[] = [
    new ClaudeCliConnector(),
    new CodexCliConnector(),
    new GeminiCliConnector(),
    new KimiCliConnector(),
  ];

  // Le serveur vLLM souverain n'apparaît que lorsqu'une URL réelle est fournie.
  // Son module n'est chargé qu'au premier usage effectif.
  if ((process.env.BOBY_LOCAL_VLLM_URL ?? "").trim()) {
    visible.push(
      new LazyConnector(
        "boby-local",
        "boby-local",
        1,
        "http",
        { manualLogin: false, groupDebate: true, streaming: false },
        async () => {
          const { BobyLocalConnector } = await import("./boby-local.ts");
          return new BobyLocalConnector();
        },
      ),
    );
  }

  // Ollama reste optionnel : sur un VPS sans daemon, il ne pollue ni les
  // imports, ni le health-check, ni l'interface.
  if (envEnabled("BOBY_ENABLE_OLLAMA") || (process.env.OLLAMA_MODEL ?? "").trim()) {
    const model = (process.env.OLLAMA_MODEL ?? "llama3.2").trim();
    visible.push(
      new LazyConnector(
        "ollama",
        `Ollama (${model})`,
        1,
        "http",
        { manualLogin: false, groupDebate: true, streaming: true },
        async () => {
          const { OllamaConnector } = await import("./ollama.ts");
          return new OllamaConnector({ model });
        },
      ),
    );
  }

  return [
    ...visible.map((connector) => withBoundedContext(connector)),
    // Conservé uniquement pour tests/smokes. MockConnector est masqué du council.
    withBoundedContext(new MockConnector()),
  ];
}

const CONNECTORS: Connector[] = buildConnectors();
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

// Compatibilité de configuration : le runtime workspace ne charge plus aucun
// Tier 2, mais ces helpers restent exposés pour ne pas casser les réglages/API.
export function tier2Enabled(): boolean {
  const stored = getSetting("tier2_enabled");
  if (stored !== null) return stored === "1";
  return false;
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
  // Un serveur vLLM explicitement configuré doit toujours publier son état :
  // contrairement aux CLI abonnement, ce health-check est local, peu coûteux
  // et confirme que la configuration opt-in pointe vers un runtime vivant.
  const shouldRunHealth = runHealth || connector.id === "boby-local";
  if (shouldRunHealth) {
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

function connectorProbeOrder(): Connector[] {
  const preferred = (process.env.BOBY_DEFAULT_CONNECTOR || "claude").trim();
  return [...CONNECTORS].sort((left, right) => {
    if (left.id === preferred && right.id !== preferred) return -1;
    if (right.id === preferred && left.id !== preferred) return 1;
    if (left.hideFromCouncil && !right.hideFromCouncil) return 1;
    if (right.hideFromCouncil && !left.hideFromCouncil) return -1;
    return 0;
  });
}

/**
 * Le listing initial ne lance plus tous les CLI en parallèle. Il vérifie le
 * connecteur préféré, puis les suivants seulement jusqu'au premier abonnement
 * opérationnel. Les autres restent visibles et disposent du health-check manuel.
 * Cela accélère le démarrage et évite que l'UI présélectionne toutes les IA.
 */
export async function allConnectorInfo(): Promise<ConnectorInfo[]> {
  const infos = new Map<string, ConnectorInfo>();
  let healthyVisibleConnectorFound = false;

  for (const connector of connectorProbeOrder()) {
    const shouldProbe =
      !healthyVisibleConnectorFound &&
      connector.tier < 2 &&
      connector.hideFromCouncil !== true &&
      isEnabled(connector);
    const info = await connectorInfo(connector, shouldProbe);
    infos.set(connector.id, info);
    if (info.health?.ok && connector.hideFromCouncil !== true) {
      healthyVisibleConnectorFound = true;
    }
  }

  return CONNECTORS.map((connector) => infos.get(connector.id)!);
}
