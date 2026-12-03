// « Confier un projet » (interface) : les 9 états se rendent sans erreur, « C'est bon » et « Reprendre »
// envoient le bon corps, aucun mot interdit dans les libellés, Accueil simple : 3 blocs au plus avant « Tout voir ».
// Node ne lit pas le JSX : un crochet de chargement transforme les .tsx (oxc, fourni avec vite) et remplace
// le bouton maison par une doublure qui garde ses propriétés, pour appeler leurs `onClick` sans navigateur.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformSync } from "rolldown/utils";
import type { Mission, MissionState } from "../../server/mission/types.ts";

const BOUTON = `import { createElement } from "react";
export function Button(p) { (globalThis.__boutons ??= []).push(p); return createElement("button", null, p.children); }
export function IconButton() { return createElement("button"); }`;

registerHooks({
  load(url, context, next) {
    if (url.endsWith("/components/ui/button.tsx")) return { format: "module", shortCircuit: true, source: BOUTON };
    if (!url.endsWith(".tsx")) return next(url, context);
    const path = fileURLToPath(url);
    const source = transformSync(path, readFileSync(path, "utf8"), { lang: "tsx", jsx: { runtime: "automatic" } }).code;
    return { format: "module", shortCircuit: true, source };
  },
});

const { ProjetPage, plusRecent, remplacePar } = await import("../components/claude/ProjetPage.tsx");
const { CarteMission, answer, phraseLisible } = await import("../components/claude/CarteMission.tsx");
const { HomeSimple } = await import("../components/HomeDashboard.tsx");

const ETATS: MissionState[] = ["planning", "building", "reviewing", "fixing", "ready", "done", "stopped", "failed", "interrupted"];
const STEP = { planning: 1, building: 2, reviewing: 3, fixing: 4, ready: 4, done: 4, stopped: 2, failed: 2, interrupted: 2 } as const;

const mission = (state: MissionState, plus: Partial<Mission> = {}): Mission => ({
  id: "m1", conversationId: "c1", request: "Un site pour mon salon", title: "Site du salon", state, step: STEP[state],
  live: "Je crée la page Contact", builder: { id: "claude", name: "Claude" }, reviewer: { id: "codex", name: "Codex" },
  turns: { used: 1, max: 3 }, calls: 4, estimate: "Environ 6 appels à votre abonnement.", findings: [], hasPreview: true,
  summary: ["ready", "done"].includes(state) ? { done: "Trois pages et un formulaire.", fixed: "Un lien cassé.", untested: "L'envoi réel du formulaire." } : null,
  question: null, error: state === "failed" ? "L'IA ne répond plus." : null,
  plan: {
    goal: "Un site pour le salon", choices: ["Style sobre", "3 pages"],
    criteria: [{ id: "a", text: "Le formulaire a un bouton Envoyer", status: "tenu" }, { id: "b", text: "Les liens marchent", status: "non_tenu", note: "Un lien mène nulle part" }, { id: "c", text: "L'envoi du message", status: "non_teste" }],
  },
  startedAt: "2026-12-03T10:00:00Z", updatedAt: "2026-12-03T10:05:00Z", finishedAt: null, ...plus,
});

const rendre = (el: ReactElement): string => renderToStaticMarkup(el).replaceAll("&#x27;", "'");

