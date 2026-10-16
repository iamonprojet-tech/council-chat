// Interface v2, écran « Le bureau » : enveloppes réelles (plan Bureau v3, PR 7). Une enveloppe par lien
// explicite (tour de débat, relais de mission, demande d'accord, livraison), aucune pour deux messages
// successifs ; 30 images/s pendant un vol, 0 au repos, au plus 300 appels de dessin par image ; en
// mouvement réduit, une mention textuelle à la place du vol. Labo : ui_v2_bureau_lab.mjs.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, json, row } from "./ui_v2_bureau_lab.mjs";

setupLab(8867);

/** Journal des images dessinées sur le canvas visible : [instant, appels de dessin, enveloppes en vol]. */
function instrument() {
  window.__f = [];
  let cur = null;
  const P = CanvasRenderingContext2D.prototype;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = P[m];
    P[m] = function (...a) {
      if (this.canvas.isConnected) {
        if (!cur) { cur = [performance.now(), 0, 0]; window.__f.push(cur); queueMicrotask(() => { cur = null; }); }
        cur[1] += 1;
        if (m === "drawImage" && a[0].width === 14 && a[0].height === 10) cur[2] += 1;
      }
      return orig.apply(this, a);
    };
  }
}
/** Images dessinées pendant `ms` : nombre, plus grand nombre d'appels et d'enveloppes dans une image. */
async function during(page, ms) {
  const from = await page.evaluate(() => performance.now());
  await page.waitForTimeout(ms);
  const f = await page.evaluate((t) => window.__f.filter(([at]) => at >= t), from);
  return { frames: f.length, calls: Math.max(0, ...f.map((x) => x[1])), envelopes: Math.max(0, ...f.map((x) => x[2])) };
}

const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
const c = (id, displayName) => ({ id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true, enabled: true, request_ready: true, health: healthy });
/** Trois IA au repos à leur poste (aucune image au repos), hors décembre (pas de guirlande). */
const quiet = async (p) => {
  await p.clock.setFixedTime(new Date("2026-11-16T10:00:00+01:00"));
  await p.addInitScript(instrument);
  await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
  await p.route(/\/api\/agentic\/runs\?/, (r) => json(r, { runs: [] }));
  await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
};
const send = (box, e) => box.socket.send(JSON.stringify(e));
const idle = (page) => page.locator(".v2-otag[data-agent='codex'][data-status='idle']").waitFor();
const debate = { type: "round.start", round: 2, label: "Round 2 — critiques croisées", totalAgents: 2, links: [{ from: "claude", to: "codex" }, { from: "codex", to: "claude" }] };
const phase = (p, status, agents) => ({ type: "engine.phase", runId: "mission-1", phase: p, status, agents });
const created = (id, author) => ({ type: "message.created", message: { id, conversation_id: "conv-x", role: "assistant", author_id: author, author_name: author, tier: 1, round: 1, content: "", status: "streaming", meta: {}, thinking: null, created_at: new Date().toISOString() } });
/** Claude puis Codex répondent l'un après l'autre dans une discussion : aucun lien explicite. */
const twoMessages = (box) => { send(box, created("m1", "claude")); send(box, created("m2", "codex")); };

describe("interface v2 — Le bureau, enveloppes", () => {
  it("une enveloppe par lien réel, aucune sinon ; 30 images/s en vol, 0 au repos, ≤ 300 appels", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: quiet });
    try {
      await idle(page);
      await page.waitForTimeout(1_000);
      assert.equal((await during(page, 1_000)).frames, 0, "au repos : aucune image");
      // Tour de débat : deux liens, deux enveloppes.
      send(box, debate);
      const flight = await during(page, 800);
      console.log(`vol : ${flight.frames} images en 0,8 s, ${flight.calls} appels au plus par image`);
      assert.equal(flight.envelopes, 2);
      assert.ok(flight.frames >= 18 && flight.frames <= 27, `${flight.frames} images en 0,8 s`);
      assert.ok(flight.calls <= 300, `${flight.calls} appels`);
      await page.waitForTimeout(1_700);
      assert.equal((await during(page, 1_000)).frames, 0, "vol fini : plus aucune image");
      // Mission : le plan (Claude, Kimi) passe à l'exécutant (Codex), puis Codex livre.
      send(box, phase("plan", "done", ["claude", "kimi"]));
      send(box, phase("execute", "started", ["codex"]));
      assert.equal((await during(page, 1_000)).envelopes, 2, "relais : une par planificateur");
      await page.waitForTimeout(1_500);
      send(box, phase("deliver", "started", ["codex"]));
      assert.equal((await during(page, 2_500)).envelopes, 1, "livraison : une vers vous");
      // Deux messages successifs sans lien : aucune enveloppe.
      twoMessages(box);
      assert.equal((await during(page, 2_500)).envelopes, 0, "messages successifs : aucune");
      // Demande d'accord, répétée par le serveur : une seule ; l'état n'attend pas le vol.
      for (let i = 0; i < 2; i++) send(box, { type: "cli.state", runId: "chat-1", agent: "kimi", state: "waiting_permission" });
      await row(page, "kimi").getByText("attend votre feu vert").waitFor({ timeout: 1_000 });
      assert.equal((await during(page, 2_000)).envelopes, 1, "accord : une seule");
      send(box, debate); // pause en plein vol : la mention remplace l'enveloppe
      await page.getByRole("button", { name: "Mettre en pause les animations" }).click();
      await page.locator(".v2-office-link").getByText("Claude transmet sa réponse à Codex").waitFor({ timeout: 1_000 });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("mouvement réduit : aucun vol, une mention courte du lien à la place", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => { await quiet(p); await p.emulateMedia({ reducedMotion: "reduce" }); } });
    const mention = page.locator(".v2-office-link");
    try {
      await idle(page);
      twoMessages(box);
      await page.waitForTimeout(600);
      assert.equal(await mention.innerText(), "", "messages successifs : rien à mentionner");
      const box0 = await page.locator(".v2-office-note").boundingBox();
      send(box, debate);
      await mention.getByText("Claude transmet sa réponse à Codex").waitFor({ timeout: 1_000 });
      assert.equal(await mention.innerText(), "Claude transmet sa réponse à Codex\nCodex transmet sa réponse à Claude");
      send(box, phase("plan", "done", ["claude", "kimi"]));
      send(box, phase("execute", "started", ["codex"]));
      await mention.getByText("Kimi passe le relais à Codex").waitFor({ timeout: 1_000 });
      send(box, { type: "cli.state", runId: "chat-1", agent: "kimi", state: "waiting_human" });
      await mention.getByText("Kimi vous demande votre accord").waitFor({ timeout: 1_000 });
      assert.deepEqual(await page.locator(".v2-office-note").boundingBox(), box0, "la mention ne fait pas bouger la page");
      assert.equal((await during(page, 1_000)).envelopes, 0, "aucune enveloppe dessinée");
      // Après une coupure, des phases ont pu passer sans nous : pas de relais depuis les meneurs d'avant.
      const before = box.socket;
      await before.close();
      for (let i = 0; i < 50 && box.socket === before; i += 1) await page.waitForTimeout(100);
      send(box, phase("review", "started", ["claude"]));
      await page.waitForTimeout(600);
      assert.doesNotMatch(await mention.innerText(), /Codex passe le relais/);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
