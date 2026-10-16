// Interface v2, écran « Le bureau » : décor de saison (Halloween, Noël, hors saison), teintes de la scène de jour
// (lumière, PR 11) et mobile 390 px.
// Labo et données semées : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, canvasShot } from "./ui_v2_bureau_lab.mjs";

setupLab(8892);

describe("interface v2 — Le bureau", () => {
  it("décor de saison : Halloween du 24 au 31 octobre (heure de Paris), désactivable et mémorisé", async () => {
    const { ctx, page, errors } = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-10-28T19:12:00+01:00")) });
    try {
      const on = page.getByRole("button", { name: "Décor Halloween activé" });
      assert.equal(await on.getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: "Mettre en pause les animations" }).click();
      const a = await canvasShot(page);
      await on.click();
      await page.getByRole("button", { name: "Décor Halloween désactivé" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.bureau.events")), "0");
      assert.notEqual(await canvasShot(page), a, "citrouilles et toiles retirées");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
    const n = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-12-10T10:00:00+01:00")) });
    try {
      await n.page.getByRole("button", { name: "Décor de Noël activé" }).waitFor();
      assert.deepEqual(n.errors, []);
    } finally {
      await n.ctx.close();
    }
    const off = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-11-10T10:00:00+01:00")) });
    try {
      assert.equal(await off.page.getByRole("button", { name: "Décor de saison" }).getAttribute("aria-pressed"), "false");
      // Scène de jour (10 h à Paris) : aucun dégradé ni mélange, moins de 80 teintes sur toute la toile.
      await off.page.waitForTimeout(1_000);
      const hues = await off.page.locator(".v2-office canvas").evaluate((c) => {
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        const set = new Set();
        for (let i = 0; i < d.length; i += 4) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
        return set.size;
      });
      assert.ok(hues < 80, `${hues} teintes sur la scène de jour`);
    } finally {
      await off.ctx.close();
    }
  });
  it("mobile 390 px : liste d'abord, scène à l'échelle, rien ne déborde, cibles de 44 px", async () => {
    const { ctx, page, errors } = await openBureau({ width: 390, height: 844 });
    try {
      assert.equal(await page.locator(".v2-office").count(), 0, "liste par défaut sous 640 px");
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(await overflow(), false);
      for (const el of await page.locator(".v2-rrow, .v2-seg button, .v2-qbtn").all()) {
        const r = await el.boundingBox();
        assert.ok(r.height >= 44, `cible trop petite : ${r.height}`);
      }
      await page.getByRole("button", { name: "Scène" }).click();
      const canvas = await page.locator(".v2-office canvas").boundingBox();
      assert.ok(canvas.width <= 390 && canvas.width > 300);
      assert.equal(await overflow(), false);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