test("ProjetPage et CarteMission se rendent sans erreur pour les 9 états", () => {
  const erreurs: unknown[][] = [];
  const console_error = console.error;
  console.error = (...a: unknown[]) => { erreurs.push(a); };
  try {
    for (const etat of ETATS) {
      const m = mission(etat);
      const page = rendre(createElement(ProjetPage, { id: m.id, initial: m, onBack: () => undefined }));
      assert.match(page, /Site du salon/, etat);
      assert.match(page, /Une autre IA relit/, etat);
      assert.match(page, /Style sobre/, etat);
      assert.match(page, /En correction|Tenu/, etat);
      assert.match(page, /Votre site, en vrai/, `aperçu visible (${etat})`);
      const enCours = ["planning", "building", "reviewing", "fixing"].includes(etat);
      assert.equal(page.includes("Je crée la page Contact"), enCours, `phrase vivante seulement pendant le travail (${etat})`);
      assert.equal(page.includes(">Arrêter<"), enCours, `Arrêter seulement pendant le travail (${etat})`);
      const carte = rendre(createElement(CarteMission, { mission: m, onUpdated: () => undefined }));
      assert.ok(carte.length > 50, etat);
      if (etat === "ready") assert.match(carte, /C'est bon[\s\S]*Je veux changer quelque chose|Je veux changer quelque chose[\s\S]*C'est bon/);
      if (etat === "ready" || etat === "done") for (const l of ["Ce que j'ai fait", "Ce que la relecture a fait corriger", "Ce que j'ai contrôlé, et ses limites"]) assert.match(carte, new RegExp(l), etat);
      // « Réessayer » après un échec, « Reprendre » quand le travail s'est arrêté ; jamais « Mettre en ligne » dans la carte (l'aperçu a le sien).
      const geste = etat === "failed" ? "Réessayer" : ["stopped", "interrupted"].includes(etat) ? "Reprendre" : null;
      for (const g of ["Réessayer", "Reprendre"]) assert.equal(carte.includes(g) && page.includes(g), g === geste, `${g} (${etat})`);
      assert.doesNotMatch(carte, /Mettre en ligne/, etat);
      // Le « Changer » des choix : seulement pendant le travail, et jamais dans le titre h2 ; aucune étape « en cours » une fois le travail fini.
      assert.equal(page.includes(">Changer<"), enCours, `Changer (${etat})`);
      assert.doesNotMatch(page, /<h2[^>]*>[^<]*<button/, etat);
      assert.equal(page.includes('aria-current="step"'), enCours, `étape en cours (${etat})`);
      // Zone d'annonce toujours là (phrase vivante, puis phrase de fin) ; étapes terminées dites au lecteur d'écran.
      assert.match(page, /role="status" aria-live="polite">[^<]+</, `zone d'annonce (${etat})`);
      assert.equal(page.includes("(terminé)"), ["ready", "done"].includes(etat) || STEP[etat] > 1, `étapes terminées dites (${etat})`);
      // Le résultat domine à la fin : carte, puis aperçu, puis détail replié ; pendant le travail, frise puis aperçu.
      const at = (t: string): number => page.indexOf(t);
      if (["ready", "done"].includes(etat)) {
        assert.ok(at(etat === "ready" ? "Votre projet est prêt" : "Projet accepté") < at("Votre site, en vrai"), `carte avant aperçu (${etat})`);
        assert.ok(at("Votre site, en vrai") < at("<details") && at("<details") < at("Avancement") && at("Avancement") < at("Ce qui doit marcher"), `détail replié sous l'aperçu (${etat})`);
      } else if (enCours) assert.ok(at("Avancement") < at("Votre site, en vrai"), `frise avant aperçu (${etat})`);
    }
    // Sans aperçu, pas de cadre ; avec une question, la réponse est dans la carte.
    assert.doesNotMatch(rendre(createElement(ProjetPage, { id: "m1", initial: mission("building", { hasPreview: false }), onBack: () => undefined })), /Votre site, en vrai/);
    // Avec une question, « C'est bon » reste (accepter tel quel) et « Répondre » est secondaire, avec un champ facultatif.
    const avecQuestion = rendre(createElement(CarteMission, { mission: mission("ready", { question: "Quelle couleur ?" }), onUpdated: () => undefined }));
    assert.match(avecQuestion, /Quelle couleur ?[\s\S]*Répondre/);
    assert.match(avecQuestion, /C'est bon/);
    assert.deepEqual(erreurs, []);
  } finally {
    console.error = console_error;
  }
});

type Appel = { url: string; body: unknown };
async function avecReseau(run: (appels: Appel[]) => Promise<void>): Promise<void> {
  const fetch0 = globalThis.fetch;
  const appels: Appel[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    // Les modèles choisis accompagnent chaque réponse : vérifiés ici, puis retirés pour comparer le reste du corps.
    const { models, ...body } = (JSON.parse(String(init?.body ?? "null")) ?? {}) as Record<string, unknown>;
    assert.equal(typeof models, "object", "les modèles choisis partent avec la réponse");
    appels.push({ url, body });
    return new Response(JSON.stringify({ mission: mission("building") }), { status: 200 });
  }) as typeof fetch;
  try { await run(appels); } finally { globalThis.fetch = fetch0; }
}

const bouton = (libelle: string): { onClick: () => void } => {
  const b = ((globalThis as { __boutons?: { children: unknown; onClick: () => void }[] }).__boutons ?? [])
    .findLast((p) => [p.children].flat().includes(libelle));
  assert.ok(b, `bouton « ${libelle} » rendu`);
  return b;
};

