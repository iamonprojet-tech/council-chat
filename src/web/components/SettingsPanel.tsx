import { useRef, useState } from "react";
import { X, Folder, Brain } from "lucide-react";
import type { Settings } from "../lib/api.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { PushNotificationsPanel } from "./PushNotificationsPanel.tsx";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";
import { Council } from "../pages/Settings/Council.tsx";
import { useUIStore } from "../store/uiStore.ts";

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

  // PR-UX-V2 — préférence d'affichage des thinking tokens.
  const showThinking = useUIStore((s) => s.showThinking);
  const setShowThinking = useUIStore((s) => s.setShowThinking);

  return (
    <div
      className="drawer"
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Réglages"
      tabIndex={-1}
    >
      <div className="drawer__head">
        <h1 className="view-title">Réglages</h1>
        <span className="appbar__spacer" />
        <button
          className="drawer__close"
          onClick={props.onClose}
          aria-label="Fermer les réglages"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="drawer__body">
        <Council
          connectors={props.connectors}
          onKill={props.onKill}
          onRefresh={props.onRefresh}
        />

        <div className="section-title">Exécutant — dossiers autorisés</div>
        <div className="note">
          L'exécutant (Claude Code / Codex) ne peut travailler QUE dans ces
          dossiers. Allowlist de sécurité.
        </div>
        {roots.length === 0 && (
          <div className="connector-row__detail">Aucun dossier autorisé pour l'instant.</div>
        )}
        {roots.map((r) => (
          <div
            key={r}
            className="connector-row__detail"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
          >
            <Folder size={16} aria-hidden="true" />
            <span>{r}</span>
          </div>
        ))}
        <div className="field" style={{ marginTop: 8 }}>
          <input
            aria-label="Chemin d'un dossier à autoriser pour l'exécutant"
            placeholder="/home/ubuntu/council-chat/examples/test-project"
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

        <div
          className="section-title"
          style={{ display: "flex", alignItems: "center", gap: 6 }}
        >
          <Brain size={16} aria-hidden="true" />
          <span>Affichage des pensées</span>
        </div>
        <div className="connector-row">
          <div className="connector-row__main">
            <div className="connector-row__name">Afficher les tokens de réflexion</div>
            <div className="connector-row__detail">
              Chaque bulle d'IA affiche un bouton dédié pour dérouler le
              raisonnement interne du modèle (Claude extended-thinking,
              OpenAI o-series, etc.) quand il est disponible.
            </div>
          </div>
          <button
            className={`switch ${showThinking ? "switch--on" : ""}`}
            title="afficher les pensées (global)"
            onClick={() => setShowThinking(!showThinking)}
          />
        </div>

        <PushNotificationsPanel />
      </div>
    </div>
  );
}
