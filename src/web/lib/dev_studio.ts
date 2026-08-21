export type DevStudioTab = "code" | "missions" | "memory" | "tools";

export const DEV_STUDIO_TABS: ReadonlyArray<{
  id: DevStudioTab;
  label: string;
  description: string;
}> = [
  { id: "code", label: "Code", description: "Explorer, éditer et relire" },
  { id: "missions", label: "Missions", description: "Planifier, exécuter et valider" },
  { id: "memory", label: "Mémoire", description: "Conserver le contexte du projet" },
  { id: "tools", label: "Outils", description: "Activer MCP et autorisations" },
];

export interface DevStudioSnapshot {
  projectLabel: string;
  projectState: "linked" | "missing";
  runtimeLabel: string;
  runtimeState: "live" | "offline";
  agentsLabel: string;
  agentsState: "ready" | "degraded" | "missing";
}

export function buildDevStudioSnapshot(input: {
  projectName?: string | null;
  wsConnected: boolean;
  readyAgents: number;
  totalAgents: number;
}): DevStudioSnapshot {
  const total = Math.max(0, Math.trunc(input.totalAgents));
  const ready = Math.max(0, Math.min(total, Math.trunc(input.readyAgents)));
  return {
    projectLabel: input.projectName?.trim() || "Aucun projet",
    projectState: input.projectName?.trim() ? "linked" : "missing",
    runtimeLabel: input.wsConnected ? "Connecté" : "Hors ligne",
    runtimeState: input.wsConnected ? "live" : "offline",
    agentsLabel: total > 0 ? `${ready}/${total} utilisables` : "Aucun agent détecté",
    agentsState: total === 0 ? "missing" : ready === total ? "ready" : "degraded",
  };
}
