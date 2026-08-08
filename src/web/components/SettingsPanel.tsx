import { X } from "lucide-react";

import type { Settings } from "../lib/api.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { WorkspaceSettings } from "./workspace/WorkspaceSettings.tsx";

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

/**
 * Entrée de compatibilité pour les anciens layouts.
 *
 * Le panneau canonique est désormais WorkspaceSettings : il retire les écrans
 * marketplace/API et ne conserve que les CLI abonnement, l'allowlist des
 * dossiers, la vérification croisée et la session locale.
 */
export function SettingsPanel(props: Props): React.ReactElement {
  return (
    <div className="workspace-settings-shell">
      <div className="workspace-settings-shell__top">
        <button
          type="button"
          className="ws-action ws-action--quiet"
          onClick={props.onClose}
          aria-label="Fermer les réglages"
        >
          <X size={15} aria-hidden="true" /> Fermer
        </button>
      </div>
      <WorkspaceSettings
        connectors={props.connectors}
        settings={props.settings}
        onKill={props.onKill}
        onRefresh={props.onRefresh}
        onAddRoot={props.onAddRoot}
        onToggleVerify={props.onToggleVerify}
        onLogout={props.onLogout}
      />
    </div>
  );
}
