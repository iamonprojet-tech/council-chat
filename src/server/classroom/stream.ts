// Pub/sub mémoire pour les événements en streaming d'un run classroom.
//
// Le job runner produit des events via `publish(runId, evt)` ; les clients WS
// abonnés via `subscribe(runId, cb)` les reçoivent. Pas de persistance (les
// états importants sont déjà en base — c'est juste un canal live).

import type { ClassroomStreamEvent } from "./types.ts";

type Subscriber = (evt: ClassroomStreamEvent) => void;

const subscribers = new Map<string, Set<Subscriber>>();

export function subscribe(runId: string, cb: Subscriber): () => void {
  let set = subscribers.get(runId);
  if (!set) {
    set = new Set();
    subscribers.set(runId, set);
  }
  set.add(cb);
  return () => {
    set!.delete(cb);
    if (set!.size === 0) subscribers.delete(runId);
  };
}

export function publish(runId: string, evt: ClassroomStreamEvent): void {
  const set = subscribers.get(runId);
  if (!set) return;
  for (const cb of set) {
    try {
      cb(evt);
    } catch {
      // Ne casse pas la chaîne si un subscriber lève.
    }
  }
}

export function activeRunIds(): string[] {
  return Array.from(subscribers.keys());
}
