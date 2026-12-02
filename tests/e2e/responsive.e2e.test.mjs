// Tests e2e responsive (audit ticket unique 2026-08-10, P3 #41 et #42).
//
//   #41 mobile 420 px : header cassé, chevauchements, pas de tiroir pour la
//       sidebar. Une passe précédente a traité 390 et 430 px ; 420 tombe entre
//       les deux breakpoints et n'avait jamais été mesuré.
//   #42 tablette 768–1024 px : aucun palier. Entre 900 px (fin des règles
//       mobiles) et le confort desktop, la colonne centrale est écrasée dès
//       que le panneau système est ouvert.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert, goTo } from "./nav.mjs";

/** Largeur minimale sous laquelle une colonne de lecture n'a plus de sens. */
const LARGEUR_LISIBLE_MIN = 320;

let harness;

before(async () => {
  harness = await startHarness({ port: 8805 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Mesures communes de mise en page à une largeur donnée. */
async function mesurer(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width };
    };
    return {
      debordement: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      dispo: document.documentElement.clientWidth,
      main: box(".bclaude__main"),
      side: box(".bclaude__side"),
      dock: box(".bclaude__dock-inner"),
      top: box(".bclaude__top"),
      headerStart: box(".v2-tbar__title") ?? box(".bclaude__search"),
      actions: box(".v2-tbar__end") ?? box(".bclaude__top-actions"),
      sys: box(".bclaude__sys"),
    };
  });
}

describe("#41 mobile 420 px", () => {
  it("aucun débordement horizontal et rien ne chevauche dans le header", async () => {
    const { ctx, page } = await harness.newPage({ width: 420, height: 844 });
    try {
      const m = await mesurer(page);
      assert.ok(m.debordement <= 1, `débordement de ${m.debordement}px`);
      // Le titre du shell courant (la recherche dans le shell historique) doit laisser les actions de droite accessibles.
      assert.ok(
        m.headerStart.right <= m.actions.left + 1,
        `le début de la barre (droite ${m.headerStart.right}) chevauche les actions (gauche ${m.actions.left})`,
      );
      assert.ok(m.headerStart.bottom <= m.top.bottom + 1, "le titre ou la recherche déborde du header");
    } finally {
      await ctx.close();
    }
  });

  it("la sidebar est un tiroir : fermée par défaut, ouverte au hamburger", async () => {
    const { ctx, page } = await harness.newPage({ width: 420, height: 844 });
    try {
      const ferme = await mesurer(page);
      assert.ok(
        ferme.side.right <= 1,
        `le tiroir doit être hors écran au repos (bord droit à ${ferme.side.right})`,
      );
      // Le contenu occupe donc toute la largeur.
      assert.ok(
        ferme.main.width >= ferme.dispo - 1,
        `la colonne centrale doit occuper l'écran (${ferme.main.width} sur ${ferme.dispo})`,
      );

      await page.locator(".bclaude__menu-btn").click();
      await page.waitForTimeout(500);
      const ouvert = await mesurer(page);
      assert.ok(ouvert.side.right > 100, "le tiroir doit s'ouvrir au hamburger");

      // Et se refermer au tap sur le fond. On tape à DROITE du tiroir : le
      // centre géométrique du fond tombe sous le tiroir, qui est au-dessus.
      await page.mouse.click(400, 500);
      await page.waitForTimeout(500);
      const refeme = await mesurer(page);
      assert.ok(refeme.side.right <= 1, "le tiroir doit se refermer au tap sur le fond");
    } finally {
      await ctx.close();
    }
  });

  it("le composer reste au-dessus du bas de l'écran, sans recouvrement", async () => {
    const { ctx, page } = await harness.newPage({ width: 420, height: 844 });
    try {
      await goTo(page, "Discussions");
      await page.locator(".bclaude__dock textarea").waitFor();
      const m = await mesurer(page);
      assert.ok(m.dock, "le composer doit être présent");
      assert.ok(m.dock.width >= LARGEUR_LISIBLE_MIN - 40, `composer trop étroit : ${m.dock.width}px`);
      assert.ok(m.dock.bottom <= 844 + 1, "le composer déborde sous l'écran");
    } finally {
      await ctx.close();
    }
  });
});

