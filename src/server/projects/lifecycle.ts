// PR-B v0.96 — Project lifecycle : launch, status, resume.

import { prepareStaticProject, projectDescription } from "./static_project.ts";
import { randomUUID } from "node:crypto";
import {
  db,
  createProject,
  getProject,
  updateProject,
  linkProjectWorkflow,
  getProjectWorkflows,
  listProjects,
  type Project,
} from "../db.ts";
import { createWorkflow, getWorkflow, updateWorkflow } from "../workflows/store.ts";
import { execute } from "../workflows/executor.ts";
import type { WorkflowRow, WorkflowStepSpec } from "../workflows/types.ts";
import { getTemplate, type ProjectTemplate } from "./templates.ts";
import { getEntry, listAll } from "../mcp/gateway/tools_registry.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";
import { log } from "../logger.ts";
import {
  nextAvailableSlug,
  provisionProjectWorkspace,
  slugify as slugifyProject,
} from "./workspace.ts";
import { getOrCreateFilesystemAdapter } from "../mcp/gateway/state.ts";
import { getEngineRunLog, getLatestEngineRunForProject } from "../engine/store.ts";
import { projectCost, type CostKind } from "../billing/task_cost.ts";

export type ProjectStatus = "idle" | "planning" | "building" | "review" | "deployed" | "completed" | "failed" | "cancelled";

type WorkflowExecutionSummary = {
  ok: boolean;
  workflow: Pick<WorkflowRow, "status">;
  needs_human?: { confirm_id: string; step_index: number; reason: string };
  error?: string;
};

/**
 * Traduit l'état réel du workflow en état projet. Une pause de checkpoint est
 * un état normal sous contrôle humain, jamais une panne.
 */
export function projectStatusForWorkflowResult(result: WorkflowExecutionSummary): ProjectStatus {
  // `execute()` peut répondre ok=true avec status=running lors d'un second
  // appel concurrent (no-op). Un workflow terminé ne prouve pas un déploiement.
  if (result.workflow.status === "done") return "completed";
  if (
    result.needs_human ||
    result.workflow.status === "paused" ||
    result.workflow.status === "planned" ||
    result.workflow.status === "running" ||
    result.workflow.status === "pending_approval"
  ) {
    return "building";
  }
  if (result.workflow.status === "cancelled" || result.workflow.status === "expired") return "cancelled";
  return "failed";
}

/** Maintient les cartes Projet alignées après une décision prise dans l'UI workflow. */
export function syncLinkedProjectsForWorkflow(workflow: WorkflowRow): void {
  const status = projectStatusForWorkflowResult({
    ok: workflow.status === "done",
    workflow,
  });
  const links = db
    .prepare("SELECT project_id FROM project_workflows WHERE workflow_id = ?")
    .all(workflow.id) as unknown as Array<{ project_id: string }>;
  for (const link of links) updateProject(link.project_id, { status });
}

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

function templateRootForDag(dag: WorkflowStepSpec[]): string | undefined {
  const roots = [
    ...new Set(
      dag
        .filter((step) => step.tool_id === "filesystem.create_directory")
        .map((step) => step.args.path)
        .filter(
          (path): path is string =>
            typeof path === "string" && path.length > 0 && !path.includes("/"),
        ),
    ),
  ];
  if (roots.length > 1) {
    throw new Error(`racine de template ambiguë : ${roots.join(", ")}`);
  }
  return roots[0];
}

/**
 * Les templates historiques construisent leurs chemins depuis un dossier
 * relatif (ex. `demo/src/a.ts`). Le lifecycle provisionne désormais un vrai
 * repo isolé et rebascule toutes les écritures dans ce repo unique.
 */
export function rebaseProjectDag(
  dag: WorkflowStepSpec[],
  repoPath: string,
): WorkflowStepSpec[] {
  const templateRoot = templateRootForDag(dag);

  const rebaseFsPath = (value: unknown): unknown => {
    if (typeof value !== "string" || !templateRoot) return value;
    if (value === templateRoot) return ".";
    return value.startsWith(`${templateRoot}/`) ? value.slice(templateRoot.length + 1) : value;
  };

  return dag.map((spec) => {
    const args = { ...spec.args };
    if (spec.tool_id.startsWith("filesystem.")) args.path = rebaseFsPath(args.path);
    if (typeof args.cwd === "string") args.cwd = repoPath;
    return { ...spec, args };
  });
}

function validateTools(dag: WorkflowStepSpec[]): { ok: true } | { ok: false; error: string } {
  const missing: string[] = [];
  const unavailable: string[] = [];
  for (const s of dag) {
    const entry = getEntry(s.tool_id);
    if (!entry) {
      missing.push(s.tool_id);
    } else if (!isToolSelectableForAgents(entry)) {
      unavailable.push(`${s.tool_id} (${entry.install_status})`);
    }
  }
  if (missing.length > 0) {
    return { ok: false, error: `tool_ids manquants dans le registry : ${missing.join(", ")}` };
  }
  if (unavailable.length > 0) {
    return { ok: false, error: `tool_ids non READY : ${unavailable.join(", ")}` };
  }
  return { ok: true };
}

