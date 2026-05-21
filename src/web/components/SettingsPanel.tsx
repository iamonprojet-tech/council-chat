import { useRef, useState } from "react";
import type { Settings } from "../lib/api.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { PushNotificationsPanel } from "./PushNotificationsPanel.tsx";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";

interface Props {
  connectors: ConnectorInfo[];
  settings: Settings | null;
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => void;
  onAddRoot: (path: string) => void;
  onToggleVerify: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export function SettingsPanel(props: Props): React.ReactElement {
  const [root, setRoot] = useState("");
  const roots = props.settings?.allowedRoots ?? [];
  // Focus trap + Escape (audit A #20).
  const drawerRef = useRef<HTMLDivElement>(null);
  useDrawerFocus(drawerRef, props.onClose);

  return (
    <div
      className="drawer"
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Paramètres"
      tabIndex={-1}
    >
      <div className="drawer__head">
        Paramètres
        <span className="appbar__spacer" />
        <button
          className="drawer__close"
          onClick={props.onClose}
          aria-label="Fermer les paramètres"
        >
          ×
        </button>
      </div>
      <div className="drawer__body">
        <div className="section-title">Connecteurs IA</div>
        <div className="note">
          Chaque connecteur a un <b>kill switch</b> : désactive-le pour l'exclure
          instantanément du conseil.
        </div>
        {props.connectors.map((c) => (
          <div className="connector-row" key={c.id}>
            <div className="connector-row__main">
              <div className="connector-row__name">
                {c.displayName} <span className="msg__badge">{c.kind}</span>
              </div>
              <div
                className={`connector-row__detail ${
                  c.health
                    ? c.health.ok
                      ? "connector-row__detail--ok"
                      : "connector-row__detail--ko"
                    : ""
                }`}
              >
                {c.health ? c.health.detail : "santé non vérifiée"}
              </div>
            </div>
            <button
              className={`switch ${c.enabled ? "switch--on" : ""}`}
              title={c.enabled ? "activé — cliquer pour couper" : "désactivé (kill switch)"}
              onClick={() => props.onKill(c.id, c.enabled)}
            />
          </div>
        ))}
        <div className="row-actions">
          <button className="btn btn--sm" onClick={props.onRefresh}>
            Rafraîchir les santés
          </button>
        </div>

        <div className="section-title">Executor — dossiers autorisés</div>
        <div className="note">
          L'executor (Claude Code / Codex) ne peut travailler QUE dans ces
          dossiers. Allowlist de sécurité.
        </div>
        {roots.length === 0 && (
          <div className="connector-row__detail">Aucun dossier autorisé pour l'instant.</div>
        )}
        {roots.map((r) => (
          <div key={r} className="connector-row__detail">
            📁 {r}
          </div>
        ))}
        <div className="field" style={{ marginTop: 8 }}>
          <input
            placeholder="/Users/sami/council-chat/examples/test-project"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
          />
        </div>
        <button
          className="btn btn--sm"
          disabled={!root.trim()}
          onClick={() => {
            props.onAddRoot(root.trim());
            setRoot("");
          }}
        >
          Ajouter ce dossier
        </button>

        <div className="section-title">Session</div>
        <button className="btn btn--sm" onClick={props.onLogout}>
          Se déconnecter
        </button>

        <div className="section-title">Vérification croisée</div>
        <div className="connector-row">
          <div className="connector-row__main">
            <div className="connector-row__name">Vérifier après chaque exécution</div>
            <div className="connector-row__detail">
              L'agent opposé (Codex ↔ Claude Code) relit les fichiers réels et
              rend un verdict PASS/FAIL par critère, dans le fil.
            </div>
          </div>
          <button
            className={`switch ${props.settings?.autoVerify ? "switch--on" : ""}`}
            title="vérification croisée automatique"
            onClick={props.onToggleVerify}
          />
        </div>

        <PushNotificationsPanel />
      </div>
    </div>
  );
}
