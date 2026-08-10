// Contraste AA en thème sombre (audit ticket unique 2026-08-10, P3 #43).
//
// Le ticket signale « textes secondaires, badges » sous le seuil AA. On mesure
// au lieu de juger à l'œil : ratio WCAG 2.1 entre la couleur calculée du texte
// et le premier fond opaque au-dessus de lui. Seuil 4.5:1, ramené à 3:1 pour
// le texte large (≥ 24px, ou ≥ 18.66px en gras) conformément à la norme.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

const SECTIONS = ["Discussions", "Runs agentiques", "Propositions", "Mémoire", "Réglages"];

let harness;

before(async () => {
  harness = await startHarness({ port: 8806 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Passe le thème en sombre et attend que la classe soit posée. */
async function passerEnSombre(page) {
  const deja = await page.evaluate(() => document.querySelector(".bclaude.dark") !== null);
  if (!deja) {
    await page.locator('button[aria-label="Passer en thème sombre"]').click();
    await page.waitForTimeout(400);
  }
  await page.waitForSelector(".bclaude.dark", { timeout: 5_000 });
}

/** Relève tous les textes visibles sous le seuil AA. */
async function releverContrastes(page) {
  return page.evaluate(() => {
    // L'app définit ses couleurs en oklch() et color-mix() : getComputedStyle
    // les renvoie TELLES QUELLES, pas en rgb(). Un parseur rgb() les rejette
    // toutes en silence et la mesure ne porte alors sur rien. On laisse le
    // navigateur peindre la couleur et on relit le pixel : sRGB garanti.
    const cv = document.createElement("canvas");
    cv.width = cv.height = 1;
    const c2 = cv.getContext("2d", { willReadFrequently: true });
    const parse = (couleur) => {
      if (!couleur) return null;
      c2.clearRect(0, 0, 1, 1);
      c2.fillStyle = "#000000";
      c2.fillStyle = couleur;
      c2.fillRect(0, 0, 1, 1);
      const d = c2.getImageData(0, 0, 1, 1).data;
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
      a: 1,
    });
    const ratio = (a, b) => {
      const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (l1 + 0.05) / (l2 + 0.05);
    };
    /** Premier fond opaque en remontant les ancêtres. */
    const fondDe = (el) => {
      let n = el;
      let acc = null;
      while (n && n !== document.documentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c.a > 0) {
          acc = acc ? melange(acc, c) : c;
          if (acc.a >= 0.999) return acc;
        }
        n = n.parentElement;
      }
      return acc ?? { r: 255, g: 255, b: 255, a: 1 };
    };

    const echecs = [];
    for (const el of document.querySelectorAll(".bclaude *")) {
      // Uniquement les nœuds portant leur propre texte visible.
      const texte = [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent.trim())
        .join(" ")
        .trim();
      if (!texte) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const s = getComputedStyle(el);
      if (s.visibility === "hidden" || s.opacity === "0") continue;
      // Les éléments réservés aux lecteurs d'écran ne sont pas vus.
      if (el.classList.contains("sr-only")) continue;
      // WCAG 1.4.3 exempte explicitement le texte d'un contrôle inactif : un
      // bouton grisé DOIT paraître grisé.
      if (el.closest("button:disabled, input:disabled, select:disabled, [aria-disabled='true']")) {
        continue;
      }

      const fg = parse(s.color);
      if (!fg || fg.a === 0) continue;
      const bg = fondDe(el);
      const couleurTexte = fg.a < 1 ? melange(fg, bg) : fg;
      const px = parseFloat(s.fontSize);
      const gras = parseInt(s.fontWeight, 10) >= 700;
      const seuil = px >= 24 || (gras && px >= 18.66) ? 3 : 4.5;
      const mesure = ratio(couleurTexte, bg);
      if (mesure < seuil) {
        echecs.push({
          texte: texte.slice(0, 40),
          classe: el.className?.toString().slice(0, 50) ?? "",
          ratio: Math.round(mesure * 100) / 100,
          seuil,
          px,
        });
      }
    }
    return echecs;
  });
}

describe("#43 contraste AA en thème sombre", () => {
  for (const section of SECTIONS) {
    it(`« ${section} » : tous les textes atteignent le seuil AA`, async () => {
      const { ctx, page } = await harness.newPage();
      try {
        await passerEnSombre(page);
        await page.getByRole("button", { name: section, exact: true }).first().click();
        await page.waitForTimeout(900);

        const echecs = await releverContrastes(page);
        const resume = echecs.map(
          (e) => `« ${e.texte} » (${e.classe}) ${e.ratio}:1 < ${e.seuil}:1 @${e.px}px`,
        );
        assert.deepEqual(resume, [], `textes sous le seuil AA dans « ${section} »`);
      } finally {
        await ctx.close();
      }
    });
  }
});
