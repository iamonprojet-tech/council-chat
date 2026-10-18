// Le bureau v3 : liens explicites entre IA, ou vers « Vous », tirés des événements temps réel.
// Une enveloppe ne part que sur un lien porté par les données : passage de phase d'une mission
// (IA qui mènent chaque phase, `engine.phase.agents`), tour de débat (`round.start.links`), demande
// d'accord, livraison. Jamais sur deux messages successifs. Une IA inconnue ne reçoit ni n'envoie rien.

import type { LinkKind } from "./bureau_envelope.ts";
import type { AgenticLite, EngineLite, WorkflowLite } from "./bureau_state.ts";
import { lookFor } from "./pixel_avatars.ts";
import type { ServerEvent } from "./types.ts";

export const YOU = "vous";
/** `from` et `to` : identifiants de connecteur, ou `YOU`. */
export interface Link { from: string; to: string; kind: LinkKind }
/** `leads` : IA de la dernière phase connue de chaque mission, et IA annoncées à la création d'un workflow (`wf:<id>`, avant toute relecture) ; `states` : dernier état de chaque run CLI (répété à chaque hook). */
export interface LinkMemory { leads: Record<string, string[]>; states: Record<string, string> }
export const EMPTY_LINKS: LinkMemory = { leads: {}, states: {} };
/** Dernière relecture : IA de chaque run, mission et workflow. */
export interface Known { agentic: AgenticLite[] | null; engine: EngineLite[] | null; workflows: WorkflowLite[] | null }

const SENTENCE: Record<LinkKind, (from: string, to: string) => string> = { relais: (f, t) => `${f} passe le relais à ${t}`, debat: (f, t) => `${f} transmet sa réponse à ${t}`,
  accord: (f) => `${f} vous demande votre accord`, livraison: (f) => `${f} vous livre son travail` };
const WAITING = new Set(["waiting_permission", "waiting_human"]);
/** Statuts d'attente de votre accord (un workflow n'est `paused` que sur une étape à confirmer). */
const ACCORD: Record<string, string[]> = { "agentic.run": ["needs_confirm"], "engine.run": ["awaiting_plan_approval"], "workflow.update": ["pending_approval", "paused"] };
const isStr = (x: unknown): x is string => typeof x === "string" && x !== "";
const pairs = (from: string[], to: string[], kind: LinkKind): Link[] => from.flatMap((f) => to.filter((t) => t !== f).map((t) => ({ from: f, to: t, kind })));
/** Mémoire bornée : au-delà de 200 entrées, on repart de zéro (pire cas : un lien manqué, jamais inventé). */
const put = <T,>(m: Record<string, T>, key: string, v: T): Record<string, T> => ({ ...(Object.keys(m).length >= 200 ? {} : m), [key]: v });

/** Tous les enfants d'une mission, y compris ses auto-corrections, partagent sa conversation dédiée. */
export function drivenRuns(known: Known): Set<string> {
  return new Set([...(known.engine ?? []).flatMap(r => r.agenticRunId ? [r.agenticRunId] : []),
    ...(known.agentic ?? []).filter(r => r.conversationId?.startsWith("engine:")).map(r => r.id)]);
}

