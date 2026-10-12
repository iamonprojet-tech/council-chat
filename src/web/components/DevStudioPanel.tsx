// Studio de mission — panneau unique code / missions / mémoire / outils.
//
// Agrège l'état du workspace (projet lié, WebSocket, agents utilisables)
// dans un instantané unique, puis expose les quatre onglets de travail.

import { useMemo, useState } from "react";
import { Bot, BrainCircuit, Braces, CircleGauge, FolderLock, PlugZap, ShieldCheck } from "lucide-react";
import type { ConnectorInfo, Project } from "../lib/types.ts";
import { isConnectorSelectable } from "../lib/connector_selection.ts";
import {
  buildDevStudioSnapshot,
  DEV_STUDIO_TABS,
  type DevStudioTab,
} from "../lib/dev_studio.ts";
import { EditorPanel } from "./EditorPanel.tsx";
import { EngineRunsPanel } from "./EngineRunsPanel.tsx";
import { McpPanel } from "./McpPanel.tsx";
import { ProjectMemoryPanel } from "./cockpit/ProjectMemoryPanel.tsx";

interface Props {
  conversationId: string | null;
  currentProject: Project | null;
  connectors: ConnectorInfo[];
  wsConnected: boolean;
  refreshTick: number;
  onStarted: (conversationId: string) => void;
  onOpenConnectors: () => void;
}

const TAB_ICON = {
  code: Braces,
  missions: CircleGauge,
  memory: BrainCircuit,
  tools: PlugZap,
} as const;

export function DevStudioPanel(props: Props): React.ReactElement {
  const [tab, setTab] = useState<DevStudioTab>("code");
  const projectName = props.currentProject === null ? undefined : props.currentProject.name;
  const snapshot = useMemo(() => buildDevStudioSnapshot({
    projectName,
    wsConnected: props.wsConnected,
    readyAgents: props.connectors.filter((connector) => isConnectorSelectable(connector)).length,
    totalAgents: props.connectors.length,
  }), [props.connectors, projectName, props.wsConnected]);

  return (
    <section className="dev-studio" aria-labelledby="dev-studio-title">
      <header className="dev-studio__hero">
        <div>
          <div className="dev-studio__eyebrow"><Bot size={13} /> BOBY DEV OS</div>
          <h1 id="dev-studio-title">Studio de mission</h1>
          <p>Un seul espace pour comprendre, modifier, exécuter et contrôler le travail.</p>
        </div>
        <div className="dev-studio__trust" aria-label="Politique de contrôle humain">
          <ShieldCheck size={16} />
          <span><strong>Contrôle humain requis</strong><small>avant toute action sensible</small></span>
        </div>
      </header>

      <div className="dev-studio__signals" aria-label="État du workspace">
        <StudioSignal label="Projet de conversation" value={snapshot.projectLabel} state={snapshot.projectState} />
        <StudioSignal label="WebSocket" value={snapshot.runtimeLabel} state={snapshot.runtimeState} />
        <StudioSignal label="Agents utilisables" value={snapshot.agentsLabel} state={snapshot.agentsState} />
      </div>

      <nav className="dev-studio__tabs" aria-label="Surfaces du Studio">
        {DEV_STUDIO_TABS.map((item) => {
          const Icon = TAB_ICON[item.id];
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={active ? "dev-studio__tab dev-studio__tab--active" : "dev-studio__tab"}
              aria-current={active ? "page" : undefined}
              onClick={() => setTab(item.id)}
            >
              <Icon size={16} />
              <span><strong>{item.label}</strong><small>{item.description}</small></span>
            </button>
          );
        })}
      </nav>

      <div className="dev-studio__surface" data-studio-tab={tab}>
        {tab === "code" && (
          <div className="dev-studio__code">
            <div className="dev-studio__workspace-note" role="note">
              <FolderLock size={16} aria-hidden="true" />
              <span>
                <strong>{props.currentProject ? "Éditeur du projet" : "Workspace éditeur isolé"}</strong>
                <small>
                  {props.currentProject ? `Fichiers du projet « ${props.currentProject.name} ». Brouillons conservés, puis proposition à relire.` : "Sélectionnez un projet pour ouvrir son dépôt."}
                </small>
              </span>
            </div>
            <EditorPanel key={(props.currentProject == null ? undefined : props.currentProject.id) ?? "personal"} embedded project={props.currentProject} conversationId={props.conversationId} />
          </div>
        )}
        {tab === "missions" && (
          <EngineRunsPanel
            onClose={() => setTab("code")}
            conversationId={props.conversationId}
            refreshTick={props.refreshTick}
            onStarted={props.onStarted}
            embedded
          />
        )}
        {tab === "memory" && (
          <div className="dev-studio__memory">
            {props.currentProject ? (
              <ProjectMemoryPanel projectId={props.currentProject.id} />
            ) : (
              <div className="dev-studio__empty" role="status">
                <BrainCircuit size={22} aria-hidden="true" />
                <div>
                  <h2>Aucun projet lié à cette conversation</h2>
                  <p>Liez un projet pour consulter et enrichir sa mémoire durable.</p>
                </div>
              </div>
            )}
          </div>
        )}
        {tab === "tools" && (
          <div className="dev-studio__tools">
            <div className="dev-studio__tools-head">
              <div>
                <h2>Outils de la mission</h2>
                <p>Capacités activées par conversation, avec scopes et journal d’audit.</p>
              </div>
              <button type="button" className="btn" onClick={props.onOpenConnectors}>
                Gérer les connexions
              </button>
            </div>
            <McpPanel conversationId={props.conversationId} />
          </div>
        )}
      </div>
    </section>
  );
}

function StudioSignal({
  label,
  value,
  state,
}: {
  label: string;
  value: string;
  state: string;
}): React.ReactElement {
  return (
    <div className="dev-studio__signal" data-state={state}>
      <span className="dev-studio__signal-dot" aria-hidden="true" />
      <span><small>{label}</small><strong>{value}</strong></span>
    </div>
  );
}
