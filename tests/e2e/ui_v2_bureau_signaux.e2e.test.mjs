// Interface v2, « Le bureau » : signaux au poste (Bureau v3, PR 9). Écran éteint sans travail réel,
// frappe sur une vraie écriture ; acclamation (« livré ») seulement après ≥ 60 s de travail qui finit ;
// mouvement réduit : glyphes visibles, tout figé. Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, tag, row, canvasShot } from "./ui_v2_bureau_lab.mjs";

setupLab(8893);

/** Couleur d'un pixel de la scène (coordonnées de la scène, écran à densité 1). */
const pixel = (page, x, y) => page.locator(".v2-office canvas").evaluate((c, [px, py]) => [...c.getContext("2d").getImageData(px, py, 1, 1).data.slice(0, 3)], [x, y]);
/** Écran du poste de Codex (bureau n° 3 de l'open space), hors des lignes. */
const codexScreen = (page) => pixel(page, 279, 200);
const ON = [0xa9, 0xd0, 0xde], OFF = [0x55, 0x55, 0x5f];
const bubble = (page, key) => tag(page, key).evaluate((el) => el.parentElement.previousElementSibling.textContent);

/** Compte les images dessinées sur le canvas visible (comme ui_v2_bureau_moteur). */
function countFrames() {
  window.__frames = 0;
  let busy = false;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = CanvasRenderingContext2D.prototype[m];
    CanvasRenderingContext2D.prototype[m] = function (...a) { if (this.canvas.isConnected && !busy) { busy = true; window.__frames++; queueMicrotask(() => { busy = false; }); } return orig.apply(this, a); };
  }
}
const framesDuring = async (page, ms) => { const a = await page.evaluate(() => window.__frames); await page.waitForTimeout(ms); return (await page.evaluate(() => window.__frames)) - a; };

describe("interface v2 — Le bureau, signaux au poste", () => {
  it("écran éteint sans travail réel, allumé sur une écriture ; « livré » après plus de 60 s de vrai travail", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: (p) => p.addInitScript(countFrames) });
    const opened = Date.now();
    try {
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      await page.waitForTimeout(500);
      assert.deepEqual(await codexScreen(page), OFF, "Codex sans travail : écran éteint");
      const hook = { type: "cli.hook", runId: "chat-codex", kind: "chat", agent: "codex", seq: 1, ts: new Date().toISOString(), event: "PreToolUse", toolName: "Edit", decision: "allow" };
      box.socket.send(JSON.stringify(hook));
      await page.waitForTimeout(300);
      assert.deepEqual(await codexScreen(page), ON, "écriture réelle : écran allumé");
      box.socket.send(JSON.stringify({ type: "cli.state", runId: "chat-codex", agent: "codex", state: "ended" }));
      await page.waitForTimeout(300);
      assert.deepEqual(await codexScreen(page), OFF, "fin du run : écran éteint");
      // Claude travaille sur « b-claude » depuis l'ouverture : la fin, après 60 s, est fêtée.
      await page.waitForTimeout(Math.max(0, 61_000 - (Date.now() - opened)));
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-claude", status: "done" }));
      await page.waitForFunction(() => [...document.querySelectorAll(".v2-obub")].some((el) => el.textContent === "livré"), null, { timeout: 1_000 });
      assert.equal(await bubble(page, "claude"), "livré");
      assert.ok(await framesDuring(page, 1_000) >= 15, "confettis animés");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("mouvement réduit : « ! », anneau d'alerte et rangement visibles, aucune image nouvelle", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => { await p.emulateMedia({ reducedMotion: "reduce" }); await p.addInitScript(countFrames); } });
    try {
      await tag(page, "gemini").and(page.locator("[data-status='waiting']")).waitFor();
      box.socket.send(JSON.stringify({ type: "cli.state", runId: "chat-claude", agent: "claude", state: "compacting" }));
      box.socket.send(JSON.stringify({ type: "run.guard", surface: "agentic", runId: "b-claude", level: "constrained", reason: null }));
      await page.waitForTimeout(500);
      // « ! » de Gemini, qui attend votre accord à la porte du chef : rouge, fixe.
      const [r, g] = await pixel(page, 101, 162);
      assert.ok(r - g > 80, `« ! » visible (${r}, ${g})`);
      // Le garde-fou dit en clair, dans la scène et dans « Qui fait quoi ».
      assert.equal(await bubble(page, "claude"), "garde-fou : travail freiné");
      assert.ok((await row(page, "claude").innerText()).includes("Garde-fou : travail freiné"));
      box.socket.send(JSON.stringify({ type: "run.guard", surface: "agentic", runId: "b-claude", level: "stopped", reason: null }));
      await page.waitForTimeout(300);
      assert.equal(await bubble(page, "claude"), "garde-fou : travail arrêté");
      const shot = await canvasShot(page);
      assert.equal(await framesDuring(page, 2_000), 0, "aucune image : tout est figé");
      assert.equal(await canvasShot(page), shot);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
