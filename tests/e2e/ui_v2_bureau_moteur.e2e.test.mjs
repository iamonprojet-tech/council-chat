// Interface v2, écran « Le bureau » : moteur de rendu (plan Bureau v3, PR 4). Cadence 12 images/s pour
// la micro-vie, aucune image en pause, onglet caché ou au repos, échelle entière sur un écran dense ;
// imprimante animée seulement sur une livraison réelle (PR 10), figée en mouvement réduit.
// Labo et données semées : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, json, canvasShot } from "./ui_v2_bureau_lab.mjs";

setupLab(8889);

/** Compte les images dessinées sur le canvas visible (les calques hors écran ne comptent pas). */
function countFrames() {
  window.__frames = 0;
  let busy = false;
  const P = CanvasRenderingContext2D.prototype;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = P[m];
    P[m] = function (...a) {
      if (this.canvas.isConnected && !busy) { busy = true; window.__frames++; queueMicrotask(() => { busy = false; }); }
      return orig.apply(this, a);
    };
  }
}

/** L'horloge murale redessine une image à chaque nouvelle minute : laisse passer la minute si elle tombe dans `ms`. */
async function clearOfMinute(page, ms) {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < ms) await page.waitForTimeout(left + 500);
}

async function framesDuring(page, ms) {
  await clearOfMinute(page, ms + 1_500);
  const a = await page.evaluate(() => window.__frames);
  await page.waitForTimeout(ms);
  return (await page.evaluate(() => window.__frames)) - a;
}

const setHidden = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

describe("interface v2 — Le bureau, moteur", () => {
  it("micro-vie à 12 images/s ; rien en pause ni onglet caché ; échelle entière à DPR 2", async () => {
    const { ctx, page, errors } = await openBureau({ before: (p) => p.addInitScript(countFrames) });
    try {
      await page.waitForTimeout(1_000);
      // Claude tape, DeepSeek boit son café : la scène vit, au plus 12 images/s.
      const lively = await framesDuring(page, 2_000);
      assert.ok(lively >= 6 && lively <= 26, `${lively} images en 2 s`);
      await setHidden(page, true);
      await page.waitForTimeout(200);
      assert.equal(await framesDuring(page, 1_000), 0, "onglet caché : aucune image");
      await setHidden(page, false);
      assert.ok(await framesDuring(page, 1_000) > 0, "retour sur l'onglet : la scène reprend");
      await page.getByRole("button", { name: "Mettre en pause les animations" }).click();
      await page.waitForTimeout(200);
      assert.equal(await framesDuring(page, 1_000), 0, "pause : aucune image");
      await page.getByRole("button", { name: "Reprendre les animations" }).click();
      assert.equal(await page.locator(".v2-office canvas").evaluate((c) => c.width), 528);
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      await page.waitForFunction(() => document.querySelector(".v2-office canvas").width === 1056, null, { timeout: 2_000 });
      assert.equal(await page.locator(".v2-office canvas").evaluate((c) => c.height), 736);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("au repos (aucune IA au travail ni en pause café) : une image, puis plus rien ; imprimante sur livraison réelle ; DPR 2 suivi aussitôt", async () => {
    const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
    const c = (id, displayName) => ({ id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true, enabled: true, request_ready: true, health: healthy });
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      await p.addInitScript(countFrames);
      // Décor de saison retiré : la guirlande de Noël et les lanternes d'Halloween (la nuit) font vivre la scène.
      await p.addInitScript(() => localStorage.setItem("boby.bureau.events", "0"));
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
      await p.route(/\/api\/agentic\/runs\?/, (r) => json(r, { runs: [] }));
      await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
    } });
    try {
      await page.locator(".v2-otag[data-agent='codex'][data-status='idle']").waitFor();
      await page.waitForTimeout(1_000);
      assert.ok(await page.evaluate(() => window.__frames) > 0, "la scène est dessinée");
      const a = await canvasShot(page);
      assert.equal(await framesDuring(page, 2_000), 0, "rien ne bouge : aucune image");
      assert.equal(await canvasShot(page), a);
      // Livraison réelle (run terminé) : l'imprimante s'anime, puis la scène se rendort (hors bascule de minute).
      await clearOfMinute(page, 9_000);
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-livre", status: "done" }));
      const printing = await framesDuring(page, 1_000);
      assert.ok(printing >= 4 && printing <= 14, `${printing} images pendant l'impression`);
      await page.waitForTimeout(2_000);
      assert.equal(await framesDuring(page, 1_000), 0, "impression finie : plus aucune image");
      // Mouvement réduit : l'imprimante reste figée (au plus l'image de début et celle de fin).
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(300);
      box.socket.send(JSON.stringify({ type: "engine.run", runId: "m-livre", status: "done" }));
      assert.ok(await framesDuring(page, 1_500) <= 1, "mouvement réduit : imprimante figée");
      // Impression finie avant de réactiver le mouvement : la mesure de l'horloge ne compte qu'elle.
      await page.waitForTimeout(1_200);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      // Horloge murale à l'heure de Paris : une seule image à la nouvelle minute, boucle arrêtée.
      await page.waitForTimeout(Math.max(0, 60_000 - (Date.now() % 60_000) - 1_000));
      const before = await page.evaluate(() => window.__frames);
      await page.waitForTimeout(2_000);
      const tick = (await page.evaluate(() => window.__frames)) - before;
      assert.ok(tick >= 1 && tick <= 2, `${tick} image(s) à la nouvelle minute`);
      // Fenêtre passée sur un écran dense alors que la boucle est arrêtée : l'échelle suit aussitôt. Largeur
      // changée aussi : sans cela, l'émulation sans affichage ne relance pas l'évaluation des requêtes média.
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1439, height: 900, deviceScaleFactor: 2, mobile: false });
      await page.waitForFunction(() => document.querySelector(".v2-office canvas").width === 1056, null, { timeout: 2_000 });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
