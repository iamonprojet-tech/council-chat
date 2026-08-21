// PR-B v0.89.0 — Planner LLM (décompose un goal en DAG de steps).
//
// Stratégie :
//   1. Connector Claude Opus 4.7 (déjà branché via registry) → décompose
//   2. Fallback heuristique deterministe si LLM indispo (env mock)
//
// Output : DAG JSON array de WorkflowStepSpec.

import { getEntry, searchEntries } from "../mcp/gateway/tools_registry.ts";
import type { WorkflowStepSpec, PlanInput } from "./types.ts";
import { appendAudit } from "./audit_log.ts";
import { randomUUID } from "node:crypto";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";

const DESTRUCTIVE_KEYWORDS = [
  "delete",
  "drop",
  "format",
  "purge",
  "rm ",
  "remove",
  "truncate",
  "force",
];

const MONETARY_THRESHOLD_USD = 5;

export class WorkflowPlanningUnavailableError extends Error {
  readonly toolIds: string[];

  constructor(toolIds: string[]) {
    super(
      toolIds.length > 0
        ? `outil(s) non disponible(s) : ${toolIds.join(", ")}`
        : "aucun outil READY ne permet de planifier cette demande",
    );
    this.name = "WorkflowPlanningUnavailableError";
    this.toolIds = toolIds;
  }
}

function requireReadyTools(toolIds: string[]): void {
  const unavailable = toolIds.filter((toolId) => {
    const entry = getEntry(toolId);
    return !entry || !isToolSelectableForAgents(entry);
  });
  if (unavailable.length > 0) throw new WorkflowPlanningUnavailableError(unavailable);
}

function isDestructive(tool_id: string, args: Record<string, unknown>): boolean {
  const blob = `${tool_id} ${JSON.stringify(args)}`.toLowerCase();
  return DESTRUCTIVE_KEYWORDS.some((k) => blob.includes(k));
}

function hasMonetaryRisk(tool_id: string, args: Record<string, unknown>): boolean {
  const entry = getEntry(tool_id);
  if (!entry) return false;
  if (entry.capabilities.includes("monetary")) {
    const amount =
      Number((args as { amount?: number }).amount ?? 0) ||
      Number((args as { cost?: number }).cost ?? 0) ||
      Number((args as { budget?: number }).budget ?? 0);
    if (amount > MONETARY_THRESHOLD_USD) return true;
  }
  return false;
}

function markConfirms(steps: Omit<WorkflowStepSpec, "requires_confirm">[]): WorkflowStepSpec[] {
  return steps.map((s) => ({
    ...s,
    requires_confirm:
      isDestructive(s.tool_id, s.args) || hasMonetaryRisk(s.tool_id, s.args),
  }));
}

/**
 * Heuristique deterministe : utilisé en test_mode ou si OPENROUTER_API_KEY absente.
 * Détecte des patterns de goal connus et compose un DAG.
 *
 * "trouve N articles sur X et envoie résumé à Slack" → search → summarize → slack
 * "envoie un message Telegram disant ..."           → telegram.send_message
 * "génère une image de ..."                          → media.fal.flux-2
 * default                                            → search "X" (single step)
 */
function heuristicPlan(goal: string): WorkflowStepSpec[] {
  const g = goal.toLowerCase();
  // Pattern : search + slack (PR-PROJECTS v0.96 : retrait du step "summarize"
  // qui référençait un tool fantôme boby_local.summarize n'existant pas dans
  // le registry — Codex audit pointait que ASI01 protégeait l'intention pas
  // l'exécution, donc un step inexistant générait une erreur de discovery au
  // runtime au lieu d'être détecté à la création. La planification suggère
  // maintenant un workflow simple search→post ; la synthèse texte peut être
  // proposée par un LLM cloud (Claude/Codex/Gemini) dans une étape suivante.
  if (/(trouve|find|search).*(article|article|news|articles).*(slack|envoie|send)/.test(g)) {
    requireReadyTools(["tavily.search", "slack.post_message"]);
    const topic = goal.replace(/.*sur\s+/, "").replace(/\s+et\s+.*$/, "").trim();
    return markConfirms([
      {
        index: 0,
        tool_id: "tavily.search",
        args: { query: topic, max_results: 5 },
        depends_on: [],
        description: `Web search : ${topic}`,
      },
      {
        index: 1,
        tool_id: "slack.post_message",
        args: { channel: "#general", text_from_step: 0 },
        depends_on: [0],
        description: "Post résultats sur Slack #general",
      },
    ]);
  }

  // Pattern : Telegram send
  if (/(envoie|send).*(telegram|tg)/.test(g)) {
    requireReadyTools(["telegram.send_message"]);
    return markConfirms([
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: { text: goal },
        depends_on: [],
        description: "Envoi Telegram",
      },
    ]);
  }

  // Pattern : génère image
  if (/(génère|generate|crée|create).*(image|photo|illustration)/.test(g)) {
    requireReadyTools(["media.fal.flux-2"]);
    return markConfirms([
      {
        index: 0,
        tool_id: "media.fal.flux-2",
        args: { prompt: goal },
        depends_on: [],
        description: "Génération image via Flux 2",
      },
    ]);
  }

  // Default : search
  const supportedSearchTools = new Set(["tavily.search", "perplexity.search"]);
  const scored = searchEntries({
    query: goal,
    category: "search",
    install_status: "ready",
    max_risk: "medium",
  }).filter(({ entry }) =>
    supportedSearchTools.has(entry.tool_id) && isToolSelectableForAgents(entry)
  );
  if (scored.length > 0) {
    return markConfirms([
      {
        index: 0,
        tool_id: scored[0].entry.tool_id,
        args: { query: goal },
        depends_on: [],
        description: `Single-step fallback: ${scored[0].entry.description}`,
      },
    ]);
  }
  throw new WorkflowPlanningUnavailableError([]);
}

export interface PlanResult {
  workflow_id: string;
  title: string;
  goal: string;
  dag: WorkflowStepSpec[];
  used_llm: boolean;
}

/**
 * Plan le goal. Pour la nuit : heuristique pure (deterministe, $0). Le
 * branchement Claude Opus 4.7 via connector se fera en PR-B.1 (cost ≤$5).
 */
export async function planGoal(input: PlanInput): Promise<PlanResult> {
  const workflow_id = randomUUID();
  const title = input.goal.length > 60 ? input.goal.slice(0, 57) + "…" : input.goal;
  const dag = heuristicPlan(input.goal);
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "plan",
    payload: {
      user_id: input.user_id,
      goal: input.goal,
      step_count: dag.length,
      requires_confirm_count: dag.filter((s) => s.requires_confirm).length,
      test_mode: input.test_mode ?? false,
      used_llm: false,
    },
  });
  return { workflow_id, title, goal: input.goal, dag, used_llm: false };
}
