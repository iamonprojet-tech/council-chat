// Interface v2, écran « Le bureau » : moteur de rendu (plan Bureau v3, PR 4). Cadence 12 images/s pour
// la micro-vie, au plus 300 appels de dessin par image, aucune image en pause, onglet caché ou au repos,
// échelle entière sur un écran dense.
// Labo et données semées : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, json, canvasShot } from "./ui_v2_bureau_lab.mjs";

setupLab(8889);

/** Compte les images dessinées sur le canvas visible et le plus d'appels de dessin d'une image (les calques hors écran ne comptent pas). */
function countFrames() {
  window.__frames = 0;
  window.__maxCalls = 0;
  let busy = false;
  let calls = 0;
  const P = CanvasRenderingContext2D.prototype;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = P[m];
    P[m] = function (...a) {
      if (this.canvas.isConnected) {
        calls++;
        if (!busy) { busy = true; window.__frames++; queueMicrotask(() => { busy = false; window.__maxCalls = Math.max(window.__maxCalls, calls); calls = 0; }); }
      }
      return orig.apply(this, a);
    };
  }
}

async function framesDuring(page, ms) {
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
      const calls = await page.evaluate(() => window.__maxCalls);
      assert.ok(calls > 0 && calls <= 300, `${calls} appels de dessin pour une image`);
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
  it("au repos (aucune IA au travail ni en pause café) : une image, puis plus rien ; DPR 2 suivi aussitôt", async () => {
    const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
    const c = (id, displayName) => ({ id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true, enabled: true, request_ready: true, health: healthy });
    // Codex est d'abord arrêté par le garde-fou, puis son run quitte la relecture : l'arrêt reste dit, sans animer la scène.
    let stopped = [{ id: "r-stop", goal: "Migrer", status: "running", agent_ids: ["codex"], guard_level: "stopped" }];
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      await p.addInitScript(countFrames);
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
      await p.route(/\/api\/agentic\/runs\?/, (r) => json(r, { runs: r.request().url().includes("status=running") ? stopped : [] }));
      await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
    } });
    try {
      await page.locator(".v2-otag[data-agent='codex'][data-status='working']").waitFor();
      await page.waitForTimeout(300);
      stopped = [];
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "r-stop", status: "guard_stopped" }));
      await page.locator(".v2-otag[data-agent='codex'][data-status='idle']").waitFor();
      assert.ok((await page.locator(".v2-office__labels").innerText()).includes("garde-fou : travail arrêté"));
      await page.waitForTimeout(1_000);
      assert.ok(await page.evaluate(() => window.__frames) > 0, "la scène est dessinée");
      const a = await canvasShot(page);
      assert.equal(await framesDuring(page, 2_000), 0, "rien ne bouge : aucune image");
      assert.equal(await canvasShot(page), a);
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
