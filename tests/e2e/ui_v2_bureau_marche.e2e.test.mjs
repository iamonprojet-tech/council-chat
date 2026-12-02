// Interface v2, écran « Le bureau » : marche crédible (plan Bureau v3, PR 6). Vitesse mesurée sur un
// vrai trajet (poste de Codex → salle de réunion), 30 images/s en marche puis 0 au repos ;
// l'état (statut, liste, bulle) est à jour avant la fin de la marche. Labo : ui_v2_bureau_lab.mjs.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { SCENE_W, SCENE_H } from "../../src/web/lib/office_scene.ts";
import { setupLab, openBureau, json, startDebate, tag, row } from "./ui_v2_bureau_lab.mjs";

setupLab(8879);

/** Compte les images dessinées sur le canvas visible ; relève la position de l'étiquette de Codex à chaque image. */
function instrument({ width, height }) {
  window.__frames = 0;
  window.__trace = [];
  let busy = false;
  const P = CanvasRenderingContext2D.prototype;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = P[m];
    P[m] = function (...a) {
      if (this.canvas.isConnected && !busy) { busy = true; window.__frames++; queueMicrotask(() => { busy = false; }); }
      return orig.apply(this, a);
    };
  }
  const tick = () => {
    const el = document.querySelector('.v2-otag[data-agent="codex"]');
    // Étiquette posée en pourcentage des dimensions logiques de la carte.
    if (el) window.__trace.push([performance.now(), (parseFloat(el.parentElement.style.left) * width) / 100, (parseFloat(el.parentElement.style.top) * height) / 100]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__lastMove = () => {
    const tr = window.__trace;
    let i = tr.length - 1;
    while (i > 0 && tr[i][1] === tr[i - 1][1] && tr[i][2] === tr[i - 1][2]) i--;
    return { at: tr[i][0], still: tr.at(-1)[0] - tr[i][0] };
  };
}

const frames = (page) => page.evaluate(() => window.__frames);
const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
const c = (id, displayName) => ({ id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true, enabled: true, request_ready: true, health: healthy });

describe("interface v2 — Le bureau, marche", () => {
  it("48 px/s mesurés, 30 images/s en marche et 0 au repos ; l'état n'attend pas l'arrivée", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      // Hors décembre : la guirlande de Noël anime la scène même au repos (12 images/s).
      await p.clock.setFixedTime(new Date("2026-11-16T10:00:00+01:00"));
      await p.addInitScript(instrument, { width: SCENE_W, height: SCENE_H });
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
      await p.route(/\/api\/agentic\/runs\?/, (r) => json(r, { runs: [] }));
      await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
    } });
    try {
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      await page.waitForTimeout(1_000);
      let f = await frames(page);
      await page.waitForTimeout(1_000);
      assert.equal(await frames(page) - f, 0, "au repos : aucune image");
      const top = () => tag(page, "codex").evaluate((el) => parseFloat(el.parentElement.style.top));
      const atDesk = await top();
      const t0 = await page.evaluate(() => performance.now());
      startDebate(box);
      // L'état est à jour tout de suite, Codex est encore en chemin.
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      assert.match(await row(page, "codex").innerText(), /salle de réunion[\s\S]*tour 2/);
      assert.equal(await tag(page, "codex").evaluate((el) => el.parentElement.previousElementSibling.textContent), "tour 2");
      assert.ok(await page.evaluate(() => performance.now()) - t0 < 1_000);
      assert.ok(Math.abs(await top() - atDesk) < 10, "pas encore parti : l'état n'a pas attendu la marche");
      // En marche : 30 images/s.
      await page.waitForTimeout(1_000);
      f = await frames(page);
      await page.waitForTimeout(2_000);
      const walking = await frames(page) - f;
      assert.ok(walking >= 50 && walking <= 64, `${walking} images en 2 s de marche`);
      // Arrivée : dernier déplacement, suivi d'une demi-seconde immobile.
      await page.waitForFunction(() => window.__lastMove().still > 500, null, { timeout: 9_000 });
      const arrived = (await page.evaluate(() => window.__lastMove().at)) - t0;
      assert.ok(arrived > 5_000 && arrived < 7_000, `arrivée après ${Math.round(arrived)} ms`);
      // Vitesse : distance parcourue (chemin à angles droits) entre 1 s et 5 s après le départ.
      const speed = await page.evaluate((start) => {
        const pts = window.__trace.filter(([t]) => t >= start + 1_000 && t <= start + 5_000);
        let d = 0;
        for (let i = 1; i < pts.length; i++) d += Math.abs(pts[i][1] - pts[i - 1][1]) + Math.abs(pts[i][2] - pts[i - 1][2]);
        return d / ((pts.at(-1)[0] - pts[0][0]) / 1000);
      }, t0);
      console.log(`vitesse mesurée : ${speed.toFixed(1)} px/s ; images en 2 s de marche : ${walking} ; arrivée : ${Math.round(arrived)} ms`);
      assert.ok(speed >= 45 && speed <= 50, `${speed} px/s`);
      // Arrivés (Kimi compris, trajet plafonné à 6 s) : plus aucune image.
      await page.waitForTimeout(1_000);
      f = await frames(page);
      await page.waitForTimeout(1_000);
      assert.equal(await frames(page) - f, 0, "arrivés : aucune image");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("après une coupure, un changement rattrapé par la relecture n'est pas une marche", async () => {
    let late = null, fail = false, gone = false, failed = 0;
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      await p.addInitScript(instrument, { width: SCENE_W, height: SCENE_H });
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
      await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
      // Après la coupure, la lecture des demandes d'accord arrive tard et apprend que Codex vous attend.
      await p.route(/\/api\/agentic\/runs\?status=needs_confirm/, async (r) => {
        if (fail) { failed += 1; return r.fulfill({ status: 500, body: "{}" }); }
        if (!late || gone) return json(r, { runs: [] });
        await late;
        return json(r, { runs: [{ id: "r-codex", status: "needs_confirm", goal: "Publier la note", agent_ids: ["codex"], updated_at: new Date().toISOString() }] });
      });
      await p.route(/\/api\/agentic\/runs\?status=running/, (r) => json(r, { runs: [] }));
    } });
    try {
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      let release;
      late = new Promise((resolve) => { release = resolve; });
      const before = box.socket;
      await before.close();
      for (let i = 0; i < 50 && box.socket === before; i += 1) await page.waitForTimeout(100);
      assert.notEqual(box.socket, before, "socket rouverte");
      await page.waitForTimeout(1_500);
      release();
      await tag(page, "codex").and(page.locator("[data-status='waiting']")).waitFor({ timeout: 15_000 });
      await page.waitForTimeout(300);
      const a = await tag(page, "codex").evaluate((el) => el.parentElement.style.cssText);
      await page.waitForTimeout(1_000);
      assert.equal(await tag(page, "codex").evaluate((el) => el.parentElement.style.cssText), a, "placé d'un coup, sans marche");
      // Nouvelle coupure : la relecture qui suit échoue ; la suivante (Codex n'attend plus) n'est pas une marche non plus.
      fail = true;
      const again = box.socket;
      await again.close();
      for (let i = 0; i < 50 && box.socket === again; i += 1) await page.waitForTimeout(100);
      assert.notEqual(box.socket, again, "socket rouverte");
      for (let i = 0; i < 120 && !failed; i += 1) await page.waitForTimeout(100);
      assert.ok(failed > 0, "relecture échouée après la coupure");
      await page.waitForTimeout(500);
      fail = false;
      gone = true;
      box.socket.send(JSON.stringify({ type: "to_validate.changed" }));
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(300);
      const b = await tag(page, "codex").evaluate((el) => el.parentElement.style.cssText);
      await page.waitForTimeout(1_000);
      assert.equal(await tag(page, "codex").evaluate((el) => el.parentElement.style.cssText), b, "relecture échouée : toujours sans marche");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
