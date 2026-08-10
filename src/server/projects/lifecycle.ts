// PR-B v0.96 — Project lifecycle : launch, status, resume.

import { randomUUID } from "node:crypto";
import {
  createProject,
  getProject,
  updateProject,
  linkProjectWorkflow,
  getProjectWorkflows,
  listActiveProjects,
  listProjects,
  type Project,
} from "../db.ts";
import { createWorkflow, getWorkflow, updateWorkflow } from "../workflows/store.ts";
import { execute } from "../workflows/executor.ts";
import type { WorkflowRow, WorkflowStepSpec } from "../workflows/types.ts";
import { getTemplate, type ProjectTemplate } from "./templates.ts";
import { getEntry, listAll } from "../mcp/gateway/tools_registry.ts";
import { log } from "../logger.ts";

export type ProjectStatus = "idle" | "planning" | "building" | "review" | "deployed" | "failed";

export interface LaunchProjectInput {
  user_id: string;
  template_id: string;
  name: string;
  inputs: Record<string, unknown>;
}

export interface LaunchProjectResult {
  ok: boolean;
  project?: Project;
  workflow?: WorkflowRow;
  error?: string;
}

function validateTools(dag: WorkflowStepSpec[]): { ok: true } | { ok: false; error: string } {
  const missing: string[] = [];
  for (const s of dag) {
    if (!getEntry(s.tool_id)) {
      missing.push(s.tool_id);
    }
  }
  if (missing.length > 0) {
    return { ok: false, error: `tool_ids manquants dans le registry : ${missing.join(", ")}` };
  }
  return { ok: true };
}

export function launchProject(input: LaunchProjectInput): LaunchProjectResult {
  const template = getTemplate(input.template_id);
  if (!template) {
    return { ok: false, error: `template_id inconnu : ${input.template_id}` };
  }

  // 1. Génère le DAG
  let dag: WorkflowStepSpec[];
  try {
    dag = template.generate_workflow(input.inputs);
  } catch (err) {
    return { ok: false, error: `generate_workflow a échoué : ${(err as Error).message}` };
  }

  // Validation registry
  const registryCheck = validateTools(dag);
  if (!registryCheck.ok) {
    return { ok: false, error: registryCheck.error };
  }

  // 2. Crée le projet
  const project = createProject(input.name, null, undefined, undefined, undefined);
  updateProject(project.id, {
    status: "planning",
    template_id: input.template_id,
    env_scope_json: JSON.stringify({ NODE_ENV: "production" }),
    secrets_scope_json: JSON.stringify({}),
    acceptance_criteria_json: JSON.stringify(["workflow terminé"]),
  });

  // 3. Crée le workflow + lien
  const wf = createWorkflow({
    user_id: input.user_id,
    title: `${template.name} — ${input.name}`,
    goal: JSON.stringify(input.inputs),
    dag,
    initial_status: "planned",
  });
  linkProjectWorkflow(project.id, wf.id, 0);

  // 4. Passe en building
  updateProject(project.id, { status: "building", last_workflow_id: wf.id });

  // 5. Fire-and-forget execution
  execute(wf.id)
    .then((res) => {
      const nextStatus: ProjectStatus = res.ok ? "deployed" : "failed";
      updateProject(project.id, { status: nextStatus });
      if (!res.ok) {
        log("error", { msg: `workflow ${wf.id} failed for project ${project.id}`, error: res.error });
      }
    })
    .catch((err) => {
      updateProject(project.id, { status: "failed" });
      log("error", { msg: `workflow ${wf.id} threw for project ${project.id}`, error: String(err) });
    });

  return { ok: true, project: getProject(project.id)!, workflow: wf };
}

export interface ProjectStatusResult {
  project: Project;
  last_workflow: WorkflowRow | null;
  steps_progress: { total: number; done: number; failed: number };
}

