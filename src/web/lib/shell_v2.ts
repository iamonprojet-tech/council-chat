// Interface v2 : logique pure du shell — espaces du menu, titre de la barre
// d'outils, récents groupés, textes de la barre d'état.
//
// Chaque écran existant appartient à un espace ; un espace à plusieurs écrans
// les montre en sous-entrées sous sa ligne quand on s'y trouve. Réglages n'est
// dans aucun espace : il vit dans le pied de la barre latérale.

import type { NavId } from "../components/NavDock.tsx";
import { formatAge } from "./my_day.ts";

export type SpaceId = "accueil" | "a-valider" | "discuter" | "travaux" | "bibliotheque";

export interface SpaceEntry {
  nav: NavId;
  label: string;
}

export interface Space {
  id: SpaceId;
  label: string;
  entries: SpaceEntry[];
}

export const SPACES: readonly Space[] = [
  { id: "accueil", label: "Accueil", entries: [{ nav: "home", label: "Tableau de bord" }, { nav: "day", label: "Ma journée" }] },
  { id: "a-valider", label: "À valider", entries: [{ nav: "inbox", label: "À valider" }] },
  { id: "discuter", label: "Discuter", entries: [{ nav: "chats", label: "Discussions" }, { nav: "assistants", label: "Assistants" }] },
  {
    id: "travaux",
    label: "Travaux",
    entries: [
      { nav: "projects", label: "Projets" },
      { nav: "bureau", label: "Le bureau" },
      { nav: "engine-runs", label: "Missions" },
      { nav: "agentic-runs", label: "Runs agentiques" },
      { nav: "workorders", label: "Ordres de travail" },
      { nav: "routines", label: "Routines" },
      { nav: "editor", label: "Studio" },
    ],
  },
  {
    id: "bibliotheque",
    label: "Bibliothèque",
    entries: [
      { nav: "marketplace", label: "Catalogue" },
      { nav: "connectors", label: "Connecteurs" },
      { nav: "packs", label: "Packs" },
      { nav: "memory", label: "Mémoire" },
      { nav: "classroom", label: "Atelier" },
    ],
  },
];

/** « Packs » n'existe que si son réglage est allumé, comme dans le shell actuel. */
export function spaceEntries(space: Space, showPacks: boolean, showDay = true): SpaceEntry[] {
  return space.entries.filter((e) => (e.nav !== "packs" || showPacks) && (e.nav !== "day" || showDay));
}

export function spaceOf(nav: NavId): Space | null {
  return SPACES.find((s) => s.entries.some((e) => e.nav === (nav === "proposals" ? "inbox" : nav))) ?? null;
}

function longDate(now: Date): string {
  const d = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  return d.charAt(0).toUpperCase() + d.slice(1);
}

function demandes(n: number): string {
  return `${n} demande${n > 1 ? "s" : ""}`;
}

export interface HeadingContext {
  conversationTitle: string | null;
  modeLabel: string;
  inboxTotal: number | null;
  /** Demande la plus ancienne, si toutes sont listées par `/api/day`. */
  inboxOldestAt: string | null;
  now: Date;
}

/** Titre et sous-titre de la barre d'outils. */
export function screenHeading(nav: NavId, ctx: HeadingContext): { title: string; sub: string } {
  if (nav === "settings") return { title: "Réglages", sub: "" };
  if (nav === "chats") return { title: ctx.conversationTitle ?? "Discuter", sub: ctx.modeLabel };
  if (nav === "home") return { title: "Accueil", sub: longDate(ctx.now) };
  if (nav === "bureau") return { title: "Le bureau", sub: `${longDate(ctx.now)}, ${ctx.now.getHours()} h ${String(ctx.now.getMinutes()).padStart(2, "0")}` };
  if (nav === "inbox" || nav === "proposals") {
    const n = ctx.inboxTotal;
    if (n === null) return { title: "À valider", sub: "" };
    if (n === 0) return { title: "À valider", sub: "Rien à valider" };
    const age = ctx.inboxOldestAt ? formatAge(ctx.inboxOldestAt, ctx.now) : "";
    return { title: "À valider", sub: age ? `${demandes(n)}, ${n > 1 ? "la plus ancienne " : ""}${age}` : demandes(n) };
  }
  const space = spaceOf(nav) as Space;
  return { title: space.label, sub: (space.entries.find((e) => e.nav === nav) as SpaceEntry).label };
}

/** Compteur terracotta de « À valider » : rien quand il n'y a rien. */
export function inboxBadge(total: number | null): { text: string; label: string } | null {
  if (!total || total <= 0) return null;
  return { text: total > 99 ? "99+" : String(total), label: `${demandes(total)} en attente` };
}

export interface RecentGroup<T> {
  label: string;
  items: T[];
}

/** Récents par jour calendaire : Aujourd’hui, Hier, Cette semaine (7 jours), Plus ancien. */
export function groupRecents<T extends { created_at: string; updated_at?: string }>(items: T[], now: Date): RecentGroup<T>[] {
  // Minuit local n jours avant : arithmétique calendaire, juste aux changements d'heure.
  const midnight = (n: number): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime();
  const groups: RecentGroup<T>[] = [
    { label: "Aujourd’hui", items: [] },
    { label: "Hier", items: [] },
    { label: "Cette semaine", items: [] },
    { label: "Plus ancien", items: [] },
  ];
  for (const it of items) {
    const t = new Date(it.updated_at || it.created_at).getTime();
    groups[t >= midnight(0) ? 0 : t >= midnight(1) ? 1 : t >= midnight(6) ? 2 : 3].items.push(it);
  }
  return groups.filter((g) => g.items.length > 0);
}

