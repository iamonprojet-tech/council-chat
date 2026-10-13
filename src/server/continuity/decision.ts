import { db } from "../db.ts";
import { createPendingConfirm, type PendingConfirm } from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, type JsonValue } from "./canonical.ts";

export const CONTEXT_DECISION_TOOL_ID = "continuity.context.decision";

export function requestContextDecision(input: {
  mission_id: string;
  project_id: string;
  category: "active_decision" | "required_file" | "permission" | "budget_state" | "next_safe_action";
  data: JsonValue;
  user_id: string;
}): PendingConfirm {
  const mission = db.prepare("SELECT project_id FROM engine_runs WHERE id=?").get(input.mission_id) as
    | { project_id: string | null }
    | undefined;
  if (!mission || mission.project_id !== input.project_id) throw new Error("décision de contexte: mission/projet invalide");
  if (typeof input.user_id !== "string" || input.user_id.trim() === "") throw new Error("décision de contexte: user_id requis");
  const data = JSON.parse(canonicalJson(input.data)) as JsonValue;
  return createPendingConfirm({
    user_id: input.user_id.trim(),
    tool_id: CONTEXT_DECISION_TOOL_ID,
    args: {
      mission_id: input.mission_id,
      project_id: input.project_id,
      category: input.category,
      data,
    },
    risk_level: "medium",
    reason: `Décision de contexte ${input.category} pour ${input.mission_id}`,
  });
}
