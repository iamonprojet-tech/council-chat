// P1 v1 (frontier) — Glue orchestrateur ↔ boucle agentique.
//
// Quand `agentic.loop.enabled` est ON, le mode `agentique` route ici.
// On crée UN message assistant, on streame
// la progression (1 ligne par appel d'outil observé) puis le texte final.
//
// Injectable (driver + dispatch) → testable sans réseau.

import type { Emit } from "../protocol.ts";
import type { MsgStatus } from "../db.ts";
import { insertMessage, updateMessage } from "../db.ts";
import { runAgenticLoop, type AgenticResult, type AgenticToolEvent, type LoopDispatchFn } from "./loop.ts";
import type { ToolDriver } from "./driver.ts";
import { createRun } from "./store.ts";
import { enableAgenticToolServers } from "./enable_servers.ts";
import { dbRecorder } from "./run_recorder.ts";
import { log } from "../logger.ts";

export interface AgenticDirectInput {
  conversationId: string;
  text: string;
  user_id?: string;
  signal?: AbortSignal;
  system?: string;
  history?: Array<{ role: string; content: string }>;
}

export interface AgenticDirectDeps {
  driver: ToolDriver;
  dispatch?: LoopDispatchFn;
  maxIterations?: number;
}

/** Une ligne par outil appelé pendant un passage de la boucle. */
function toolLine(e: AgenticToolEvent): string {
  const verdict = e.blocked_by_safety ? "🛡️ bloqué (ASI01)" : e.ok ? "✓" : e.error === "needs_confirm" ? "⏸️ attend votre accord" : `✗ ${(e.error ?? "").slice(0, 120)}`;
  return `\n🔧 ${e.tool_id ?? e.fn_name} ${verdict}`;
}

/** Fin d'un passage de la boucle, dite en clair : commune au premier passage et à la reprise après accord. */
export function agenticOutcome(result: AgenticResult): { text: string; status: MsgStatus } {
  switch (result.status) {
    case "done":
      return { text: result.final_text ?? "(aucune réponse)", status: "done" };
    case "needs_confirm":
      return {
        text: `⏸️ J'ai besoin de votre accord pour utiliser l'outil \`${result.needs_confirm?.tool_id}\`. ` +
          "Ouvrez « À valider » pour approuver ou refuser : je reprends tout seul ensuite.",
        status: "done",
      };
    case "aborted":
      return { text: "⏹️ Interrompu.", status: "done" };
    case "max_iterations":
      return { text: "⚠️ J'ai atteint ma limite d'étapes sans arriver à une conclusion.", status: "done" };
    default:
      return { text: `⚠️ La tâche s'est arrêtée sur une erreur : ${result.error ?? "inconnue"}`, status: "error" };
  }
}

/**
 * Reprise après un accord donné dans « À valider » : cette route n'a aucun flux vers la
 * discussion, donc le résultat y est écrit comme un nouveau message. Sans cela, le travail se
 * terminait mais la discussion restait sur « en attente d'approbation ».
 */
export function recordAgenticResume(conversationId: string, model: string, result: AgenticResult): void {
  const tools = result.tool_events.map(toolLine).join("");
  const outcome = agenticOutcome(result);
  insertMessage({
    conversation_id: conversationId,
    role: "assistant",
    author_id: "agent",
    author_name: `Agent (${model})`,
    tier: 1,
    round: 0,
    content: `${tools}${tools ? "\n\n" : ""}${outcome.text}`.trim(),
    status: outcome.status,
  });
}

/**
 * Exécute un tour `direct` via la boucle agentique et persiste/streame le
 * résultat sous forme d'un message assistant unique. Ne throw jamais : toute
 * issue (done / needs_confirm / aborted / max_iterations / error) est rendue
 * lisible dans la bulle.
 */
export async function runAgenticDirectTurn(
  input: AgenticDirectInput,
  emit: Emit,
  deps: AgenticDirectDeps,
): Promise<void> {
  const user_id = input.user_id ?? "bibi";
  const msg = insertMessage({
    conversation_id: input.conversationId,
    role: "assistant",
    author_id: "agent",
    author_name: `Agent (${deps.driver.model})`,
    tier: 1,
    round: 0,
    content: "",
    status: "streaming",
  });
  emit({ type: "message.created", message: msg });

  // L1.3 — persiste le run (trace cockpit + reprise après approbation).
  const run = createRun({
    user_id,
    conversation_id: input.conversationId,
    goal: input.text,
    model: deps.driver.model,
    driver_identity: deps.driver.identity,
  });

  // Le gate de sécurité gateway exige que le serveur soit activé POUR LA
  // CONVERSATION. `/api/agentic/run` le faisait, pas ce chemin-ci : lancée
  // depuis le chat, la boucle voyait tous ses outils refusés
  // (« server not enabled for conversation ») et brûlait ses itérations
  // jusqu'au plafond — audit UI 2026-08-10, P1 #12.
  //
  // Mêmes bornes que la route dédiée : scopes de LECTURE uniquement,
  // serveurs exec/navigateur jamais auto-activés. En dry-run (dispatch
  // mocké) rien n'est activé, aucun outil réel n'est joint.
  if (!deps.dispatch) enableAgenticToolServers(input.conversationId);

  let content = "";
  const pushLine = (line: string): void => {
    content += line;
    emit({ type: "message.chunk.batch", messageId: msg.id, delta: line });
  };

  const result = await runAgenticLoop({
    goal: input.text,
    user_id,
    conversation_id: input.conversationId,
    driver: deps.driver,
    dispatch: deps.dispatch,
    maxIterations: deps.maxIterations,
    signal: input.signal,
    context: { system: input.system ?? "", history: input.history ?? [] },
    recorder: dbRecorder(run.id),
    onToolEvent: (e) => pushLine(toolLine(e)),
  });

  const outcome = agenticOutcome(result);
  const status = outcome.status;
  pushLine(`${content ? "\n\n" : ""}${outcome.text}`);

  updateMessage(msg.id, { content, status });
  emit({ type: "message.done", messageId: msg.id, status });
  log("agentic", {
    scope: "direct",
    status: result.status,
    iterations: result.iterations,
    tool_calls: result.tool_events.length,
  });
}