export interface ShellHealth {
  wsConnected: boolean;
  /** Arrêt d'urgence de l'autonomie posé. `null` : pas encore lu. */
  halted: boolean | null;
  /** Une mission gelée rend `/api/health` dégradé. `null` : pas encore lu. */
  degraded: boolean | null;
}

/** Premier élément de la barre d'état : l'état réel, jamais un « prêt » de façade. */
export function statusLine(h: ShellHealth, busy = false): { ok: boolean; text: string; live?: true } {
  if (!h.wsConnected) return { ok: false, text: "Connexion au serveur perdue, reconnexion…" };
  if (h.halted) return { ok: false, text: "Autonomie à l’arrêt" };
  if (h.degraded) return { ok: false, text: "Une mission est gelée" };
  // « En cours » n'est ni « prêt » ni une alerte : la barre affiche la marque animée.
  if (busy) return { ok: true, live: true, text: "boby répond…" };
  if (h.halted === null || h.degraded === null) return { ok: false, text: "Vérification de l’état…" };
  return { ok: true, text: "boby est prêt" };
}

/** « N IA sur M disponibles », partie forte en premier. */
export function aiAvailability(ready: number, total: number): [string, string] {
  if (total === 0) return ["Aucune IA", " activée"];
  if (ready === 0) return ["Aucune IA", ` disponible sur ${total}`];
  return [`${ready} IA`, ` sur ${total} disponible${ready > 1 ? "s" : ""}`];
}

/** Montant en dollars, à la française (le budget du serveur est en USD). */
export function formatUsd(n: number): string {
  return `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Compteur, ancienneté et budget lus dans `/api/day`, réponse externe validée ; `null` si elle est inexploitable. */
export function dayStatus(day: unknown): { inboxTotal: number; inboxOldestAt: string | null; budget: { spent_usd: number; limit_usd: number } } | null {
  const d = day as { ok?: unknown; to_validate?: { total?: unknown; items?: unknown }; budget?: { spent_usd?: unknown; limit_usd?: unknown } } | null;
  if (!d || typeof d !== "object" || d.ok !== true || !d.to_validate || !d.budget) return null;
  const total = d.to_validate.total;
  const { spent_usd, limit_usd } = d.budget;
  if (!isNum(total) || !isNum(spent_usd) || !isNum(limit_usd)) return null;
  // Ancienneté seulement si la liste est complète : au-delà, la plus ancienne n'est pas connue.
  const items: unknown[] = Array.isArray(d.to_validate.items) ? d.to_validate.items : [];
  const ats = items.map((i) => (i !== null && typeof i === "object" ? (i as { at?: unknown }).at : null)).filter((a): a is string => typeof a === "string");
  const inboxOldestAt = ats.length > 0 && ats.length === total ? ats.reduce((a, b) => (b < a ? b : a)) : null;
  return { inboxTotal: total, inboxOldestAt, budget: { spent_usd, limit_usd } };
}

/** Une lecture qui échoue ou ne dit rien garde la dernière valeur connue. */
export function keepKnown(next: unknown, prev: boolean | null): boolean | null {
  return typeof next === "boolean" ? next : prev;
}

/** Retour à l'interface actuelle : ses menus n'ont ni « À valider », ni tableau de bord, ni « Le bureau », ni, gate éteinte, « Ma journée ». */
export function navWithoutV2(nav: NavId, dayEnabled: boolean): NavId {
  return nav === "inbox" || nav === "home" || nav === "bureau" || (nav === "day" && !dayEnabled) ? "chats" : nav;
}

export function conversationTitle(conversations: Array<{ id: string; title: string }>, id: string | null): string | null {
  const found = conversations.find((c) => c.id === id);
  return found ? found.title : null;
}

/** Jetons, remplissage du contexte et coût de la discussion ; rien avant le premier message. */
export function chatMeta(tokens: number, budgetChars: number, historyChars: number, costUsd: number, costLabel = formatUsd(costUsd)): string | null {
  if (tokens <= 0) return null;
  const fill = budgetChars > 0 ? ` (${Math.round((historyChars / budgetChars) * 100)} % du contexte)` : "";
  return `${tokens.toLocaleString("fr-FR")} jetons${fill} · ${costLabel}`;
}

/** Libellé et pastille du bouton Réglages (alertes récentes). */
export function settingsButton(alerts: number): { label: string; badge: string | null } {
  if (alerts <= 0) return { label: "Réglages", badge: null };
  return { label: `Réglages, ${alerts} alerte${alerts > 1 ? "s" : ""}`, badge: alerts > 9 ? "9+" : String(alerts) };
}

/** Pied de la barre latérale : vous, et le projet courant (qui s'y change). */
export function projectLine(project: { name: string } | null): { name: string; label: string } {
  const name = project ? project.name : "Sans projet";
  return { name, label: `Changer de projet (actuel : ${name})` };
}

/**
 * Discussions de la barre latérale. Interface v2/v3 : toutes, quel que soit le projet de celle
 * qui est ouverte. Les filtrer par projet vidait la liste dès qu'on ouvrait une discussion liée
 * à un projet (après une mission, par exemple) : on croyait les autres perdues. L'ancienne
 * interface garde son filtre par projet.
 */
export function sidebarConversations<T extends { project_id: string | null }>(all: T[], currentProjectId: string | null, v2: boolean): T[] {
  return v2 ? all : all.filter((c) => c.project_id === currentProjectId);
}