export function getProjectStatus(project_id: string): ProjectStatusResult | null {
  const project = getProject(project_id);
  if (!project) return null;

  const lastWorkflow = project.last_workflow_id ? getWorkflow(project.last_workflow_id) : null;
  let steps_progress = { total: 0, done: 0, failed: 0 };
  if (lastWorkflow) {
    const steps = lastWorkflow.dag;
    steps_progress.total = steps.length;
    // On n'a pas de compteur rapide dans WorkflowRow ; on se base sur le status du workflow.
    if (lastWorkflow.status === "done") {
      steps_progress.done = steps.length;
    } else if (lastWorkflow.status === "failed") {
      steps_progress.failed = 1; // approximation
    }
  }
  return { project, last_workflow: lastWorkflow, steps_progress };
}

export function resumeProject(project_id: string): LaunchProjectResult {
  const project = getProject(project_id);
  if (!project) {
    return { ok: false, error: "projet introuvable" };
  }
  if (!project.last_workflow_id) {
    return { ok: false, error: "aucun workflow à reprendre" };
  }
  const wf = getWorkflow(project.last_workflow_id);
  if (!wf) {
    // La référence pointait dans le vide et n'était jamais nettoyée : le
    // projet restait DÉFINITIVEMENT non reprenable, chaque clic sur
    // « Reprendre » renvoyant le même 400 sans issue. On purge la référence
    // morte pour rendre le projet relançable, et on dit quoi faire.
    updateProject(project.id, { last_workflow_id: null, status: "failed" });
    return {
      ok: false,
      error:
        "le workflow de ce projet n'existe plus (référence orpheline, désormais purgée) : " +
        "il n'y a rien à reprendre, relance le projet.",
    };
  }
  if (wf.status === "done" || wf.status === "cancelled") {
    return { ok: false, error: `workflow déjà ${wf.status}` };
  }

  updateProject(project.id, { status: "building" });

  execute(wf.id)
    .then((res) => {
      const nextStatus: ProjectStatus = res.ok ? "deployed" : "failed";
      updateProject(project.id, { status: nextStatus });
      if (!res.ok) {
        log("error", { msg: `resume workflow ${wf.id} failed for project ${project.id}`, error: res.error });
      }
    })
    .catch((err) => {
      updateProject(project.id, { status: "failed" });
      log("error", { msg: `resume workflow ${wf.id} threw for project ${project.id}`, error: String(err) });
    });

  return { ok: true, project: getProject(project.id)!, workflow: wf };
}

/**
 * Au boot : purge les références de workflow orphelines sur TOUS les projets.
 *
 * `reconcileProjectsAtBoot` ne parcourt que les projets building/review. Un
 * projet déjà tombé en `failed` avec une référence morte n'était donc jamais
 * réconcilié : sa reprise restait cassée pour toujours. On balaie ici la table
 * entière, archivés compris.
 *
 * Renvoie les ids nettoyés (traçabilité au démarrage).
 */
export function purgeDanglingWorkflowRefs(): string[] {
  const purged: string[] = [];
  for (const p of listProjects(true)) {
    if (!p.last_workflow_id) continue;
    if (getWorkflow(p.last_workflow_id)) continue;
    updateProject(p.id, { last_workflow_id: null });
    purged.push(p.id);
  }
  if (purged.length > 0) {
    log("event", {
      msg: `références de workflow orphelines purgées sur ${purged.length} projet(s)`,
      projects: purged,
    });
  }
  return purged;
}

/** Au boot : réconcilie les projets building/review avec le statut réel de leur workflow. */
export function reconcileProjectsAtBoot(): void {
  purgeDanglingWorkflowRefs();
  const active = listActiveProjects();
  for (const p of active) {
    if (!p.last_workflow_id) {
      updateProject(p.id, { status: "failed" });
      continue;
    }
    const wf = getWorkflow(p.last_workflow_id);
    if (!wf) {
      // Purger la référence morte en même temps que le statut : la laisser en
      // place condamnait « Reprendre » à un 400 perpétuel.
      updateProject(p.id, { status: "failed", last_workflow_id: null });
      continue;
    }
    if (wf.status === "done") {
      updateProject(p.id, { status: "deployed" });
    } else if (wf.status === "failed" || wf.status === "cancelled") {
      updateProject(p.id, { status: "failed" });
    }
    // Si running / paused / planned : on laisse en building/review (pas de double-exec).
  }
}