test("« C'est bon » et « Reprendre » appellent la route de réponse avec le bon corps", async () => {
  await avecReseau(async (appels) => {
    rendre(createElement(CarteMission, { mission: mission("ready"), onUpdated: () => undefined }));
    bouton("C'est bon").onClick();
    rendre(createElement(CarteMission, { mission: mission("interrupted"), onUpdated: () => undefined }));
    bouton("Reprendre").onClick();
    rendre(createElement(CarteMission, { mission: mission("ready", { question: "Quelle couleur ?" }), onUpdated: () => undefined }));
    bouton("C'est bon").onClick(); // la question ne retire pas « C'est bon »
    bouton("Répondre").onClick();
    rendre(createElement(CarteMission, { mission: mission("failed"), onUpdated: () => undefined }));
    bouton("Réessayer").onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(appels, [
      { url: "/api/missions/m1/answer", body: { kind: "ok" } },
      { url: "/api/missions/m1/answer", body: { kind: "change", text: "continue" } },
      { url: "/api/missions/m1/answer", body: { kind: "ok" } },
      { url: "/api/missions/m1/answer", body: { kind: "reply", text: "Choisis à ma place" } },
      { url: "/api/missions/m1/answer", body: { kind: "change", text: "continue" } },
    ]);
  });
});

test("« Changer » envoie un changement avec le texte écrit ; un refus du serveur est dit tel quel", async () => {
  await avecReseau(async (appels) => {
    const r = await answer("m1", { kind: "change", text: "Plutôt en bleu" });
    assert.ok("mission" in r);
    assert.deepEqual(appels, [{ url: "/api/missions/m1/answer", body: { kind: "change", text: "Plutôt en bleu" } }]);
  });
  const fetch0 = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Un tour est déjà en cours." }), { status: 409 })) as typeof fetch;
  try { assert.deepEqual(await answer("m1", { kind: "ok" }), { error: "Un tour est déjà en cours." }); } finally { globalThis.fetch = fetch0; }
  // Les deux champs de changement (page et carte) envoient `{ kind: "change", text }`.
  assert.match(readFileSync(new URL("../components/claude/CarteMission.tsx", import.meta.url), "utf8"), /kind: "change", text: text\.trim\(\)/);
});

test("pendant le travail, « Changer » est grisé et dit pourquoi : le serveur refuserait le changement", () => {
  type Props = { children: unknown; disabled?: boolean; onClick?: () => void; "aria-describedby"?: string };
  const boutons = (): Props[] => ((globalThis as { __boutons?: Props[] }).__boutons ??= []);
  boutons().length = 0;
  const page = rendre(createElement(ProjetPage, { id: "m1", initial: mission("building"), onBack: () => undefined }));
  const changer = boutons().findLast((p) => p.children === "Changer");
  assert.ok(changer, "bouton « Changer » rendu");
  assert.equal(changer.disabled, true);
  assert.ok(changer.onClick === undefined, "aucun geste promis");
  assert.match(page, /Vous pourrez changer un choix quand le travail sera fini/);
  assert.ok(page.includes(`id="${changer["aria-describedby"]}"`), "l'explication est reliée au bouton");
  assert.doesNotMatch(page, /Le travail continue pendant ce temps|Ce que vous voulez à la place/);
});

test("phrase d'un échec : ni texte brut de l'IA, ni « écrivez continue » (le bouton suffit)", () => {
  assert.equal(
    phraseLisible("L'IA n'a pas pu terminer ce tour (Error: 429 quota). Votre projet est gardé ; écrivez « continue » pour réessayer."),
    "L'IA n'a pas pu terminer ce tour. Votre projet est gardé.",
  );
  assert.equal(phraseLisible("Le plafond de dépense du jour est atteint. Votre projet est gardé ; écrivez « continue » pour reprendre quand vous voulez."), "Le plafond de dépense du jour est atteint. Votre projet est gardé.");
  // Parenthèse imbriquée dans le texte brut de l'IA : rien ne doit réapparaître.
  assert.equal(
    phraseLisible("L'IA n'a pas pu terminer ce tour (Error: foo(bar) failed). Votre projet est gardé ; écrivez « continue » pour réessayer."),
    "L'IA n'a pas pu terminer ce tour. Votre projet est gardé.",
  );
  const m = mission("failed", { error: "L'IA n'a pas pu terminer ce tour (boom). Votre projet est gardé ; écrivez « continue » pour réessayer." });
  const carte = rendre(createElement(CarteMission, { mission: m, onUpdated: () => undefined }));
  assert.doesNotMatch(carte, /continue|boom/);
  assert.match(carte, /L'IA n'a pas pu terminer ce tour\. Votre projet est gardé\./);
  assert.equal((carte.match(/est gardé|était fait est gardé/g) ?? []).length, 1, "la phrase du serveur n'est pas répétée");
});

test("un état plus ancien ne remplace jamais un état plus récent du projet", () => {
  const ancien = mission("building", { updatedAt: "2026-12-03T10:05:00Z" });
  const recent = mission("ready", { updatedAt: "2026-12-03T10:09:00Z" });
  assert.equal(plusRecent(recent, ancien), recent, "lecture tardive ignorée");
  assert.equal(plusRecent(ancien, recent), recent);
  assert.equal(plusRecent(null, ancien), ancien);
  assert.equal(plusRecent(recent, { ...recent }).state, "ready");
});

