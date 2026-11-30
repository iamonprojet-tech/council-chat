import assert from "node:assert/strict";
import { test } from "node:test";
import type { NavId } from "../components/NavDock.tsx";
import {
  SPACES, aiAvailability, sidebarConversations, chatMeta, conversationTitle, formatUsd, groupRecents, inboxBadge, keepKnown, navWithoutV2,
  dayStatus, projectLine, screenHeading, settingsButton, spaceEntries, spaceOf, statusLine,
} from "./shell_v2.ts";

const ALL: NavId[] = [
  "projects", "chats", "proposals", "agentic-runs", "engine-runs", "editor", "marketplace", "connectors",
  "workorders", "classroom", "memory", "routines", "assistants", "day", "packs", "inbox", "home", "bureau", "settings",
];

test("chaque écran existant a sa place : un espace, ou le pied pour Réglages", () => {
  const placed = SPACES.flatMap((s) => s.entries.map((e) => e.nav));
  assert.deepEqual([...placed, "settings"].sort(), [...ALL.filter((nav) => nav !== "proposals")].sort());
  assert.equal(new Set(placed).size, placed.length, "aucun écran dans deux espaces");
  assert.deepEqual(SPACES.map((s) => s.label), ["Accueil", "À valider", "Discuter", "Travaux", "Bibliothèque"]);
  assert.equal(spaceOf("settings"), null);
  assert.equal(spaceOf("editor")?.id, "travaux");
  assert.equal(spaceOf("classroom")?.id, "bibliotheque");
  assert.equal(spaceOf("proposals")?.id, "a-valider");
});

test("Packs n'apparaît que réglage allumé", () => {
  const biblio = SPACES.find((s) => s.id === "bibliotheque")!;
  assert.deepEqual(spaceEntries(biblio, false).map((e) => e.label), ["Catalogue", "Connecteurs", "Mémoire", "Atelier"]);
  assert.deepEqual(spaceEntries(biblio, true).map((e) => e.label), ["Catalogue", "Connecteurs", "Packs", "Mémoire", "Atelier"]);
});

test("titre et sous-titre de la barre d'outils", () => {
  const ctx = { conversationTitle: "Fournisseur de chêne", modeLabel: "Débat", inboxTotal: 3, inboxOldestAt: null, now: new Date(2026, 9, 14, 8, 12) };
  assert.deepEqual(screenHeading("chats", ctx), { title: "Fournisseur de chêne", sub: "Débat" });
  assert.deepEqual(screenHeading("chats", { ...ctx, conversationTitle: null }), { title: "Discuter", sub: "Débat" });
  assert.deepEqual(screenHeading("home", ctx), { title: "Accueil", sub: "Mercredi 14 octobre" });
  assert.deepEqual(screenHeading("day", ctx), { title: "Accueil", sub: "Ma journée" });
  assert.deepEqual(screenHeading("inbox", ctx), { title: "À valider", sub: "3 demandes" });
  assert.deepEqual(screenHeading("bureau", ctx), { title: "Le bureau", sub: "Mercredi 14 octobre, 8 h 12" });
  assert.equal(spaceOf("bureau")?.id, "travaux");
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxTotal: 1 }), { title: "À valider", sub: "1 demande" });
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxTotal: 0 }), { title: "À valider", sub: "Rien à valider" });
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxTotal: null }), { title: "À valider", sub: "" });
  const hourAgo = new Date(2026, 9, 14, 7, 12).toISOString();
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxOldestAt: hourAgo }), { title: "À valider", sub: "3 demandes, la plus ancienne il y a 1 h" });
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxTotal: 1, inboxOldestAt: hourAgo }), { title: "À valider", sub: "1 demande, il y a 1 h" });
  assert.deepEqual(screenHeading("inbox", { ...ctx, inboxOldestAt: "pas une date" }), { title: "À valider", sub: "3 demandes" });
  assert.deepEqual(screenHeading("settings", ctx), { title: "Réglages", sub: "" });
  assert.deepEqual(screenHeading("proposals", ctx), { title: "À valider", sub: "3 demandes" });
  for (const space of SPACES.filter((s) => s.id === "travaux" || s.id === "bibliotheque")) {
    for (const e of space.entries.filter((x) => x.nav !== "bureau")) assert.deepEqual(screenHeading(e.nav, ctx), { title: space.label, sub: e.label });
  }
});

