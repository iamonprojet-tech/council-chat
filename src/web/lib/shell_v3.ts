// Interface v3 : logique pure de la coquille — espaces sans sous-listes,
// onglets des espaces à plusieurs écrans, mode Simple / Expert, filtre de la
// liste des discussions (SYSTEME v3 §1.1, §4).

import type { NavId } from "../components/NavDock.tsx";
import { SPACES, formatUsd, spaceEntries, type Space, type SpaceEntry } from "./shell_v2.ts";

/** Écrans de machinerie, montrés en mode Expert seulement (§1.1) ; les ordres de travail n'ont pas de nom métier. */
const EXPERT_ONLY = new Set<NavId>(["editor", "classroom", "engine-runs", "workorders"]);

/** Noms métier du mode Simple (SYSTEME v3 §1.8) pour les écrans qui portaient un nom technique. */
const PLAIN: Partial<Record<NavId, string>> = {
  "agentic-runs": "Tâches autonomes",
  "engine-runs": "Améliorer boby",
  connectors: "Services connectés",
  memory: "Ce que boby a appris",
};

/** Libellé v3 d'un espace (« Discuter » devient « Discussions »). */
export function spaceLabel(space: Space): string {
  return space.id === "discuter" ? "Discussions" : space.label;
}

/** Écrans d'un espace visibles dans ce mode ; l'écran où l'on est reste toujours atteignable. */
export function v3Entries(space: Space, showPacks: boolean, expert: boolean, here: NavId, showDay = true): SpaceEntry[] {
  return spaceEntries(space, showPacks, showDay)
    .filter((e) => expert || !EXPERT_ONLY.has(e.nav) || e.nav === here)
    .map((e) => (PLAIN[e.nav] ? { ...e, label: PLAIN[e.nav] as string } : e));
}

/** Titre et sous-titre de la barre d'outils aux noms de la v3 (« Discussions », noms métier en Simple). */
export function v3Heading(nav: NavId, h: { title: string; sub: string }): { title: string; sub: string } {
  // « Le bureau » garde le titre de son espace, comme les autres onglets de Travaux (l'heure n'apporte rien).
  if (nav === "bureau") return { title: "Travaux", sub: "Le bureau" };
  const title = h.title === "Discuter" ? "Discussions" : h.title;
  return { title, sub: PLAIN[nav] ?? h.sub };
}

/** Onglets à montrer en tête d'écran : seulement si l'espace en a plusieurs. */
export function spaceTabs(here: NavId, showPacks: boolean, expert: boolean, showDay = true): SpaceEntry[] {
  const space = SPACES.find((s) => s.entries.some((e) => e.nav === here));
  if (!space) return [];
  const entries = v3Entries(space, showPacks, expert, here, showDay);
  return entries.length > 1 ? entries : [];
}

/** Recherche filtrante de la liste : sans casse ni accents, tous les mots. */
export function filterByTitle<T extends { title: string }>(items: T[], query: string): T[] {
  const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((it) => {
    const title = fold(it.title);
    return words.every((w) => title.includes(w));
  });
}

/** Coût de la discussion en mode Simple : rien à zéro, jamais « 0,00 $ » pour une fraction de centime. */
export function simpleCost(usd: number): string | null {
  if (!(usd > 0)) return null;
  return usd < 0.01 ? "moins de 0,01 $" : formatUsd(usd);
}

/**
 * Titre d'une discussion créée au premier envoi : la première ligne de la
 * demande (sans commande `/…`), 60 caractères au plus, coupée au mot ; même
 * règle que le serveur (conversation_title.ts), qui le confirme au premier tour.
 */
export function requestTitle(text: string): string {
  const line = text.trim().replace(/^\/[a-z-]+\s*/i, "").split("\n").map((l) => l.trim()).find(Boolean);
  const cleaned = (line ?? "").replace(/^[#>\-*\s]+/, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Nouvelle demande";
  if (cleaned.length <= 60) return cleaned;
  const cut = cleaned.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Touche qui porte la virgule sur ce clavier : « Comma » en QWERTY, « KeyM » en AZERTY. */
export function commaCodeOf(layout: Iterable<[string, string]> | null | undefined): string {
  for (const [code, key] of layout ?? []) if (key === ",") return code;
  return "Comma";
}

/** ⌘⇧. — en AZERTY le point se tape avec Maj sur une autre touche que celle du QWERTY : on accepte aussi le caractère. */
export function isStopShortcut(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; code: string; key: string }): boolean {
  return (e.metaKey || e.ctrlKey) && e.shiftKey && (e.code === "Period" || e.key === ".");
}

export type PaletteActionId = "new" | "mode" | "theme" | "settings";

/** Actions de tête de la palette ⌘K (mode Simple : mots de tous les jours). */
export function paletteActions(expert: boolean, dark: boolean): { id: PaletteActionId; label: string; hint: string }[] {
  return [
    { id: "new", label: "Nouvelle demande", hint: "Poser une question aux IA" },
    { id: "mode", label: expert ? "Passer en mode Simple" : "Passer en mode Expert", hint: expert ? "Cacher les écrans techniques" : "Montrer les écrans techniques" },
    { id: "theme", label: dark ? "Thème clair" : "Thème sombre", hint: "Changer l'apparence" },
    { id: "settings", label: "Ouvrir les réglages", hint: "Compte et préférences" },
  ];
}