test("remplaceePar survit à un événement ou une réponse plus récents, et un projet plus récent remplace celui-ci sans relecture", () => {
  const a = mission("ready", { remplaceePar: "m2", updatedAt: "2026-12-03T10:00:00Z" });
  const evenement = mission("ready", { updatedAt: "2026-12-03T10:09:00Z" }); // sans remplaceePar
  assert.equal(plusRecent(a, evenement).remplaceePar, "m2");
  assert.equal(plusRecent(evenement, a).remplaceePar, "m2");
  const seul = mission("ready", { startedAt: "2026-12-03T09:00:00Z" });
  const b = mission("building", { id: "m2", startedAt: "2026-12-03T10:00:00Z" });
  assert.equal(remplacePar(seul, b)!.remplaceePar, "m2");
  assert.equal(remplacePar(seul, { ...b, conversationId: "autre" }), seul, "autre discussion : rien ne change");
  assert.equal(remplacePar(b, seul), b, "un projet plus ancien ne remplace pas");
  assert.equal(remplacePar(seul, seul), seul);
});

test("la fenêtre « Confier un projet » dit « Confier à Boby »", () => {
  assert.match(readFileSync(new URL("../components/claude/ConfierDialog.tsx", import.meta.url), "utf8"), />Confier à Boby</);
});

test("aucun mot interdit dans les libellés des fichiers neufs", () => {
  const interdits = /\b(atelier|cage|sandbox|patch|run|docker|api|prompt|json|mission)s?\b/i;
  for (const f of ["ConfierDialog", "ProjetPage", "CarteMission"]) {
    const src = readFileSync(new URL(`../components/claude/${f}.tsx`, import.meta.url), "utf8")
      .replace(/^import .*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/ \/\/ .*$/gm, "");
    const libelles = [...src.matchAll(/"((?:[^"\\\n]|\\.)*)"|`([^`]*)`|(?<![=-])>\s*([^<>{}=;]+?)\s*</g)].map((m) => m[1] ?? m[2] ?? m[3]);
    assert.ok(libelles.length > 8, `${f} : libellés trouvés`);
    for (const l of libelles) {
      if (/^[a-z][\w.:-]*$/.test(l) || l.startsWith("/") || l.startsWith("${") || l.startsWith("boby.")) continue; // identifiants et adresses, pas des libellés
      assert.doesNotMatch(l, interdits, `${f} : « ${l} »`);
    }
    // Pas de style ancien dans les fichiers neufs.
    assert.doesNotMatch(src, /className="[^"]*\b(btn|bg-panel)\b|var\(--fg\)/, f);
  }
});

test("Accueil simple : trois blocs au plus avant « Tout voir »", () => {
  const html = rendre(createElement(HomeSimple, { waiting: createElement("section", null, "Vous attendent"), children: createElement("p", null, "le reste") }));
  const avant = html.slice(0, html.indexOf("<details"));
  assert.ok(avant.length > 0 && html.includes("Tout voir"));
  assert.equal((avant.match(/<section/g) ?? []).length, 3);
  assert.match(avant, /Confier un projet/);
  assert.match(avant, /Projets confiés/);
  // Rien ne vous attend : deux blocs seulement.
  const vide = rendre(createElement(HomeSimple, { waiting: null, children: null }));
  assert.equal((vide.slice(0, vide.indexOf("<details")).match(/<section/g) ?? []).length, 2);
});

test("Z6 : un projet remplacé ne montre ni aperçu ni téléchargement du projet plus récent, mais une phrase et un lien pour l'ouvrir", () => {
  const ouverts: string[] = [];
  (globalThis as { __boutons?: Array<{ children?: unknown; onClick?: () => void }> }).__boutons = [];
  const page = rendre(createElement(ProjetPage, { id: "m1", initial: mission("done", { remplaceePar: "m2" }), onBack: () => undefined, onOpen: (i: string) => ouverts.push(i) }));
  assert.doesNotMatch(page, /Votre site, en vrai|project\/preview|project\/download/);
  assert.match(page, /remplacé par un plus récent/);
  const lien = (globalThis as { __boutons?: Array<{ children?: unknown; onClick?: () => void }> }).__boutons!.find((b) => b.children === "Ouvrir le projet récent");
  lien!.onClick!();
  assert.deepEqual(ouverts, ["m2"]);
  assert.match(rendre(createElement(ProjetPage, { id: "m1", initial: mission("done"), onBack: () => undefined })), /Votre site, en vrai/, "sans remplaçant, l'aperçu reste");
});
