import { useState } from "react";
import { FolderPlus, LogOut, RefreshCw, ShieldCheck } from "lucide-react";

import type { Settings } from "../../lib/api.ts";
import type { ConnectorInfo } from "../../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  settings: Settings | null;
  onKill: (id: string, killed: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
  onAddRoot: (path: string) => Promise<void>;
  onToggleVerify: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export function WorkspaceSettings(props: Props): React.ReactElement {
  const [root, setRoot] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ws-page ws-settings">
      <header className="ws-page__header">
        <div>
          <div className="ws-eyebrow">Configuration du runtime</div>
          <h1>Réglages</h1>
          <p>Le workspace charge uniquement les CLI d'abonnement et les modèles locaux explicitement activés.</p>
        </div>
        <button
          type="button"
          className="ws-action ws-action--quiet"
          onClick={() => void run("refresh", props.onRefresh)}
          disabled={busy !== null}
        >
          <RefreshCw size={15} aria-hidden="true" /> Vérifier les agents
        </button>
      </header>

      <section className="ws-settings__section">
        <div className="ws-settings__title">
          <h2>Agents</h2>
          <span>{props.connectors.filter((connector) => connector.health?.ok).length}/{props.connectors.length} opérationnels</span>
        </div>
        <div className="ws-settings__grid">
          {props.connectors.map((connector) => {
            const healthy = connector.health?.ok === true;
            return (
              <article key={connector.id} className="ws-setting-card">
                <div className="ws-setting-card__head">
                  <span className={`ws-status-dot ${healthy ? "ws-status-dot--ok" : "ws-status-dot--down"}`} />
                  <strong>{connector.displayName}</strong>
                  <span className="ws-setting-card__kind">{connector.kind}</span>
                </div>
                <p>{connector.health?.detail ?? "Santé non vérifiée."}</p>
                <button
                  type="button"
                  className="ws-action ws-action--quiet"
                  disabled={busy !== null}
                  onClick={() => void run(
                    `connector:${connector.id}`,
                    () => props.onKill(connector.id, connector.enabled),
                  )}
                >
                  {connector.enabled ? "Désactiver" : "Réactiver"}
                </button>
              </article>
            );
          })}
        </div>
      </section>

      <section className="ws-settings__section">
        <div className="ws-settings__title">
          <h2>Exécution protégée</h2>
          <ShieldCheck size={18} aria-hidden="true" />
        </div>
        <div className="ws-setting-row">
          <div>
            <strong>Revue croisée après exécution</strong>
            <p>Claude et Codex ne valident jamais leur propre travail. Les changements restent soumis aux tests et à ton approbation.</p>
          </div>
          <button
            type="button"
            className={`ws-switch ${props.settings?.autoVerify ? "ws-switch--on" : ""}`}
            aria-pressed={props.settings?.autoVerify ?? false}
            onClick={() => void run("verify", props.onToggleVerify)}
            disabled={busy !== null}
          >
            <span />
          </button>
        </div>
      </section>

      <section className="ws-settings__section">
        <div className="ws-settings__title"><h2>Dossiers autorisés</h2></div>
        <p className="ws-settings__note">Les agents d'exécution ne peuvent écrire que dans cette allowlist.</p>
        <div className="ws-root-list">
          {(props.settings?.allowedRoots ?? []).map((path) => (
            <code key={path}>{path}</code>
          ))}
          {(props.settings?.allowedRoots ?? []).length === 0 && (
            <span>Aucun dossier autorisé.</span>
          )}
        </div>
        <div className="ws-inline-form">
          <input
            value={root}
            onChange={(event) => setRoot(event.target.value)}
            placeholder="/chemin/absolu/du/projet"
            disabled={busy !== null}
          />
          <button
            type="button"
            className="ws-action ws-action--primary"
            disabled={!root.trim() || busy !== null}
            onClick={() => void run("root", async () => {
              await props.onAddRoot(root.trim());
              setRoot("");
            })}
          >
            <FolderPlus size={15} aria-hidden="true" /> Ajouter
          </button>
        </div>
      </section>

      <section className="ws-settings__section ws-settings__section--danger">
        <div>
          <h2>Session</h2>
          <p>Ferme la session locale sans supprimer les projets ni la mémoire.</p>
        </div>
        <button
          type="button"
          className="ws-action ws-action--danger"
          onClick={() => void run("logout", props.onLogout)}
          disabled={busy !== null}
        >
          <LogOut size={15} aria-hidden="true" /> Se déconnecter
        </button>
      </section>
    </div>
  );
}
