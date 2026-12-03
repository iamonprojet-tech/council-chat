// Spec 019 PR 3 — « Ma journée » : logique pure de l'écran (libellés, âges,
// budget). Contrat de GET /api/day : src/server/day/routes.ts.

export type DayNav = "chats" | "engine-runs" | "agentic-runs" | "proposals" | "routines" | "telegram" | "inbox" | "settings";
/** `mission_id` : le projet confié à ouvrir sur sa page (interface v3) ; sinon on suit `nav` et `conversation_id`. */
export type DayTarget = { nav: DayNav; conversation_id?: string; mission_id?: string };
export type DayBlockId = "to_validate" | "today" | "todo";
/** S.7 : demande décidable maintenant, ou expirée à renouveler (comptée à part). */
export type DayState = "ready" | "to_renew";

export interface DayItem {
  id: string;
  title: string;
  status: string;
  at: string;
  target: DayTarget;
  /** Présent sur les demandes (« À valider », et les demandes à renouveler de « À faire »). */
  state?: DayState;
}

export interface Day {
  ok: true;
  generated_at: string;
  /** `total` = `ready` + `to_renew` (le compteur). */
  to_validate: { items: DayItem[]; total: number; ready: number; to_renew: number };
  today: { items: DayItem[]; total: number };
  todo: { items: DayItem[]; total: number };
  budget: { spent_usd: number; limit_usd: number };
}

export function formatAge(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const min = Math.floor((now.getTime() - t) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 48 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return `il y a ${Math.floor(min / 1440)} j`;
}

/** Où mène un élément : un projet confié (`mission:<id>`) s'ouvre sur sa page en interface v3, sinon dans sa discussion. */
export function openTarget(i: DayItem, v3: boolean): DayTarget {
  return v3 && i.id.startsWith("mission:") ? { ...i.target, mission_id: i.id.slice(8) } : i.target;
}

const STATUS: Record<string, string> = {
  pending: "en attente",
  pending_approval: "à approuver",
  ready: "prêt à valider",
  needs_confirm: "attend votre accord",
  awaiting_plan_approval: "plan à valider",
  running: "en cours",
  done: "terminé",
  ok: "terminé",
  skipped: "sauté",
  aborted: "arrêté",
  error: "échec",
  max_iterations: "trop d'étapes",
  cost_exceeded: "budget dépassé",
  guard_stopped: "arrêté par le garde-fou",
  DONE: "terminé",
  CANCELLED: "annulé",
  FROZEN: "gelé",
  REVIEW_FAILED: "revue échouée",
  ROLLED_BACK: "annulé en production",
};

export function statusLabel(status: string): string {
  return STATUS[status] ?? status;
}

const TARGET: Record<DayNav, string> = {
  chats: "Ouvrir la discussion",
  "engine-runs": "Ouvrir la mission",
  "agentic-runs": "Ouvrir les runs agentiques",
  proposals: "Ouvrir les propositions",
  routines: "Ouvrir les routines",
  telegram: "Suivi sur Telegram",
  inbox: "Se décide dans À valider",
  settings: "Ouvrir les réglages",
};

const STATE: Record<DayState, string> = { ready: "Prête à approuver", to_renew: "À renouveler" };

export function stateLabel(state: DayState): string {
  return STATE[state];
}

export function targetLabel(target: DayTarget): string {
  return target.mission_id ? "Ouvrir le projet" : TARGET[target.nav];
}

/** Telegram n'a pas d'écran dans le cockpit, « À valider » seulement en interface v2 (`inbox`) : sinon l'élément s'affiche sans lien. */
export function isOpenable(target: DayTarget, inbox = false): boolean {
  return target.nav === "inbox" ? inbox : target.nav !== "telegram";
}

const usd = (n: number): string => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

export function budgetLine(b: Day["budget"]): string {
  if (b.limit_usd <= 0) return `${usd(b.spent_usd)} dépensés aujourd'hui, sans plafond`; // plafond désactivé côté serveur
  return `${usd(b.spent_usd)} dépensés sur ${usd(b.limit_usd)} aujourd'hui`;
}

const EMPTY: Record<DayBlockId, string> = {
  to_validate: "Rien à valider. Les questions et demandes d'accord de vos IA s'afficheront ici.",
  today: "Aucun travail depuis 24 h. Lancez une mission, un run agentique ou une routine.",
  todo: "Rien à reprendre : aucun travail n'a échoué depuis 24 h.",
};

export function emptyMessage(block: DayBlockId): string {
  return EMPTY[block];
}