test("compteur À valider : rien à zéro, plafonné à 99+", () => {
  assert.equal(inboxBadge(null), null);
  assert.equal(inboxBadge(0), null);
  assert.deepEqual(inboxBadge(1), { text: "1", label: "1 demande en attente" });
  assert.deepEqual(inboxBadge(4), { text: "4", label: "4 demandes en attente" });
  assert.deepEqual(inboxBadge(120), { text: "99+", label: "120 demandes en attente" });
});

test("récents par jour calendaire", () => {
  const now = new Date(2026, 9, 14, 8, 12);
  const at = (d: Date): string => d.toISOString();
  const items = [
    { id: "a", created_at: at(new Date(2026, 9, 14, 0, 5)) },
    { id: "b", created_at: at(new Date(2026, 9, 1)), updated_at: at(new Date(2026, 9, 13, 23, 50)) },
    { id: "c", created_at: at(new Date(2026, 9, 9, 10)) },
    { id: "d", created_at: at(new Date(2026, 9, 7, 10)) },
    { id: "e", created_at: at(new Date(2026, 9, 14, 7)), updated_at: "" },
  ];
  assert.deepEqual(groupRecents(items, now).map((g) => [g.label, g.items.map((i) => i.id)]), [
    ["Aujourd’hui", ["a", "e"]],
    ["Hier", ["b"]],
    ["Cette semaine", ["c"]],
    ["Plus ancien", ["d"]],
  ]);
  assert.deepEqual(groupRecents([], now), []);
});

