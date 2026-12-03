// Tests e2e d'accessibilité (audit ticket unique 2026-08-10, P2 #26–#29, #31).
//
// Chacun de ces tests ÉCHOUE sans le correctif correspondant :
//   #26 aucune vue ne portait de <h1> unique (7 panneaux sur 12 n'avaient aucun
//       titre de niveau 1, et le fil de conversation non plus) ;
//   #27 la colonne centrale du shell était un <div> : pas de landmark <main> ;
//   #28 les toasts (erreurs, cooldowns, commandes inconnues) et l'état de
//       génération n'étaient annoncés par aucune région live ;
//   #29 le composer, la recherche du Catalogue, la recherche Mémoire et le
//       champ « dossier autorisé » n'avaient qu'un placeholder.
//
// #31 (focus clavier visible) est une NON-RÉGRESSION : l'anneau existait déjà
// (`.bclaude :focus-visible`, claude.css). Le ticket le disait supprimé — il ne
// l'était pas. Le test le verrouille.
//
// Lancer : npm run test:e2e   (nécessite `npx playwright install chromium`)

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

const NAV_SECTIONS = [
  "Discussions",
  "Studio",
  "Projets",
  "Missions",
  "Runs agentiques",
  "Propositions",
  "Catalogue",
  "Connecteurs",
  "Ordres de travail",
  "Atelier",
  "Mémoire",
  "Routines",
  "Réglages",
];

let harness;

before(async () => {
  harness = await startHarness({ port: 8802 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("#26 titre de vue", () => {
  it("chaque section affiche exactement un <h1>", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const defauts = [];
      for (const label of NAV_SECTIONS) {
        await goTo(page, label);
        await page.waitForTimeout(600);
        const h1 = await page.evaluate(() =>
          [...document.querySelectorAll("h1")].map((h) => h.textContent?.trim() ?? ""),
        );
        if (h1.length !== 1) defauts.push(`${label} → ${h1.length} <h1> (${h1.join(" | ")})`);
      }
      assert.deepEqual(defauts, [], "chaque vue doit porter un titre de niveau 1 et un seul");
    } finally {
      await ctx.close();
    }
  });

  it("le fil de conversation garde un <h1> une fois des messages affichés", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: /^Nouvelle demande/ }).first().click();
      await page.waitForTimeout(1000);
      const textarea = page.locator(".bclaude__dock textarea").first();
      await textarea.click();
      await textarea.fill("bonjour");
      await page.keyboard.press("Enter");
      await page.waitForSelector("text=bonjour", { timeout: 20_000 });

      const count = await page.evaluate(() => document.querySelectorAll("h1").length);
      assert.equal(count, 1, "l'état vide n'est pas le seul écran à devoir être titré");
    } finally {
      await ctx.close();
    }
  });
});

describe("#27 landmarks", () => {
  for (const label of ["Discussions", "Catalogue", "Réglages"]) {
    it(`« ${label} » expose main / nav / header`, async () => {
      const { ctx, page } = await harness.newPage();
      try {
        await goTo(page, label);
        await page.waitForTimeout(700);
        const marks = await page.evaluate(() => ({
          main: document.querySelectorAll("main, [role=main]").length,
          nav: document.querySelectorAll("nav, [role=navigation]").length,
          header: document.querySelectorAll("header, [role=banner]").length,
        }));
        assert.equal(marks.main, 1, "il faut un landmark principal, et un seul");
        assert.ok(marks.nav >= 1, "la navigation doit être un landmark");
        assert.ok(marks.header >= 1, "l'en-tête doit être un landmark");
      } finally {
        await ctx.close();
      }
    });
  }
});

