import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canRetryPaidWorkspacePlan,
  findDirtyWorkspaceRun,
  matchesConfirmedProjectBinding,
  planReadyText,
  resolvePersistedProject,
} from "./engine_workspace_state.ts";

test("le démarrage ne retombe jamais implicitement sur le premier vieux projet", () => {
  const projects = [{ id: "ancien-smoke" }, { id: "projet-valide" }];
  assert.equal(resolvePersistedProject(projects, null), null);
  assert.equal(resolvePersistedProject(projects, "id-supprimé"), null);
  assert.equal(resolvePersistedProject(projects, "projet-valide"), projects[1]);
});

test("le snapshot Projet devient invalide dès que conversation ou cible change", () => {
  const binding = { conversationId: "conv-a", expectedProjectId: "project-a" };
  assert.equal(matchesConfirmedProjectBinding(binding, "conv-a", "project-a"), true);
  assert.equal(matchesConfirmedProjectBinding(binding, "conv-b", "project-a"), false);
  assert.equal(matchesConfirmedProjectBinding(binding, "conv-a", "project-b"), false);
  assert.equal(matchesConfirmedProjectBinding(undefined, "conv-a", "project-a"), false);
});

test("findDirtyWorkspaceRun détecte une erreur dirty arrivée par polling", () => {
  const blocked = {
    id: "run-dirty",
    project_id: "project-dirty",
    status: "error",
    error: "repo projet non propre : clone moteur refusé",
  };

  assert.equal(findDirtyWorkspaceRun([
    { id: "run-ok", project_id: "project-ok", status: "done", error: null },
    blocked,
  ]), blocked);
});

test("findDirtyWorkspaceRun ignore les erreurs sans projet ou sans blocage dirty", () => {
  assert.equal(findDirtyWorkspaceRun([
    { id: "run-no-project", project_id: null, status: "error", error: "repo projet non propre" },
    { id: "run-other", project_id: "project", status: "error", error: "driver indisponible" },
    { id: "run-awaiting", project_id: "project", status: "awaiting_plan_approval", error: "repo projet non propre : x" },
  ]), undefined);
});

test("un plan payé reste reprenable quand le repo a déjà été nettoyé", () => {
  assert.equal(canRetryPaidWorkspacePlan({
    project_id: "project-clean",
    status: "error",
    error: "repo projet non propre : ancien échec",
    workspace_retry_available: true,
  }), true);
  assert.equal(canRetryPaidWorkspacePlan({
    project_id: "project-clean",
    status: "error",
    error: "repo projet non propre : aucun plan",
    workspace_retry_available: false,
  }), false);
});

test("planReadyText : « plan du conseil prêt » seulement si un plan du conseil existe", () => {
  assert.match(planReadyText(true), /Plan du conseil prêt/);
  assert.match(planReadyText(null), /Plan du conseil prêt/); // ancien serveur : champ absent
  assert.doesNotMatch(planReadyText(false), /Plan du conseil prêt/);
  assert.match(planReadyText(false), /exécution directe/);
});