describe("#41/#42 les 12 sections tiennent dans l'écran", () => {
  const SECTIONS = [
    "Discussions", "Studio", "Projets", "Missions", "Runs agentiques", "Propositions",
    "Catalogue", "Connecteurs", "Ordres de travail", "Atelier", "Mémoire", "Réglages",
  ];

  for (const width of [420, 820, 1024]) {
    it(`à ${width}px : aucune section ne déborde horizontalement`, async () => {
      const { ctx, page } = await harness.newPage({ width, height: 900 });
      try {
        const defauts = [];
        for (const label of SECTIONS) {
          await goTo(page, label);
          await page.waitForTimeout(500);
          const d = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          if (d > 1) defauts.push(`${label} déborde de ${d}px`);
        }
        assert.deepEqual(defauts, [], `sections en débordement à ${width}px`);
      } finally {
        await ctx.close();
      }
    });
  }
});

async function ouvrirPanneauSysteme(page) {
  await expert(page);
  const menu = page.getByRole("button", { name: "Ouvrir le menu" });
  if (await menu.isVisible() && await menu.getAttribute("aria-expanded") === "true") {
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Afficher le panneau système" }).click();
  await page.getByRole("button", { name: "Masquer le panneau système" }).waitFor();
}

describe("#42 la mise en page ne doit pas se dégrader en s'élargissant", () => {
  /** Colonne de lecture, panneau système ouvert, à une largeur donnée. */
  async function colonneAvecPanneauSysteme(width) {
    const { ctx, page } = await harness.newPage({ width, height: 900 });
    try {
      await ouvrirPanneauSysteme(page);
      await page.waitForTimeout(500);
      return await page.evaluate(() =>
        Math.round(document.querySelector(".bclaude__main").getBoundingClientRect().width),
      );
    } finally {
      await ctx.close();
    }
  }

  it("aucune largeur ne réduit la colonne sous la référence lisible tablette", async () => {
    // Le défaut historique était 412px à 1024px, contre environ 607px de
    // lecture utile à 900px. Depuis que la navigation 900px est off-canvas,
    // `.bclaude__main` mesure tout le viewport (900px) : comparer ce conteneur
    // brut à un desktop avec sidebar serait une comparaison de structures
    // différentes. On fige donc la vraie exigence UX issue de la mesure :
    // conserver au moins 600px de colonne avec le panneau système ouvert.
    const reference = 600;
    const mesures = [{ w: 900, col: await colonneAvecPanneauSysteme(900) }];
    for (const w of [1024, 1100, 1280]) {
      mesures.push({ w, col: await colonneAvecPanneauSysteme(w) });
    }

    const pires = mesures.filter((m) => m.col < reference).map((m) => `${m.w}px → ${m.col}px`);
    assert.deepEqual(
      pires, [],
      `référence 900px = ${reference}px ; mesures : ${mesures.map((m) => `${m.w}=${m.col}`).join(", ")}`,
    );
  });
});

describe("#42 tablette 768–1024 px", () => {
  for (const width of [768, 900, 1024]) {
    it(`à ${width}px : pas de débordement, colonne centrale lisible`, async () => {
      const { ctx, page } = await harness.newPage({ width, height: 900 });
      try {
        const m = await mesurer(page);
        assert.ok(m.debordement <= 1, `débordement de ${m.debordement}px à ${width}px`);
        assert.ok(
          m.main.width >= LARGEUR_LISIBLE_MIN,
          `colonne centrale à ${Math.round(m.main.width)}px, seuil ${LARGEUR_LISIBLE_MIN}px`,
        );
      } finally {
        await ctx.close();
      }
    });

    it(`à ${width}px : le panneau système n'écrase pas le contenu`, async () => {
      const { ctx, page } = await harness.newPage({ width, height: 900 });
      try {
        // Ouvre le panneau système (icône statistiques du header).
        await ouvrirPanneauSysteme(page);
        await page.waitForTimeout(500);

        const m = await mesurer(page);
        assert.ok(m.debordement <= 1, `débordement de ${m.debordement}px panneau ouvert`);
        assert.ok(
          m.main.width >= LARGEUR_LISIBLE_MIN,
          `panneau système ouvert : colonne centrale réduite à ${Math.round(m.main.width)}px`,
        );
      } finally {
        await ctx.close();
      }
    });
  }
});
