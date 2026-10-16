// Interface v3 : historique vivant de la liste des discussions. Idée et
// partition reprises de LibreChat (MIT), client/src/components/Conversations/running.ts
// @ e1dfc10 — voir THIRD_PARTY_NOTICES.md. Les discussions qui répondent en ce
// moment passent en tête (« En cours · N »), puis celles dont la réponse est
// arrivée pendant que vous étiez ailleurs (« Terminées, non lues · N ») ; le
// reste garde ses groupes par date, dans le même ordre.
//
// « En cours » se lit dans les événements du serveur reçus depuis l'ouverture
// de la page : après un rechargement, une réponse déjà partie n'est pas
// comptée (rien n'est supposé).

import type { RecentGroup } from "./shell_v2.ts";
import type { ServerEvent } from "./types.ts";

export interface LiveHistory {
  running: ReadonlySet<string>;
  unseen: ReadonlySet<string>;
  /** Messages du moteur Projet : sa mission finit avec son message (`message.done`), sans fin de tour. */
  engine?: ReadonlyMap<string, string>;
}

export const EMPTY_HISTORY: LiveHistory = { running: new Set(), unseen: new Set() };

function finish(h: LiveHistory, id: string, shown: string | null): LiveHistory {
  if (!h.running.has(id)) return h;
  const running = new Set(h.running);
  running.delete(id);
  // Fini pendant que vous regardiez ailleurs : à lire.
  const unseen = id === shown ? h.unseen : new Set(h.unseen).add(id);
  return { ...h, running, unseen };
}

/** Suit les tours : une réponse qui commence marque sa discussion, la fin du tour la libère. */
export function trackTurns(h: LiveHistory, e: ServerEvent, shown: string | null): LiveHistory {
  if (e.type === "message.created" && e.message.role !== "user" && (e.message.status === "pending" || e.message.status === "streaming")) {
    const id = e.message.conversation_id;
    const engine = e.message.author_id === "engine" ? new Map(h.engine ?? []).set(e.message.id, id) : h.engine;
    if (h.running.has(id) && engine === h.engine) return h;
    return { ...h, running: new Set(h.running).add(id), engine };
  }
  if (e.type === "message.done" && h.engine?.has(e.messageId)) {
    const engine = new Map(h.engine);
    const id = engine.get(e.messageId) as string;
    engine.delete(e.messageId);
    return { ...finish(h, id, shown), engine };
  }
  if (e.type === "turn.complete" || e.type === "discussion.stopped") return finish(h, e.conversationId, shown);
  return h;
}

/** Ouvrir une discussion la marque lue. */
export function markSeen(h: LiveHistory, id: string | null): LiveHistory {
  if (!id || !h.unseen.has(id)) return h;
  const unseen = new Set(h.unseen);
  unseen.delete(id);
  return { ...h, unseen };
}

/** « En cours » et « Terminées, non lues » en tête, comptés ; le reste sans changer d'ordre. */
export function groupByStatus<T extends { id: string }>(groups: RecentGroup<T>[], h: LiveHistory): RecentGroup<T>[] {
  if (h.running.size === 0 && h.unseen.size === 0) return groups;
  const running: T[] = [];
  const finished: T[] = [];
  const rest: RecentGroup<T>[] = [];
  for (const g of groups) {
    const idle = g.items.filter((it) => {
      if (h.running.has(it.id)) running.push(it);
      else if (h.unseen.has(it.id)) finished.push(it);
      else return true;
      return false;
    });
    if (idle.length > 0) rest.push({ label: g.label, items: idle });
  }
  const head: RecentGroup<T>[] = [];
  if (running.length > 0) head.push({ label: `En cours · ${running.length}`, items: running });
  if (finished.length > 0) head.push({ label: `Terminées, non lues · ${finished.length}`, items: finished });
  return [...head, ...rest];
}
