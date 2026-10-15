// Interface v2, « Le bureau » : bulles d'action réelles (Bureau v3, PR 2). Une IA lit, écrit,
// demande un accord, est refusée, livre ; bulle à jour en moins de 300 ms, aucun chevauchement,
// « Qui fait quoi » à jour sans attendre la scène (mouvement réduit : ui_v2_bureau.e2e).
// Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, playScenario, tag, row } from "./ui_v2_bureau_lab.mjs";

setupLab(8891);

const bubbleIs = (page, key, text) => page.waitForFunction(([k, t]) => {
  const el = document.querySelector(`.v2-otag[data-agent="${k}"]`);
  return el !== null && el.parentElement.previousElementSibling.textContent.startsWith(t);
}, [key, text], { timeout: 2_000, polling: "raf" });
/** Paires de bulles visibles qui se recouvrent. */
const overlapCount = (page) => page.evaluate(() => {
  const rs = [...document.querySelectorAll(".v2-obub")].filter((el) => !el.hidden && el.style.opacity !== "0").map((el) => el.getBoundingClientRect());
  return rs.flatMap((a, i) => rs.slice(i + 1).filter((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)).length;
});

describe("interface v2 — Le bureau, bulles d'action", () => {
  it("scénario réel : bulle à jour en moins de 300 ms, aucun chevauchement, liste fermée", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      const delays = [];
      let worst = 0;
      const sampler = setInterval(() => void overlapCount(page).then((n) => { worst = Math.max(worst, n); }, () => {}), 100);
      try {
        await playScenario(box, {
          onStep: async (agent, expected) => {
            const t0 = Date.now();
            await bubbleIs(page, agent, expected);
            delays.push(Date.now() - t0);
            // « Qui fait quoi » suit l'événement, sans attendre la fin d'une marche.
            assert.ok((await row(page, agent).innerText()).includes(`En ce moment : ${expected === "." ? "réfléchit" : expected}`));
          },
        });
      } finally {
        clearInterval(sampler);
      }
      console.log(`délais bulle (ms) : ${delays.join(", ")} ; chevauchements max : ${worst}`);
      assert.ok(Math.max(...delays) < 300, `délais : ${delays.join(", ")} ms`);
      assert.equal(worst, 0, "aucun chevauchement pendant tout le scénario");
      assert.equal(await page.locator(".v2-obub__ic svg").first().getAttribute("viewBox"), "0 0 9 9");
      // Une case = un pixel CSS : aucune rangée de l'icône ne tombe.
      assert.deepEqual(await page.locator(".v2-obub__ic").first().evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; }), [9, 9]);
      assert.equal((await page.locator(".v2-office__labels").innerText()).includes("texte du modèle"), false);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
