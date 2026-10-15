// Interface v3, écran « À valider » (SYSTEME v3 §1.3, §5.10) : logique pure.
// Passer d'une demande à l'autre au clavier ; état de la ligne lu dans
// `/api/day` (`state`, contrat #271) quand il y est, sans rien deviner sinon.

import type { InboxKind } from "./a_valider.ts";

/** `J`/`↓` : suivante, `K`/`↑` : précédente ; jamais pendant la saisie ni avec un modificateur. */
export function stepKey(key: string, target: string, mod: boolean): 1 | -1 | 0 {
  if (mod || target === "INPUT" || target === "TEXTAREA" || target === "SELECT") return 0;
  if (key === "j" || key === "J" || key === "ArrowDown") return 1;
  if (key === "k" || key === "K" || key === "ArrowUp") return -1;
  return 0;
}

/** Demande voisine dans la liste visible, arrêtée aux bords ; la première si rien n'est choisi. */
export function stepFrom(keys: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (keys.length === 0) return null;
  const at = current === null ? -1 : keys.indexOf(current);
  if (at < 0) return keys[0];
  return keys[Math.min(keys.length - 1, Math.max(0, at + delta))];
}

export interface RowState {
  label: string;
  dot: "waiting" | "paused";
}

/** Demandes `state: "to_renew"` de `/api/day` (contrat #271) ; champ absent : aucune. */
export function renewKeys(day: unknown): Set<string> {
  const tv = (day as { to_validate?: { items?: unknown } } | null)?.to_validate;
  const items: unknown[] = tv && Array.isArray(tv.items) ? tv.items : [];
  return new Set(items.flatMap((i) => {
    const it = i as { id?: unknown; state?: unknown } | null;
    return it && typeof it.id === "string" && it.state === "to_renew" ? [it.id] : [];
  }));
}

/** Mot d'état de la ligne : « à renouveler » (confirmation expirée) distinct de « prête à approuver ». */
export function rowState(kind: InboxKind, toRenew: boolean): RowState {
  if (toRenew) return { label: "à renouveler", dot: "paused" };
  if (kind === "question") return { label: "à répondre", dot: "waiting" };
  if (kind === "approval") return { label: "sur Telegram", dot: "waiting" };
  return { label: "prête à approuver", dot: "waiting" };
}