test("récents : frontières calendaires aux changements d'heure (Europe/Paris)", () => {
  const prev = process.env.TZ;
  process.env.TZ = "Europe/Paris";
  try {
    // Passage à l'heure d'hiver dans la nuit du 24 au 25 octobre 2026 : la veille dure 25 h.
    const items = [{ id: "a", created_at: new Date(2026, 9, 25, 0, 30).toISOString() }];
    assert.deepEqual(groupRecents(items, new Date(2026, 9, 26, 9)).map((g) => g.label), ["Hier"]);
    // Passage à l'heure d'été (29 mars 2026, 23 h) : 23 h 30 l'avant-veille n'est pas « Hier ».
    const spring = [{ id: "b", created_at: new Date(2026, 2, 28, 23, 30).toISOString() }];
    assert.deepEqual(groupRecents(spring, new Date(2026, 2, 30, 9)).map((g) => g.label), ["Cette semaine"]);
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("barre d'état : l'état réel avant « prêt »", () => {
  assert.deepEqual(statusLine({ wsConnected: true, halted: false, degraded: false }), { ok: true, text: "boby est prêt" });
  // Sondes pas encore lues (ou jamais abouties) : pas de « prêt » de façade.
  for (const [halted, degraded] of [[null, null], [false, null], [null, false]] as const) {
    assert.deepEqual(statusLine({ wsConnected: true, halted, degraded }), { ok: false, text: "Vérification de l’état…" });
  }
  assert.equal(statusLine({ wsConnected: false, halted: true, degraded: true }).text, "Connexion au serveur perdue, reconnexion…");
  assert.deepEqual(statusLine({ wsConnected: true, halted: true, degraded: true }), { ok: false, text: "Autonomie à l’arrêt" });
  assert.deepEqual(statusLine({ wsConnected: true, halted: false, degraded: true }), { ok: false, text: "Une mission est gelée" });
  // Pendant une réponse, jamais « prêt » ; une panne reste prioritaire.
  assert.deepEqual(statusLine({ wsConnected: true, halted: false, degraded: false }, true), { ok: true, live: true, text: "boby répond…" });
  assert.deepEqual(statusLine({ wsConnected: true, halted: null, degraded: null }, true), { ok: true, live: true, text: "boby répond…" });
  assert.equal(statusLine({ wsConnected: false, halted: false, degraded: false }, true).text, "Connexion au serveur perdue, reconnexion…");
  assert.equal(statusLine({ wsConnected: true, halted: true, degraded: false }, true).text, "Autonomie à l’arrêt");
});

test("IA disponibles et dépense, à la française", () => {
  assert.deepEqual(aiAvailability(5, 6), ["5 IA", " sur 6 disponibles"]);
  assert.deepEqual(aiAvailability(1, 6), ["1 IA", " sur 6 disponible"]);
  assert.deepEqual(aiAvailability(0, 6), ["Aucune IA", " disponible sur 6"]);
  assert.deepEqual(aiAvailability(0, 0), ["Aucune IA", " activée"]);
  assert.equal(formatUsd(0.18), "0,18 $");
  assert.equal(formatUsd(1234.5), "1 234,50 $");
});

test("valeurs inconnues gardées, retour à l'interface actuelle sans écran vide", () => {
  assert.equal(keepKnown(true, null), true);
  assert.equal(keepKnown(false, true), false);
  assert.equal(keepKnown(undefined, true), true);
  assert.equal(keepKnown("oui", null), null);
  assert.equal(navWithoutV2("inbox", true), "chats");
  assert.equal(navWithoutV2("home", true), "chats");
  assert.equal(navWithoutV2("bureau", true), "chats");
  assert.equal(navWithoutV2("day", false), "chats");
  assert.equal(navWithoutV2("day", true), "day");
  assert.equal(navWithoutV2("projects", false), "projects");
});

test("titre de discussion, méta de la barre d'outils, Réglages et projet", () => {
  const convs = [{ id: "a", title: "Fournisseur de chêne" }];
  assert.equal(conversationTitle(convs, "a"), "Fournisseur de chêne");
  assert.equal(conversationTitle(convs, "z"), null);
  assert.equal(conversationTitle(convs, null), null);
  assert.equal(chatMeta(0, 1000, 10, 0), null);
  assert.equal(chatMeta(1234, 1000, 720, 0.05), "1 234 jetons (72 % du contexte) · 0,05 $");
  assert.equal(chatMeta(12, 0, 720, 0), "12 jetons · 0,00 $");
  assert.deepEqual(settingsButton(0), { label: "Réglages", badge: null });
  assert.deepEqual(settingsButton(1), { label: "Réglages, 1 alerte", badge: "1" });
  assert.deepEqual(settingsButton(12), { label: "Réglages, 12 alertes", badge: "9+" });
  assert.deepEqual(projectLine(null), { name: "Sans projet", label: "Changer de projet (actuel : Sans projet)" });
  assert.deepEqual(projectLine({ name: "Chantier Garnier" }), { name: "Chantier Garnier", label: "Changer de projet (actuel : Chantier Garnier)" });
});

test("réponse de /api/day validée avant usage", () => {
  const ok = { ok: true, to_validate: { total: 3, items: [] }, budget: { spent_usd: 0.18, limit_usd: 3 } };
  assert.deepEqual(dayStatus(ok), { inboxTotal: 3, inboxOldestAt: null, budget: { spent_usd: 0.18, limit_usd: 3 } });
  // Liste complète : la plus ancienne est connue ; tronquée, elle ne l'est pas.
  const items = [{ at: "2026-10-14T08:00:00.000Z" }, { at: "2026-10-14T07:00:00.000Z" }, null];
  assert.equal((dayStatus({ ...ok, to_validate: { total: 2, items } }) as { inboxOldestAt: string }).inboxOldestAt, "2026-10-14T07:00:00.000Z");
  assert.equal((dayStatus({ ...ok, to_validate: { total: 5, items } }) as { inboxOldestAt: null }).inboxOldestAt, null);
  for (const bad of [
    null, "x", { ok: false, error: "e" }, { ok: true }, { ok: true, to_validate: {}, budget: ok.budget },
    { ok: true, to_validate: { total: "3" }, budget: ok.budget }, { ok: true, to_validate: ok.to_validate },
    { ok: true, to_validate: ok.to_validate, budget: { spent_usd: 1 } },
  ]) {
    assert.equal(dayStatus(bad), null, JSON.stringify(bad));
  }
});

 test("L13 : une seule file, ancienne destination conservée comme alias", () => {
  assert.deepEqual(SPACES.find((s) => s.id === "a-valider")?.entries, [{ nav: "inbox", label: "Décisions" }]);
  assert.equal(spaceOf("proposals"), spaceOf("inbox"));
  const ctx = { conversationTitle: null, modeLabel: "", inboxTotal: 2, inboxOldestAt: null, now: new Date() };
  assert.deepEqual(screenHeading("proposals", ctx), screenHeading("inbox", ctx));
});

test("barre latérale v2 : toutes les discussions restent visibles quand on en ouvre une liée à un projet", () => {
  const all = [{ id: "a", project_id: null }, { id: "b", project_id: "p1" }, { id: "c", project_id: "p2" }];
  assert.deepEqual(sidebarConversations(all, "p1", true).map((c) => c.id), ["a", "b", "c"]);
  assert.deepEqual(sidebarConversations(all, null, true).map((c) => c.id), ["a", "b", "c"]);
  // Ancienne interface : filtre par projet inchangé.
  assert.deepEqual(sidebarConversations(all, "p1", false).map((c) => c.id), ["b"]);
  assert.deepEqual(sidebarConversations(all, null, false).map((c) => c.id), ["a"]);
});