export async function launchProject(input: LaunchProjectInput): Promise<LaunchProjectResult> {
  const template = getTemplate(input.template_id);
  if (!template) {
    return { ok: false, error: `template_id inconnu : ${input.template_id}` };
  }

  if (template.id === "web-vitrine") return prepareStaticProject(input);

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

  // Refuse avant tout provisionnement les templates qui tentent d'écrire
  // dans plusieurs racines concurrentes.
  try {
    templateRootForDag(dag);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }

  // 2. Provisionne un vrai repo isolé et lie le filesystem du workflow à ce
  // seul repo. npm/git/gh reçoivent le même cwd canonique.
  const slug = nextAvailableSlug(slugifyProject(input.name));
  let repoPath: string;
  try {
    repoPath = await provisionProjectWorkspace(slug);
  } catch (err) {
    return { ok: false, error: `provisionnement du repo projet impossible : ${(err as Error).message}` };
  }
  const workflowId = randomUUID();
  dag = rebaseProjectDag(dag, repoPath);
  getOrCreateFilesystemAdapter(`workflow:${workflowId}`, [repoPath]);

  const project = createProject(input.name, repoPath, undefined, slug, repoPath);
  updateProject(project.id, {
    status: "planning",
    template_id: input.template_id,
    env_scope_json: JSON.stringify({ NODE_ENV: "production" }),
    secrets_scope_json: JSON.stringify({}),
    acceptance_criteria_json: JSON.stringify(["workflow terminé"]),
  });

  // 3. Crée le workflow + lien
  const wf = createWorkflow({
    id: workflowId,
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
      const nextStatus = projectStatusForWorkflowResult(res);
      updateProject(project.id, { status: nextStatus });
      if (!res.ok && !res.needs_human) {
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
  /** Texte de présentation saisi à la création d'un site vitrine (null pour les autres projets). */
  description: string | null;
  last_workflow: WorkflowRow | null;
  latest_mission: {
    id: string;
    status: string;
    phase: string | null;
    error: string | null;
    updated_at: string;
    log: string | null;
    log_truncated: boolean;
  } | null;
  steps_progress: { total: number; done: number; failed: number };
  /** Coûts mesurés des missions et workflows du projet ; null = rien de mesuré. */
  spent_usd: number | null;
  spent_kind: CostKind | null;
}

export function getProjectStatus(project_id: string, user_id: string): ProjectStatusResult | null {
  const project = getProject(project_id);
  if (!project) return null;

  const lastWorkflow = project.last_workflow_id ? getWorkflow(project.last_workflow_id) : null;
  const latestEngineRun = getLatestEngineRunForProject(project_id, user_id);
  const missionLog = latestEngineRun ? getEngineRunLog(latestEngineRun.id) : null;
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
  const latest_mission = latestEngineRun
    ? {
        id: latestEngineRun.id,
        status: latestEngineRun.status,
        phase: latestEngineRun.phase,
        error: latestEngineRun.error,
        updated_at: latestEngineRun.updated_at,
        log: missionLog?.log ?? null,
        log_truncated: missionLog?.truncated ?? false,
      }
    : null;
  const spent = projectCost(project_id, user_id);
  return { project, description: project.template_id === "web-vitrine" ? projectDescription(project.repo_path) : null, last_workflow: lastWorkflow, latest_mission, steps_progress, spent_usd: spent.cost_usd, spent_kind: spent.cost_kind };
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
  // `failed` inclut désormais les workflows clos par la réconciliation de boot
  // (interrompus par un redémarrage). execute() les refuse — « workflow already
  // failed » —, mais il est appelé sans await juste en dessous : sans ce refus
  // en amont, la route répondrait « repris » puis basculerait le projet en échec
  // de façon asynchrone. On refuse franchement, en disant quoi faire.
  if (wf.status === "failed") {
    return {
      ok: false,
      error:
        `workflow déjà failed${wf.error ? ` (${wf.error})` : ""} : ` +
        "un workflow échoué n'est pas rejouable, relance le projet.",
    };
  }

  updateProject(project.id, { status: "building" });

  execute(wf.id)
    .then((res) => {
      const nextStatus = projectStatusForWorkflowResult(res);
      updateProject(project.id, { status: nextStatus });
      if (!res.ok && !res.needs_human) {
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

/** Au boot : réconcilie tous les projets liés avec le statut réel de leur workflow. */
export function reconcileProjectsAtBoot(): void {
  purgeDanglingWorkflowRefs();
  for (const p of listProjects(false)) {
    if (!p.last_workflow_id) {
      if (p.status === "building" || p.status === "review" || (p.template_id === "web-vitrine" && p.status === "planning")) {
        updateProject(p.id, { status: "failed" });
      }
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
      updateProject(p.id, { status: "completed" });
    } else if (wf.status === "failed") {
      updateProject(p.id, { status: "failed" });
    } else if (wf.status === "cancelled" || wf.status === "expired") {
      updateProject(p.id, { status: "cancelled" });
    }
    // Si running / paused / planned : on laisse en building/review (pas de double-exec).
  }
}
