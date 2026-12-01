export const WORKSPACE_DIRTY_ERROR_CODE = "WORKSPACE_DIRTY";

export interface EngineWorkspaceRunState {
  project_id: string | null;
  status: string;
  error: string | null;
  error_code?: string | null;
  workspace_retry_available?: boolean;
}

/** Sans id persisté valide, aucune ancienne cible n'est choisie implicitement. */
export function resolvePersistedProject<T extends { id: string }>(
  projects: readonly T[],
  persistedId: string | null,
): T | null {
  if (!persistedId) return null;
  return projects.find((project) => project.id === persistedId) ?? null;
}

export interface ConfirmedProjectBinding {
  conversationId: string;
  expectedProjectId: string | null;
}

/** Snapshot confirmé dans le dialogue, revalidé juste avant l'envoi WS. */
export function matchesConfirmedProjectBinding(
  binding: ConfirmedProjectBinding | undefined,
  conversationId: string,
  projectId: string | null,
): boolean {
  return binding?.conversationId === conversationId && binding.expectedProjectId === projectId;
}

export function findDirtyWorkspaceRun<T extends EngineWorkspaceRunState>(
  runs: readonly T[],
): T | undefined {
  return runs.find((run) =>
    run.status === "error" &&
    run.project_id !== null &&
    (run.error_code === WORKSPACE_DIRTY_ERROR_CODE ||
      run.error?.startsWith("repo projet non propre :") === true),
  );
}

/** Le plan HMAC déjà payé peut être remis en attente, même si le repo est déjà propre. */
export function canRetryPaidWorkspacePlan(run: EngineWorkspaceRunState): boolean {
  return run.status === "error" && run.workspace_retry_available === true;
}

/** Phrase de la carte d'un plan en attente : ne jamais annoncer un « plan du conseil » qui n'existe pas. */
export function planReadyText(plannedByCouncil: boolean | null | undefined): string {
  return plannedByCouncil === false
    ? "Aucun plan du conseil n'a été produit : approuver lance l'exécution directe de l'objectif."
    : "Plan du conseil prêt — approuve pour lancer l'exécution.";
}
