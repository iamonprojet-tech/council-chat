// Jointure du conducteur de mission avec le reste de Boby : les vraies IA, l'atelier, le projet gardé.
import type { Emit } from "../protocol.ts";
import { getConnector, getCooldown, isEnabled, listConnectors, prepareConnectorRequest } from "../connectors/registry.ts";
import { chosenModel } from "../connectors/turn_models.ts";
import { readProject, writeProject } from "../conversation_project.ts";
import { missionBuildTurn } from "../orchestrator.ts";
import type { MissionDeps } from "./types.ts";

/** Appel texte sans atelier et sans message dans la discussion (plan, relecture), sans outils. */
async function askText(input: { connectorId: string; prompt: string; system: string; signal: AbortSignal }): Promise<{ status: "done" | "error" | "cooldown" | "aborted"; text: string }> {
  const c = getConnector(input.connectorId);
  if (c && getCooldown(c.id) > 0) return { status: "cooldown", text: "" };
  const prepared = c && isEnabled(c) ? await prepareConnectorRequest(c, input.signal).catch(() => null) : null;
  if (!prepared) return { status: "error", text: "" };
  try {
    const handle = await prepared.sendMessage({ prompt: input.prompt, system: input.system, history: [], signal: input.signal, model: chosenModel(prepared.id), noTools: true });
    let text = "";
    for await (const chunk of prepared.fetchReply(handle)) {
      if (input.signal.aborted) break;
      if (chunk.delta) text += chunk.delta;
    }
    if (input.signal.aborted) return { status: "aborted", text };
    return { status: text.trim() ? "done" : "error", text: text.trim() };
  } catch (err) {
    return { status: input.signal.aborted ? "aborted" : getCooldown(prepared.id) > 0 ? "cooldown" : "error", text: err instanceof Error ? err.message : String(err) };
  }
}

export function missionDeps(emit: Emit, conversationId: string): MissionDeps {
  return {
    buildTurn: (input) => missionBuildTurn({ ...input, conversationId }, emit),
    askText,
    readProject,
    writeProject,
    participants: () => listConnectors().filter(isEnabled).map((c) => ({ id: c.id, name: c.displayName, supportsAtelier: c.supportsAtelier === true })),
    publish: (mission) => emit({ type: "mission.updated", mission }),
    now: () => new Date(),
  };
}
