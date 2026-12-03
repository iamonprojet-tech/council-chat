// Jointure du conducteur de mission avec le reste de Boby : les vraies IA, l'atelier, le projet gardé.
import type { Emit } from "../protocol.ts";
import { openAtelier } from "../atelier.ts";
import { agentNameForModel, recordAgentCall } from "../billing/budget.ts";
import { ConnectorAdmissionError, assertConnectorRequestCurrent, connectorKnownDisconnected, getConnector, getCooldown, getEnabledConnectors, markConnectorInferenceFailure, markConnectorInferenceSuccess, prepareConnectorRequest, setCooldown } from "../connectors/registry.ts";
import { CooldownError, type AskRequest, type Connector } from "../connectors/types.ts";
import { chosenModel } from "../connectors/turn_models.ts";
import { readProject, writeProject } from "../conversation_project.ts";
import { readsAttachmentSafely } from "../conversation_files.ts";
import { canCall, getBreakerState, recordFailure, recordSuccess, releaseProbeInFlight } from "../health/circuit_breaker.ts";
import { missionBuildTurn } from "../orchestrator.ts";
import type { MissionDeps } from "./types.ts";

/** Codex refuse tout appel sans outils hors de l'espace de travail cloisonné (connectors/codex-cli.ts). */
const REFUS_SANS_OUTILS = /sans outils/i;
const COPIE_JETABLE = "Tu travailles dans une copie jetable : projet/ contient le travail à relire ; ne modifie rien.";

async function lire(c: Connector, req: AskRequest): Promise<string> {
  const handle = await c.sendMessage(req);
  let text = "";
  for await (const chunk of c.fetchReply(handle)) {
    if (req.signal?.aborted) break;
    if (chunk.delta) text += chunk.delta;
  }
  return text.trim();
}

/** Même règle que l'orchestrateur pour tout contenu non fiable : une IA qui garde ses outils ou cherche sur le web ne lit le projet que dans un atelier cloisonné. */
export const peutLireLeProjet = (c: Pick<Connector, "id" | "kind" | "supportsAtelier">): boolean => c.supportsAtelier === true || readsAttachmentSafely(c);

/** Appel texte sans message dans la discussion (plan, relecture) : sans outils, ou, si l'IA l'exige, dans une copie jetable du projet. */
export function askTextFor(conversationId: string): MissionDeps["askText"] {
  return async (input) => {
    const c = getConnector(input.connectorId);
    if (c && !peutLireLeProjet(c)) return { status: "error", text: "" }; // jamais le projet (contenu non fiable) à une IA aux outils ouverts
    if (c && getCooldown(c.id) > 0) return { status: "cooldown", text: "" };
    const prepared = c ? await prepareConnectorRequest(c, input.signal).catch(() => null) : null;
    if (!prepared) return { status: "error", text: "" };
    if (!canCall(prepared.id)) return { status: "cooldown", text: "" }; // disjoncteur ouvert en cours de mission : on n'appelle plus
    const req: AskRequest = { prompt: input.prompt, system: input.system, history: [], signal: input.signal, model: chosenModel(prepared.id), noTools: true };
    try {
      let text: string;
      try { text = await lire(prepared, req); }
      catch (err) {
        if (!prepared.supportsAtelier || !REFUS_SANS_OUTILS.test(err instanceof Error ? err.message : "")) throw err;
        // Jamais de saveProject ni de collect : rien de ce que l'IA fait ici n'est gardé ni livré ; l'espace est vidé et refait à l'ouverture suivante.
        const atelier = await openAtelier(conversationId);
        try { text = await lire(prepared, { ...req, atelierPath: atelier.path, system: `${req.system}\n${COPIE_JETABLE}` }); }
        finally { atelier.release(); }
      }
      if (input.signal.aborted) { releaseProbeInFlight(prepared.id); return { status: "aborted", text }; }
      if (!text) throw new Error("empty inference response");
      assertConnectorRequestCurrent(prepared);
      markConnectorInferenceSuccess(prepared);
      recordSuccess(prepared.id);
      recordAgentCall(agentNameForModel(prepared.id), "chat"); // sans outils, aucun pont ne compte le coût
      return { status: "done", text };
    } catch (err) {
      if (input.signal.aborted) { releaseProbeInFlight(prepared.id); return { status: "aborted", text: "" }; }
      if (err instanceof CooldownError) {
        markConnectorInferenceFailure(prepared, err);
        setCooldown(err.connectorId, err.cooldownUntil);
        releaseProbeInFlight(prepared.id);
        return { status: "cooldown", text: err.message };
      }
      if (err instanceof ConnectorAdmissionError) releaseProbeInFlight(prepared.id);
      else { recordFailure(prepared.id, err); markConnectorInferenceFailure(prepared, err); }
      return { status: "error", text: err instanceof Error ? err.message : String(err) };
    }
  };
}

/** IA que la mission peut employer : activées, visibles, ni en pause ni coupées par le disjoncteur, pas déconnectées. */
const enPause = (c: Connector): boolean => getCooldown(c.id) > 0 || getBreakerState(c.id).state !== "closed";
function disponibles(): Connector[] {
  return getEnabledConnectors().filter((c) => !enPause(c) && !connectorKnownDisconnected(c.id));
}

/** Aucune IA n'est disponible, mais l'une de celles qui savent construire n'est qu'en pause : il suffit d'attendre. */
export function ilSuffitDAttendre(id?: string): boolean {
  return getEnabledConnectors().some((c) => (!id || c.id === id) && c.supportsAtelier === true && enPause(c) && !connectorKnownDisconnected(c.id));
}

/** Une IA qui construit est en pause pour limite d'utilisation (et non pour une simple panne). */
export function limiteAtteinte(id?: string): boolean {
  return getEnabledConnectors().some((c) => (!id || c.id === id) && c.supportsAtelier === true && getCooldown(c.id) > 0 && !connectorKnownDisconnected(c.id));
}

export function missionDeps(emit: Emit, conversationId: string): MissionDeps {
  return {
    buildTurn: (input) => missionBuildTurn({ ...input, conversationId }, emit),
    askText: askTextFor(conversationId),
    readProject,
    writeProject,
    participants: () => disponibles().filter(peutLireLeProjet).map((c) => ({ id: c.id, name: c.displayName, supportsAtelier: c.supportsAtelier === true })),
    publish: (mission) => emit({ type: "mission.updated", mission }),
    now: () => new Date(),
  };
}
