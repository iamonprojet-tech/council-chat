import type { EngineRunStatus } from "../engine/store.ts";
import type { ProjectStatus } from "./lifecycle.ts";

const PROJECT_STATUS_BY_ENGINE_STATUS: Readonly<Record<EngineRunStatus, ProjectStatus>> = {
  created: "planning",
  planning: "planning",
  awaiting_plan_approval: "planning",
  executing: "building",
  reviewing: "review",
  delivering: "review",
  done: "review",
  aborted: "cancelled",
  error: "failed",
  interrupted: "failed",
};

/** Projection visible d'une Mission vers la machine d'états Projet. */
export function projectStatusForEngineStatus(status: EngineRunStatus): ProjectStatus {
  return PROJECT_STATUS_BY_ENGINE_STATUS[status];
}
