import type { ConnectorInfo, Conversation, Mode, Project } from "./types.ts";

export type WorkspaceSection =
  | "work"
  | "projects"
  | "build"
  | "code"
  | "classroom"
  | "memory"
  | "settings";

export interface WorkspaceNavItem {
  id: WorkspaceSection;
  label: string;
  description: string;
}

export const WORKSPACE_NAV: readonly WorkspaceNavItem[] = [
  { id: "work", label: "Travail", description: "Salon multi-IA et missions" },
  { id: "projects", label: "Projets", description: "Dépôts, patches et mémoire projet" },
  { id: "build", label: "Construction", description: "Plans, exécutions et revues" },
  { id: "code", label: "Code", description: "Éditeur isolé et assistance IA" },
  { id: "classroom", label: "Classe", description: "Cours, exercices et évaluations" },
  { id: "memory", label: "Mémoire", description: "Connaissances et décisions durables" },
  { id: "settings", label: "Réglages", description: "Agents, sécurité et dossiers" },
] as const;

export const WORKSPACE_MODES: readonly Mode[] = [
  "direct",
  "discussion",
  "debate",
  "projet",
] as const;

const PREFERRED_CONNECTORS = ["claude", "codex", "gemini", "kimi"] as const;

function usable(connector: ConnectorInfo): boolean {
  return connector.enabled && connector.id !== "mock" && connector.health?.ok !== false;
}

/**
 * Sélection initiale stable et peu coûteuse : uniquement les CLI par abonnement
 * réellement disponibles, dans un ordre prévisible. Si aucun health-check n'est
 * encore vert, on garde les connecteurs activés afin de ne pas bloquer l'UI.
 */
export function defaultWorkspaceConnectorIds(connectors: readonly ConnectorInfo[]): string[] {
  const byId = new Map(connectors.map((connector) => [connector.id, connector]));
  const healthy = PREFERRED_CONNECTORS
    .map((id) => byId.get(id))
    .filter((connector): connector is ConnectorInfo => connector !== undefined && usable(connector))
    .map((connector) => connector.id);
  if (healthy.length > 0) return healthy;

  return PREFERRED_CONNECTORS
    .map((id) => byId.get(id))
    .filter(
      (connector): connector is ConnectorInfo =>
        connector !== undefined && connector.enabled && connector.id !== "mock",
    )
    .map((connector) => connector.id);
}

export function conversationsForProject(
  conversations: readonly Conversation[],
  projectId: string | null,
): Conversation[] {
  return conversations
    .filter((conversation) => conversation.project_id === projectId)
    .sort((a, b) => {
      const aTime = Date.parse(a.updated_at || a.created_at);
      const bTime = Date.parse(b.updated_at || b.created_at);
      return bTime - aTime;
    });
}

export function latestConversationForProject(
  conversations: readonly Conversation[],
  projectId: string | null,
): Conversation | null {
  return conversationsForProject(conversations, projectId)[0] ?? null;
}

export function workspaceConversationTitle(project: Project | null, now = new Date()): string {
  const time = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return project ? `${project.name} · ${time}` : `Travail · ${time}`;
}

export function isWorkspaceSection(value: string): value is WorkspaceSection {
  return WORKSPACE_NAV.some((item) => item.id === value);
}
