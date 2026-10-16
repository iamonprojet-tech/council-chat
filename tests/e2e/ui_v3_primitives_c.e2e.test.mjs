// Primitives v3, partie C (vague 1.2c), sur la page d'échantillons `/?echantillons` :
// toasts (deux places, trois visibles + « +N », jamais sur la zone de saisie,
// au bureau et au téléphone) ; squelette (après 150 ms, sans le mot
// « Chargement »), état vide et état d'erreur (cause, reprises, détails repliés).

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 8977 }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

const box = (locator) => locator.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, radius: getComputedStyle(e).borderTopLeftRadius };
});
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const settle = (page) => page.waitForFunction(() => !document.getAnimations().some((a) => ["v3-pop-in", "v3-fade-in"].includes(a.animationName)));

describe("interface v3 : primitives, partie C", () => {
  it("toasts : deux places, trois visibles, jamais sur la zone de saisie (bureau et téléphone)", async () => {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const { ctx, page } = await harness.newPage({ width, height, path: "/?echantillons", readySelector: "[data-echantillons]" });
      try {
        const zone = await box(page.locator("[data-zone-saisie]"));
        for (let i = 0; i < 5; i += 1) await page.getByRole("button", { name: "Afficher une réussite" }).click();
        await page.getByRole("button", { name: "Afficher une erreur" }).click();
        await settle(page);
        const bas = page.getByRole("status").filter({ has: page.locator('[data-slot="toast"]') });
        assert.equal(await bas.locator('[data-slot="toast"]').count(), 3, `${width} : trois visibles`);
        assert.equal(await bas.getByText("+2", { exact: true }).count(), 1, `${width} : le reste compté`);
        for (const t of await bas.locator('[data-slot="toast"]').all()) {
          const r = await box(t);
          assert.ok(!overlaps(r, zone) && r.bottom <= zone.top, `${width} : toast sur la zone de saisie ${JSON.stringify(r)}`);
          assert.ok(r.right <= width - 16 + 0.5 && r.radius === "8px", `${width} : en bas à droite, rayon 8`);
        }
        const haut = await box(page.getByRole("alert").locator('[data-slot="toast"]'));
        assert.ok(haut.top >= 48 && haut.bottom < zone.top, `${width} : erreur en haut`);
        assert.ok(Math.abs((haut.left + haut.right) / 2 - width / 2) < 1, `${width} : erreur centrée`);
        assert.equal(await page.locator("[title]").count(), 0, "aucun title natif");
        await page.getByRole("alert").filter({ has: page.locator('[data-slot="toast"]') }).getByRole("button", { name: "Fermer" }).click();
        assert.equal(await page.getByText("Codex ne répond pas.", { exact: true }).count(), 1, "l'erreur du toast se ferme à la main ; reste celle de l'état d'erreur");
        // Un message sans coupure reste dans le toast, sans couvrir ses boutons.
        await page.getByRole("button", { name: "Afficher un message long" }).click();
        const long = page.locator('[data-slot="toast"]').filter({ hasText: "Empreinte refusée" });
        const [carte, texte, fermer] = await Promise.all([box(long), box(long.locator("span").first()), box(long.getByRole("button", { name: "Fermer" }))]);
        const deborde = await long.locator("span").first().evaluate((e) => e.scrollWidth - e.clientWidth);
        assert.ok(carte.right <= width - 16 + 0.5 && texte.right <= fermer.left && deborde <= 0, `${width} : message long ${JSON.stringify({ carte, texte, fermer, deborde })}`);
      } finally {
        await ctx.close();
      }
    }
  });

  it("squelette, état vide, état d'erreur", async () => {
    const { ctx, page } = await harness.newPage({ path: "/?echantillons", readySelector: "[data-echantillons]" });
    try {
      const squelette = page.getByTestId("squelette");
      const blocs = squelette.locator('[data-slot="skeleton"]');
      assert.equal(await blocs.count(), 6);
      const styles = await blocs.evaluateAll((els) => els.map((e) => [getComputedStyle(e).animationName, getComputedStyle(e).animationDelay, e.getAttribute("aria-hidden")].join(" ")));
      assert.deepEqual([...new Set(styles)], ["v3-appear, v3-pulse 0.15s, 0.15s true"], "apparition après 150 ms, puis pulsation");
      assert.equal(await squelette.getAttribute("aria-busy"), "true");
      assert.doesNotMatch(await page.locator("body").innerText(), /chargement…|^chargement$/im);
      assert.equal(await squelette.locator(".flex").first().evaluate((e) => e.getBoundingClientRect().height), 44, "ligne de 44 px");

      const vide = page.locator('[data-slot="empty-state"]');
      assert.equal(await vide.getByText("Rien à valider.").evaluate((e) => getComputedStyle(e).fontSize), "13px");
      await vide.getByRole("button", { name: "Régler les notifications" }).waitFor();

      const erreur = page.locator('[data-slot="error-state"]');
      assert.equal(await erreur.getAttribute("role"), "alert");
      assert.equal(await erreur.getByRole("button").count(), 2, "actions de reprise");
      const details = erreur.getByText("HTTP 504 après 30 s (codex, tâche 1842)");
      assert.equal(await details.isVisible(), false, "détails repliés");
      await erreur.getByText("Détails").focus();
      await page.keyboard.press("Enter");
      assert.equal(await details.isVisible(), true, "détails dépliés au clavier");
    } finally {
      await ctx.close();
    }
  });
});