/** Applique un événement ; renvoie les liens qu'il porte (souvent aucun). */
export function reduceLinks(m: LinkMemory, e: ServerEvent, known: Known): { memory: LinkMemory; links: Link[] } {
  switch (e.type) {
    case "message.done": {
      const delivery = e.meta?.atelier_delivery as { agent?: unknown; files?: unknown } | undefined;
      const key = `delivery:${e.messageId}`;
      if (e.status !== "done" || !isStr(delivery?.agent) || !Number.isInteger(delivery?.files) || Number(delivery?.files) < 1 || Number(delivery?.files) > 10 || m.states[key]) return { memory: m, links: [] };
      return { memory: { ...m, states: put(m.states, key, "done") }, links: Array.from({ length: Number(delivery.files) }, () => ({ from: delivery.agent as string, to: YOU, kind: "livraison" })) };
    }
    case "round.start": {
      const links = Array.isArray(e.links) ? e.links.filter((l) => l && isStr(l.from) && isStr(l.to) && l.from !== l.to) : [];
      return { memory: m, links: links.map((l) => ({ from: l.from, to: l.to, kind: "debat" })) };
    }
    case "engine.phase": {
      const agents = Array.isArray(e.agents) ? e.agents.filter(isStr) : [];
      const links = e.status !== "started" ? [] : e.phase === "deliver" ? pairs(agents, [YOU], "livraison") : pairs(m.leads[e.runId] ?? [], agents, "relais");
      // Plan écarté ou phase sans IA connue : plus rien à relayer depuis la phase d'avant.
      return { memory: e.agents === undefined ? m : { ...m, leads: put(m.leads, e.runId, agents) }, links };
    }
    case "cli.state": {
      const key = `cli:${e.runId}`;
      const fresh = WAITING.has(e.state) && m.states[key] !== e.state;
      return { memory: { ...m, states: put(m.states, key, e.state) }, links: fresh && isStr(e.agent) ? [{ from: e.agent, to: YOU, kind: "accord" }] : [] };
    }
    case "agentic.run":
    case "engine.run":
    case "workflow.update": {
      // Émis seulement à un changement de statut, d'étape ou de confirmation : chaque attente est une demande.
      const id = e.type === "workflow.update" ? e.workflowId : e.runId;
      const rows: Array<{ id: string; agentIds: string[] }> | null = e.type === "agentic.run" ? known.agentic : e.type === "engine.run" ? known.engine : known.workflows;
      const told = e.type === "workflow.update" && Array.isArray(e.agentIds) ? e.agentIds.filter(isStr) : null;
      const agents = told ?? (e.type === "workflow.update" ? m.leads[`wf:${id}`] : undefined) ?? rows?.find((r) => r.id === id)?.agentIds ?? [];
      // Une mission livre par sa phase « deliver » ; le run qu'elle pilote, fini, passe à la vérification.
      const driven = e.type === "agentic.run" && (isStr(e.missionId) || drivenRuns(known).has(id));
      const kind: LinkKind | null = ACCORD[e.type].includes(e.status) ? "accord" : e.status === "done" && e.type !== "engine.run" && !driven ? "livraison" : null;
      return { memory: told ? { ...m, leads: put(m.leads, `wf:${id}`, told) } : m, links: kind ? pairs(agents, [YOU], kind) : [] };
    }
    default:
      return { memory: m, links: [] };
  }
}

/** Relectures cumulées : un run fini quitte les listes actives, mais son projet reste connu pour juger sa fin (200 entrées historiques par liste, en plus des runs encore actifs). */
export function rememberKnown(prev: Known, now: Known): Known {
  const merge = <T extends { id: string }>(a: T[] | null, b: T[] | null): T[] | null =>
    b === null ? a : [...(a ?? []).filter(r => !b.some(current => current.id === r.id)).slice(-200), ...b];
  return { agentic: merge(prev.agentic, now.agentic), engine: merge(prev.engine, now.engine), workflows: merge(prev.workflows, now.workflows) };
}

/** Clé de personnage d'un identifiant de connecteur (`claude_api` → `claude`), comme les actions et les tâches ; `YOU` reste `YOU`. */
export const linkKey = (id: string): string => (id === YOU ? YOU : lookFor(id) ?? id);

/** Run, mission ou workflow d'où vient un lien : de quoi retrouver son projet. */
export type LinkScope = { surface: "agentic" | "engine" | "workflow"; id: string };
/** `null` : rien ne dit de quel projet vient l'événement (débat, état d'un chat) : il ne se montre que dans « Tous les projets ». */
export function linkScope(e: ServerEvent): LinkScope | null {
  if (e.type === "agentic.run" || e.type === "engine.run" || e.type === "engine.phase") return { surface: e.type === "agentic.run" ? "agentic" : "engine", id: e.runId };
  if (e.type === "workflow.update") return { surface: "workflow", id: e.workflowId };
  return e.type === "cli.state" && isStr(e.parentRunId) ? { surface: "agentic", id: e.parentRunId } : null;
}
/** Un lien se montre en vue « Tous » ; dans un projet, seulement si son run appartient à ce projet (projet inconnu : non). */
export function linkVisible(scope: LinkScope | null, known: Known, project: string | null): boolean {
  if (project === null) return true;
  if (!scope) return false;
  const projects = scope.surface === "workflow" ? known.workflows?.find((w) => w.id === scope.id)?.projectIds
    : [(scope.surface === "agentic" ? known.agentic : known.engine)?.find((r) => r.id === scope.id)?.projectId].filter(isStr);
  return !!projects?.includes(project);
}

/** Mention courte qui remplace le vol en mouvement réduit, une ligne par expéditeur et par sorte de lien. */
export function mentions(links: Link[], name: (id: string) => string | null): string[] {
  const lines = new Map<string, { from: string; to: string[]; kind: LinkKind }>();
  for (const l of links) {
    const from = name(l.from), to = name(l.to);
    if (!from || !to || linkKey(l.from) === linkKey(l.to)) continue;
    const k = `${linkKey(l.from)} ${l.kind}`;
    const line = lines.get(k) ?? { from, to: [], kind: l.kind };
    if (!line.to.includes(to)) line.to.push(to);
    lines.set(k, line);
  }
  const list = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} et ${xs.at(-1)}` : xs[0]);
  return [...lines.values()].map((l) => SENTENCE[l.kind](l.from, list(l.to)));
}
