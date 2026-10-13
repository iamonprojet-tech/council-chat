// Tests e2e de la bande P3 « design » (audit ticket unique 2026-08-10,
// #44, #45, #47). Le contraste (#43) a son propre fichier, la mise en page
// responsive (#41/#42) aussi.
//
//   #44 hiérarchie typographique trop plate : le titre d'un écran s'affichait
//       à la taille du corps de texte, et chaque panneau avait la sienne ;
//   #45 badges de statut : l'Atelier peignait les siens en aplat plein avec un
//       texte clair, hors de la palette commune ;
//   #47 les actions destructives n'avaient pas toutes icône ET libellé.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8813 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("#44 hiérarchie typographique", () => {
  const SECTIONS = ["Missions", "Runs agentiques", "Propositions", "Atelier", "Réglages"];

  it("le titre d'un écran se distingue du corps de texte, à taille identique partout", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const tailles = [];
      for (const label of SECTIONS) {
        await page.getByRole("button", { name: label, exact: true }).first().click();
        await page.waitForTimeout(600);
        const m = await page.evaluate(() => {
          const h1 = document.querySelector("h1");
          if (!h1) return null;
          return {
            titre: parseFloat(getComputedStyle(h1).fontSize),
            corps: parseFloat(getComputedStyle(document.querySelector(".bclaude")).fontSize),
          };
        });
        if (m) tailles.push({ label, ...m });
      }

      assert.ok(tailles.length >= 4, `précondition : titres relevés (${tailles.length})`);
      const plats = tailles.filter((t) => t.titre <= t.corps * 1.2);
      assert.deepEqual(
        plats.map((t) => `${t.label} : titre ${t.titre}px pour un corps à ${t.corps}px`),
        [],
        "un titre d'écran doit se voir comme tel",
      );

      const distinctes = [...new Set(tailles.map((t) => t.titre))];
      assert.equal(
        distinctes.length, 1,
        `tous les écrans doivent titrer à la même taille (vu : ${tailles.map((t) => `${t.label}=${t.titre}`).join(", ")})`,
      );
    } finally {
      await ctx.close();
    }
  });
});

describe("#45 palette des badges de statut", () => {
  it("les variantes puisent dans les mêmes tokens sémantiques et restent lisibles", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const mesures = await page.evaluate(() => {
        const racine = document.querySelector(".bclaude");
        const cv = document.createElement("canvas");
        cv.width = cv.height = 1;
        const g = cv.getContext("2d", { willReadFrequently: true });
        const px = (c) => {
          g.clearRect(0, 0, 1, 1);
          g.fillStyle = "#000";
          g.fillStyle = c;
          g.fillRect(0, 0, 1, 1);
          const d = g.getImageData(0, 0, 1, 1).data;
          return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
        };
        const lin = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
        const melange = (fg, bg) => ({
          r: fg.r * fg.a + bg.r * (1 - fg.a),
          g: fg.g * fg.a + bg.g * (1 - fg.a),
          b: fg.b * fg.a + bg.b * (1 - fg.a),
        });
        const ratio = (a, b) => {
          const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
          return (x + 0.05) / (y + 0.05);
        };
        const fondPage = px(getComputedStyle(racine).backgroundColor);

        return ["ok", "busy", "err", "idle"].map((v) => {
          const el = document.createElement("span");
          el.className = `status-badge status-badge--${v}`;
          el.textContent = "test";
          racine.appendChild(el);
          const s = getComputedStyle(el);
          const texte = px(s.color);
          const fond = melange(px(s.backgroundColor), fondPage);
          const out = {
            v,
            couleur: s.color,
            radius: s.borderTopLeftRadius,
            ratio: Math.round(ratio(texte, fond) * 100) / 100,
          };
          el.remove();
          return out;
        });
      });

      // Une variante non définie rendrait une couleur de texte identique aux
      // autres : la palette doit vraiment distinguer les états.
      const couleurs = new Set(mesures.map((m) => m.couleur));
      assert.equal(couleurs.size, 4, `4 états, 4 couleurs attendues : ${[...couleurs].join(" | ")}`);

      // Même forme pour tous.
      assert.equal(new Set(mesures.map((m) => m.radius)).size, 1, "même rayon pour toutes les variantes");

      // Et lisibles : c'est ce que l'aplat plein de l'Atelier ne garantissait pas.
      const illisibles = mesures.filter((m) => m.ratio < 4.5).map((m) => `${m.v} → ${m.ratio}:1`);
      assert.deepEqual(illisibles, [], "chaque badge doit atteindre le seuil AA");
    } finally {
      await ctx.close();
    }
  });
});

describe("#47 actions destructives", () => {
  it("« Archiver » porte une icône en plus de son libellé", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: /Nouvelle conversation/ }).first().click();
      await page.waitForTimeout(1000);

      await page.locator(".bclaude__conv-menu-btn").first().click();
      await page.waitForTimeout(400);

      const entree = await page.evaluate(() => {
        const b = [...document.querySelectorAll('.bclaude__conv-menu-pop button')]
          .find((x) => /Archiver/.test(x.textContent ?? ""));
        if (!b) return null;
        return { texte: b.textContent.trim(), icones: b.querySelectorAll("svg").length };
      });

      assert.ok(entree, "l'entrée « Archiver » doit exister dans le menu");
      assert.match(entree.texte, /Archiver/, "le libellé doit rester écrit");
      assert.equal(entree.icones, 1, "une action destructive doit aussi porter une icône");
    } finally {
      await ctx.close();
    }
  });
});