describe("#28 régions live", () => {
  it("un toast d'erreur atterrit dans une région annoncée", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: /^Nouvelle demande/ }).first().click();
      await page.waitForTimeout(900);

      const textarea = page.locator(".bclaude__dock textarea").first();
      await textarea.click();
      // Commande inconnue → pushAlert(), le chemin commun de TOUTES les erreurs.
      await textarea.fill("/commande-qui-nexiste-pas");
      await page.keyboard.press("Enter");
      await page.locator(".alert", { hasText: /Commande inconnue/ }).waitFor({ timeout: 10_000 });

      const annonce = await page.evaluate(() => {
        const toast = [...document.querySelectorAll(".alert")].find((el) => /Commande inconnue/.test(el.textContent ?? ""));
        const region = toast?.closest("[aria-live]");
        return { texte: toast?.textContent ?? "", live: region?.getAttribute("aria-live") ?? null };
      });
      assert.match(annonce.texte, /Commande inconnue/);
      assert.ok(
        annonce.live === "polite" || annonce.live === "assertive",
        `le toast doit vivre dans une région aria-live (mesuré : ${annonce.live})`,
      );
    } finally {
      await ctx.close();
    }
  });

  it("l'état de génération est exposé à la synthèse vocale", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.waitForTimeout(600);
      // La région doit exister AVANT la génération : une région insérée en même
      // temps que son contenu n'est pas annoncée par un lecteur d'écran.
      const permanente = await page.evaluate(
        () => document.querySelector(".bclaude__live-status[aria-live]") !== null,
      );
      assert.ok(permanente, "la région de statut de génération doit être montée en permanence");
    } finally {
      await ctx.close();
    }
  });
});

describe("#29 champs étiquetés", () => {
  for (const section of ["Discussions", "Catalogue", "Mémoire", "Réglages"]) {
    it(`« ${section} » : tous les champs visibles ont un nom accessible`, async () => {
      const { ctx, page } = await harness.newPage();
      try {
        // Interface complète montée = réglages d'affichage lus. Ouvrir « Réglages » avant
        // met cette lecture en pause et laisse l'ancienne interface, sans champ (CI : « vu 0 »).
        await page.getByRole("navigation", { name: "Espaces" }).waitFor();
        await goTo(page, section);
        await page.waitForTimeout(900);

        const resultat = await page.evaluate(() => {
          // Nom accessible, dans l'esprit d'ACCNAME mais réduit à ce qui sert
          // ici. Le placeholder est volontairement EXCLU : c'est précisément le
          // défaut #29 (il disparaît à la saisie et n'est pas un label).
          const nameOf = (el) => {
            const aria = el.getAttribute("aria-label");
            if (aria && aria.trim()) return aria.trim();
            const by = el.getAttribute("aria-labelledby");
            if (by) {
              const txt = by
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent ?? "")
                .join(" ")
                .trim();
              if (txt) return txt;
            }
            if (el.id) {
              const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (lab && lab.textContent.trim()) return lab.textContent.trim();
            }
            const wrapping = el.closest("label");
            if (wrapping && wrapping.textContent.trim()) return wrapping.textContent.trim();
            const title = el.getAttribute("title");
            if (title && title.trim()) return title.trim();
            return "";
          };
          const champs = [
            ...document.querySelectorAll(
              "input:not([type=hidden]):not([type=button]):not([type=submit]), textarea, select",
            ),
          ].filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
          return {
            total: champs.length,
            anonymes: champs
              .filter((el) => !nameOf(el))
              .map(
                (el) =>
                  `${el.tagName.toLowerCase()}[${el.type ?? ""}] placeholder="${el.placeholder ?? ""}"`,
              ),
          };
        });

        assert.ok(
          resultat.total >= 1,
          `précondition : au moins un champ attendu dans « ${section} », vu ${resultat.total}`,
        );
        assert.deepEqual(resultat.anonymes, [], `champs sans nom accessible dans « ${section} »`);
      } finally {
        await ctx.close();
      }
    });
  }
});

describe("#31 focus clavier (non-régression)", () => {
  it("l'élément focalisé au clavier porte un indicateur visible", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.waitForTimeout(600);
      const invisibles = [];
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        const etat = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const s = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            cls: el.className?.toString().slice(0, 60) ?? "",
            outlineStyle: s.outlineStyle,
            outlineWidth: s.outlineWidth,
            boxShadow: s.boxShadow,
          };
        });
        if (!etat) continue;
        const anneau =
          (etat.outlineStyle !== "none" && parseFloat(etat.outlineWidth) > 0) ||
          (etat.boxShadow && etat.boxShadow !== "none");
        if (!anneau) invisibles.push(`${etat.tag}.${etat.cls}`);
      }
      assert.deepEqual(invisibles, [], "chaque élément atteint au clavier doit se voir");
    } finally {
      await ctx.close();
    }
  });
});
