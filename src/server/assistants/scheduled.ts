// Un assistant qui travaille à heure fixe : la routine lui pose sa demande dans SA conversation
// (créée au premier passage, reprise ensuite), par le même chemin qu'un tour de chat. Le
// résultat est donc lisible dans la discussion, en plus de la livraison de la routine.

import { assertWithinBudget, estimateCallCostUsd, recordAgentCall, type AgentName } from "../billing/budget.ts";
import { createConversation, getConversation, listMessages } from "../db.ts";
import { runTurn } from "../orchestrator.ts";
import { updateRoutine, type Routine, type RoutineAction } from "../routines/store.ts";
import { getAssistant } from "./store.ts";

type AssistantAction = Extract<RoutineAction, { kind: "assistant_prompt" }>;
const BUDGETED: readonly string[] = ["claude", "codex", "gemini", "kimi"] satisfies AgentName[];

export async function runAssistantRoutine(routine: Pick<Routine, "id" | "name">, action: AssistantAction): Promise<{ text: string; usd: number }> {
  const assistant = getAssistant(action.assistantId);
  if (!assistant) throw new Error("assistant supprimé : cet horaire n'a plus personne pour le tenir");

  // Forfait « chat » vérifié puis réservé avant l'appel, comme le council des routines.
  // shortcut: une IA sans tarif connu (Grok…) est comptée au tarif de Claude ; à affiner quand le budget connaîtra ces IA.
  const agent = (BUDGETED.includes(assistant.connector_id) ? assistant.connector_id : "claude") as AgentName;
  const usd = estimateCallCostUsd(agent, "chat");
  assertWithinBudget(usd);
  recordAgentCall(agent, "chat", usd);

  let conv = action.conversationId ? getConversation(action.conversationId) : null;
  if (!conv || conv.assistant_id !== assistant.id || conv.archived_at) {
    conv = createConversation(`${assistant.name} · ${routine.name}`, "direct", null, assistant.id);
    updateRoutine(routine.id, { action: { ...action, conversationId: conv.id } });
  }
  const before = listMessages(conv.id).length;
  await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: action.prompt, participantIds: [assistant.connector_id] }, () => {});
  const reply = listMessages(conv.id).slice(before).filter((m) => m.role === "assistant").at(-1);
  if (!reply || reply.status !== "done" || !reply.content.trim()) {
    throw new Error(`l'assistant « ${assistant.name} » n'a pas répondu${reply?.content ? ` : ${reply.content.slice(0, 200)}` : ""}`);
  }
  return { text: reply.content, usd };
}
