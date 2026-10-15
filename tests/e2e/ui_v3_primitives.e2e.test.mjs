// Primitives v3 (vague 1.2a), mesurées sur la page d'échantillons `/?echantillons`
// contre le vrai serveur de labo, en clair puis en sombre : hauteurs, rayons,
// encres limitées aux jetons, pas de `title`, focus visible, contraste du bouton
// principal, chargement à largeur constante, contrôle segmenté au clavier.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

const css = readFileSync(new URL("../../src/web/styles/tokens.css", import.meta.url), "utf8");
/** Encres autorisées (rgb calculé) du bloc de thème qui commence par `selector`. */
function inks(selector) {
  const at = css.indexOf(`${selector},`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const hexes = Object.fromEntries([...body.matchAll(/--([\w-]+):\s*#([0-9A-Fa-f]{6});/g)].map((m) => [m[1], m[2]]));
  const names = ["text-1", "text-2", "text-3", "text-4", "accent", "accent-hover", "on-accent", "ok", "warn", "danger"];
  return names.map((n) => `rgb(${[0, 2, 4].map((i) => parseInt(hexes[n].slice(i, i + 2), 16)).join(", ")})`);
}
const THEMES = { light: inks(":root.v3"), dark: inks(':root.v3[data-theme="dark"]') };

const luminance = (rgb) => rgb.match(/\d+/g).slice(0, 3).map((v, i) => {
  const c = Number(v) / 255;
  return [0.2126, 0.7152, 0.0722][i] * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
}).reduce((a, b) => a + b);
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

let harness;
before(async () => { harness = await startHarness({ port: 8975 }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

// Les couleurs et l'anneau passent par des transitions de 100 ms : on mesure une fois finies.
const settle = (page) => page.waitForFunction(() => !document.getAnimations().some((a) => a instanceof CSSTransition));
const heights = (page, selector) => page.$$eval(selector, (els) => els.map((e) => e.getBoundingClientRect().height));

describe("interface v3 : primitives, partie A", () => {
  it("mesures, encres et clavier, en clair et en sombre", async () => {
    const { ctx, page } = await harness.newPage({ path: "/?echantillons", readySelector: "[data-echantillons]" });
    try {
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") await page.getByRole("button", { name: "Passer en thème sombre" }).click();
        await page.waitForFunction((t) => document.documentElement.dataset.theme === t && document.documentElement.classList.contains("v3"), theme);
        await settle(page);

        for (const [selector, px] of [
          ['[data-slot="button"][data-size="sm"]', 28], ['[data-slot="button"][data-size="md"]', 32], ['[data-slot="button"][data-size="lg"]', 40],
          ['[data-slot="icon-button"][data-size="sm"]', 28], ['[data-slot="icon-button"][data-size="md"]', 32],
          ['[data-slot="input"]', 32], ['[data-slot="badge"]', 20], ['[data-slot="status-dot"]', 6], ['[data-slot="kbd"]', 18],
        ]) {
          const hs = await heights(page, selector);
          assert.ok(hs.length > 0, selector);
          assert.deepEqual(hs, hs.map(() => px), `${theme} ${selector}`);
        }
        assert.deepEqual(await heights(page, '[data-slot="segmented-control"] [role="radio"]'), [26, 26, 26, 26, 26]);

        const radii = await page.$$eval("[data-echantillons] *", (els) => [...new Set(els.map((e) => getComputedStyle(e).borderTopLeftRadius))]);
        for (const r of radii) assert.ok(["0px", "4px", "6px", "8px", "12px", "50%"].includes(r), `${theme} rayon ${r}`);
        const dots = await page.$$eval('[data-slot="status-dot"]', (els) => els.map((e) => getComputedStyle(e).borderRadius));
        assert.deepEqual(dots, dots.map(() => "50%"));

        const colors = await page.$$eval("[data-echantillons], [data-echantillons] *", (els) => [...new Set(els.map((e) => getComputedStyle(e).color))]);
        for (const c of colors) assert.ok(THEMES[theme].includes(c), `${theme} encre hors jetons : ${c}`);
        assert.equal(await page.locator("[title]").count(), 0, "aucun title natif");

        const primary = page.getByRole("button", { name: "Approuver" });
        const [fg, bg] = await primary.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]);
        assert.ok(contrast(fg, bg) >= 4.5, `${theme} contraste du bouton principal ${contrast(fg, bg).toFixed(2)}`);

        // Texte informatif à 4,5:1 : badges et placeholders.
        const pairs = await page.$$eval('[data-slot="badge"], [data-slot="input"]:not(:disabled)[placeholder], [data-slot="textarea"][placeholder]', (els) =>
          els.map((e) => [e.textContent || e.placeholder, getComputedStyle(e, e.placeholder ? "::placeholder" : null).color, getComputedStyle(e).backgroundColor]));
        assert.ok(pairs.length >= 6);
        for (const [name, ink, ground] of pairs) assert.ok(contrast(ink, ground) >= 4.5, `${theme} « ${name} » ${contrast(ink, ground).toFixed(2)}`);
      }

      // Focus clavier : la première tabulation atteint le bouton de thème, anneau accent visible.
      await page.mouse.click(1, 1);
      await page.keyboard.press("Tab");
      await settle(page);
      const ring = await page.evaluate(() => {
        const e = document.activeElement;
        return { name: e.textContent, visible: e.matches(":focus-visible"), shadow: getComputedStyle(e).boxShadow };
      });
      assert.equal(ring.name, "Passer en thème clair");
      assert.ok(ring.visible && ring.shadow.includes(THEMES.dark[4]), `anneau de focus : ${ring.shadow}`);

      // Un bouton ne soumet jamais un formulaire par défaut.
      const types = await page.$$eval('[data-slot="button"], [data-slot="icon-button"]', (els) => [...new Set(els.map((e) => e.getAttribute("type")))]);
      assert.deepEqual(types, ["button"]);

      // Erreur de champ : reliée au champ en plus de la description de l'appelant.
      const adresse = page.getByRole("textbox", { name: "Adresse" });
      const describedBy = (await adresse.getAttribute("aria-describedby")).split(" ");
      assert.equal(describedBy[0], "aide-adresse");
      assert.equal(await page.locator(`[id="${describedBy[1]}"]`).textContent(), "Cette adresse est incomplète.");
      assert.equal(await adresse.getAttribute("aria-invalid"), "true");
      // Même racine avec ou sans erreur : la mise en page ne saute pas à la validation.
      const roots = await page.$$eval('[data-slot="input"], [data-slot="textarea"]', (els) => [...new Set(els.map((e) => e.parentElement.dataset.slot))]);
      assert.deepEqual(roots, ["field"]);

      // Chargement : même largeur, occupé, désactivé, nom accessible gardé.
      const loadingButton = page.getByTestId("bouton-chargement");
      const before = await loadingButton.evaluate((e) => e.getBoundingClientRect().width);
      await page.getByTestId("bascule-chargement").click();
      await page.waitForSelector('[data-testid="bouton-chargement"][aria-busy="true"]:disabled');
      assert.equal(await loadingButton.evaluate((e) => e.getBoundingClientRect().width), before);
      assert.equal(await page.getByRole("button", { name: "Enregistrer les réglages" }).getAttribute("aria-busy"), "true");

      // Contrôle segmenté : une seule tabulation, flèches gauche/droite (avec retour au bout).
      const filtre = page.getByRole("radiogroup", { name: "Filtre" });
      const checked = () => filtre.locator('[aria-checked="true"]').textContent();
      const focused = () => page.evaluate(() => document.activeElement.textContent);
      await filtre.getByRole("radio", { name: "Tout" }).focus();
      assert.deepEqual(await filtre.getByRole("radio").evaluateAll((els) => els.map((e) => e.tabIndex)), [0, -1, -1]);
      await page.keyboard.press("ArrowRight");
      assert.equal(await checked(), "Actions");
      assert.equal(await focused(), "Actions");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await checked(), "Questions");
      assert.equal(await focused(), "Questions");
      await page.keyboard.press("ArrowDown");
      assert.equal(await checked(), "Tout", "Bas : suivante, avec retour au début");
      await page.keyboard.press("ArrowUp");
      assert.equal(await checked(), "Questions", "Haut : précédente");
      await page.keyboard.press("Alt+ArrowLeft");
      assert.equal(await checked(), "Questions", "Alt+flèche reste au navigateur");
    } finally {
      await ctx.close();
    }
  });
});
