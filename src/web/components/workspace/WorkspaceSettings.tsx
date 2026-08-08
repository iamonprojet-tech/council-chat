import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleHelp,
  FolderLock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  SquareTerminal,
  XCircle,
} from "lucide-react";

import { api, type Settings } from "../../lib/api.ts";
import type { ConnectorInfo, HealthStatus } from "../../lib/types.ts";
import "../../styles/workspace-settings.css";

interface WorkspaceSettingsProps {
  connectors: ConnectorInfo[];
  settings: Settings | null;
  onKill: (id: string, killed: boolean) => Promise<void> | void;
  onRefresh: () => Promise<void> | void;
  onAddRoot: (path: string) => Promise<void> | void;
  onToggleVerify: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
}

function connectorSource(connector: ConnectorInfo): string {
  if (connector.kind === "cli") return "Abonnement / OAuth via CLI officielle";
  if (connector.id === "boby-local") return "Serveur vLLM local";
  if (connector.id === "ollama") return "Modèle local Ollama";
  return "Connexion locale";
}

export function WorkspaceSettings(props: WorkspaceSettingsProps): React.ReactElement {
  const [rootPath, setRootPath] = useState("");
  const [busyConnector, setBusyConnector] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [addingRoot, setAddingRoot] = useState(false);
  const [healthOverrides, setHealthOverrides] = useState<Record<string, HealthStatus | null>>({});

  const roots = props.settings?.allowedRoots ?? [];
  const visibleConnectors = useMemo(
    () => props.connectors.filter((connector) => connector.id !== "mock"),
    [props.connectors],
  );
  const enabledCount = useMemo(
    () => visibleConnectors.filter((connector) => connector.enabled).length,
    [visibleConnectors],
  );

  const toggleConnector = async (connector: ConnectorInfo): Promise<void> => {
    setBusyConnector(connector.id);
    try {
      await props.onKill(connector.id, connector.enabled);
      setHealthOverrides((current) => {
        const next = { ...current };
        delete next[connector.id];
        return next;
      });
    } finally {
      setBusyConnector(null);
    }
  };

  /**
   * Le démarrage ne sonde qu'une CLI afin de rester rapide. Cette action lance
   * volontairement les health-checks de toutes les connexions visibles puis
   * recharge leur état d'activation.
   */
  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      const results = await Promise.allSettled(
        visibleConnectors.map(async (connector) => {
          const info = await api.connectorHealth(connector.id);
          return [connector.id, info.health] as const;
        }),
      );
      const next: Record<string, HealthStatus | null> = {};
      for (const result of results) {
        if (result.status === "fulfilled") {
          next[result.value[0]] = result.value[1];
        }
      }
      setHealthOverrides(next);
      await props.onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const addRoot = async (): Promise<void> => {
    const path = rootPath.trim();
    if (!path || addingRoot) return;
    setAddingRoot(true);
    try {
      await props.onAddRoot(path);
      setRootPath("");
    } finally {
      setAddingRoot(false);
    }
  };

  return (
    <div className="workspace-settings">
      <header className="workspace-content-header">
        <div>
          <div className="ws-eyebrow">Configuration sûre</div>
          <h1>Réglages du workspace</h1>
          <p>Abonnements CLI officiels et modèles locaux explicitement activés.</p>
        </div>
        <button
          type="button"
          className="ws-action ws-action--quiet"
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw size={15} className={refreshing ? "ws-spin" : ""} />
          {refreshing ? "Vérification…" : "Vérifier toutes les connexions"}
        </button>
      </header>

      <section className="ws-settings-card ws-settings-card--policy">
        <div className="ws-settings-card__icon"><ShieldCheck size={22} /></div>
        <div>
          <h2>Mode abonnements uniquement</h2>
          <p>
            Boby ne charge aucun fournisseur HTTP facturé à l’appel. Claude,
            Codex, Gemini et Kimi utilisent leurs CLI officielles ; les modèles
            locaux ne sont ajoutés que sur activation explicite.
          </p>
        </div>
        <span className="ws-policy-badge">ACTIF</span>
      </section>

      <section className="ws-settings-section">
        <div className="ws-settings-section__head">
          <div>
            <h2>Agents</h2>
            <p>{enabledCount}/{visibleConnectors.length} activés.</p>
          </div>
        </div>
        <div className="ws-connector-grid">
          {visibleConnectors.map((connector) => {
            const health = Object.prototype.hasOwnProperty.call(healthOverrides, connector.id)
              ? healthOverrides[connector.id]
              : connector.health;
            const healthy = health?.ok === true;
            const unknown = health === null || health === undefined;
            return (
              <article
                key={connector.id}
                className={`ws-connector ${connector.enabled ? "" : "ws-connector--disabled"}`}
              >
                <div className={`ws-connector__status ${healthy ? "ws-connector__status--ok" : unknown ? "ws-connector__status--unknown" : "ws-connector__status--down"}`}>
                  {healthy
                    ? <CheckCircle2 size={18} />
                    : unknown
                      ? <CircleHelp size={18} />
                      : <XCircle size={18} />}
                </div>
                <div className="ws-connector__body">
                  <div className="ws-connector__title">
                    <strong>{connector.displayName}</strong>
                    <span>{connector.kind.toUpperCase()}</span>
                  </div>
                  <p>{connectorSource(connector)}</p>
                  <small>
                    {unknown
                      ? "État non vérifié — utilise le contrôle manuel"
                      : health?.detail ?? "Connexion indisponible"}
                  </small>
                </div>
                <button
                  type="button"
                  className={`ws-switch ${connector.enabled ? "ws-switch--on" : ""}`}
                  onClick={() => void toggleConnector(connector)}
                  disabled={busyConnector === connector.id}
                  aria-label={`${connector.enabled ? "Désactiver" : "Activer"} ${connector.displayName}`}
                  aria-pressed={connector.enabled}
                >
                  <span />
                </button>
              </article>
            );
          })}
          {visibleConnectors.length === 0 && (
            <div className="ws-settings-empty">
              <SquareTerminal size={22} />
              Aucune CLI trouvée. Installe et connecte au moins un abonnement officiel.
            </div>
          )}
        </div>
      </section>

      <section className="ws-settings-section">
        <div className="ws-settings-section__head">
          <div>
            <h2>Dossiers autorisés</h2>
            <p>Les exécutants ne peuvent écrire que dans cette allowlist.</p>
          </div>
          <FolderLock size={20} />
        </div>
        <div className="ws-root-list">
          {roots.map((root) => <code key={root}>{root}</code>)}
          {roots.length === 0 && <span>Aucun dossier autorisé.</span>}
        </div>
        <div className="ws-root-form">
          <input
            value={rootPath}
            onChange={(event) => setRootPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void addRoot();
            }}
            placeholder="/chemin/absolu/du/projet"
            disabled={addingRoot}
          />
          <button
            type="button"
            className="ws-action ws-action--primary"
            disabled={!rootPath.trim() || addingRoot}
            onClick={() => void addRoot()}
          >
            {addingRoot ? "Ajout…" : "Autoriser"}
          </button>
        </div>
      </section>

      <section className="ws-settings-section">
        <div className="ws-setting-row">
          <div>
            <h2>Vérification croisée automatique</h2>
            <p>L’agent opposé relit les fichiers et rend un verdict après exécution.</p>
          </div>
          <button
            type="button"
            className={`ws-switch ${props.settings?.autoVerify ? "ws-switch--on" : ""}`}
            onClick={() => void props.onToggleVerify()}
            aria-label="Activer la vérification croisée"
            aria-pressed={props.settings?.autoVerify ?? false}
          >
            <span />
          </button>
        </div>
      </section>

      <section className="ws-settings-section ws-settings-section--danger">
        <div>
          <h2>Session locale</h2>
          <p>Ferme Boby sans modifier les connexions des CLI.</p>
        </div>
        <button
          type="button"
          className="ws-action ws-action--danger"
          onClick={() => void props.onLogout()}
        >
          <LogOut size={15} /> Se déconnecter
        </button>
      </section>
    </div>
  );
}
