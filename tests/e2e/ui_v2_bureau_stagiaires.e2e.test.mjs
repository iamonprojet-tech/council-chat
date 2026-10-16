// Interface v2, « Le bureau » : stagiaires (Bureau v3, PR 12). Une sous-tâche réellement ouverte (outil
// `Task` ou `Agent`) = un stagiaire à un poste libre jusqu'à sa fin ; « +n » au-delà des postes libres ;
// « Qui fait quoi » compte les sous-tâches ; instantané relu à l'ouverture et à la reconnexion.
// Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, openBureau, json, row } from "./ui_v2_bureau_lab.mjs";

setupLab(8907);

const hook = (agent, runId, event, toolName, toolUseId) => ({
  type: "cli.hook", runId, kind: "chat", agent, seq: 1, ts: new Date().toISOString(), event, toolName, toolUseId, ...(event === "PreToolUse" ? { decision: "allow" } : {}),
});
const send = (box, ...events) => { for (const e of events) box.socket.send(JSON.stringify(e)); };
/** Attend `n` stagiaires dessinés ; renvoie leurs IA. */
const internsAre = async (page, n) => {
  await page.waitForFunction((k) => document.querySelectorAll("[data-intern]").length === k, n, { timeout: 2_000 });
  return page.locator("[data-intern]").evaluateAll((els) => els.map((el) => el.dataset.intern).sort());
};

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

describe("interface v2 — Le bureau, stagiaires", () => {
  it("un stagiaire par sous-tâche ouverte, fin désordonnée, « +n », liste à jour, rien au repos", async () => {
    const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
    const c = (id, displayName) => ({ id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true, enabled: true, request_ready: true, health: healthy });
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      await p.addInitScript(countFrames);
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [c("claude", "Claude"), c("codex", "Codex"), c("kimi", "Kimi")] }));
      await p.route(/\/api\/agentic\/runs\?/, (r) => json(r, { runs: [] }));
      await p.route(/\/api\/conversations\?scope=active/, (r) => json(r, { conversations: [] }));
    } });
    try {
      await page.locator(".v2-otag[data-agent='codex'][data-status='idle']").waitFor();
      assert.deepEqual(await internsAre(page, 0), []);
      // Deux sous-tâches simultanées de Claude, une de Codex ; l'outil d'un sous-agent n'en ouvre aucune.
      send(box, hook("claude", "chat-c", "PreToolUse", "Agent", "A"), hook("claude", "chat-c", "PreToolUse", "Agent", "B"),
        hook("codex", "chat-x", "PreToolUse", "Task", "C"), hook("claude", "chat-c", "PreToolUse", "Read", "R"));
      assert.deepEqual(await internsAre(page, 3), ["claude", "claude", "codex"]);
      assert.deepEqual(await page.locator("[data-intern] .v2-obub").allTextContents(), ["travaille", "travaille", "travaille"]);
      assert.ok((await row(page, "claude").innerText()).includes("2 sous-tâches en cours"));
      assert.ok((await row(page, "codex").innerText()).includes("1 sous-tâche en cours"));
      assert.match(await page.locator(".v2-office canvas").getAttribute("aria-label"), /Claude, [^.]*, 2 sous-tâches en cours/);
      // Rien ne bouge : aucun rendu continu (une relecture de fond peut redessiner une image, pas davantage).
      await page.waitForTimeout(500);
      const f0 = await page.evaluate(() => window.__frames);
      await page.waitForTimeout(2_000);
      assert.ok(await page.evaluate(() => window.__frames) - f0 <= 1, "stagiaires immobiles : pas d'animation");
      // Fin désordonnée : B avant A.
      send(box, hook("claude", "chat-c", "PostToolUse", "Agent", "B"));
      assert.deepEqual(await internsAre(page, 2), ["claude", "codex"]);
      // Trois postes libres (Claude, Codex et Kimi sont à leur bureau) : au-delà, « +n ».
      send(box, ...["D", "E", "F"].map((id) => hook("kimi", "chat-k", "PreToolUse", "Agent", id)));
      assert.deepEqual(await internsAre(page, 3), ["claude", "codex", "kimi"]);
      assert.equal(await page.locator(".v2-obub--more").innerText(), "+2 sous-tâches");
      // Fin du run de Kimi, échec de la sous-tâche de Codex : il ne reste que celle de Claude.
      send(box, { type: "cli.state", runId: "chat-k", agent: "kimi", state: "ended" }, hook("codex", "chat-x", "PostToolUseFailure", "Task", "C"));
      assert.deepEqual(await internsAre(page, 1), ["claude"]);
      assert.equal(await page.locator(".v2-obub--more").count(), 0);
      assert.doesNotMatch(await row(page, "codex").innerText(), /sous-tâches? en cours/);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("390 px : les bulles des stagiaires ne déplacent jamais celles des IA ni ne couvrent une bulle", async () => {
    const { ctx, page, errors, box } = await openBureau({ width: 390, height: 844 });
    try {
      await page.getByRole("button", { name: "Scène" }).click();
      await page.locator(".v2-otag[data-agent='kimi']").waitFor();
      // D'abord la même bulle « confie une sous-tâche » sans identifiant d'outil (donc sans stagiaire) : seule la place change ensuite.
      send(box, hook("claude", "chat-c", "PreToolUse", "Task"), hook("codex", "chat-x", "PreToolUse", "Task"));
      await page.waitForTimeout(1_700);
      const tops = () => page.locator(".v2-otag-at").evaluateAll((els) => els.map((el) => el.previousElementSibling?.style.top ?? null));
      const before = await tops();
      send(box, hook("claude", "chat-c", "PreToolUse", "Task", "A"), hook("claude", "chat-c", "PreToolUse", "Task", "B"), hook("codex", "chat-x", "PreToolUse", "Task", "C"));
      await internsAre(page, 3);
      await page.waitForTimeout(1_000);
      assert.deepEqual(await tops(), before, "bulles des IA à leur place");
      // Bulles de stagiaires et « +n » : jamais sur une autre bulle ni sur une plaque.
      const overlaps = () => page.evaluate(() => {
        const shown = (sel) => [...document.querySelectorAll(sel)].filter((el) => !el.hidden && el.style.visibility !== "hidden" && el.style.opacity !== "0");
        const mine = shown("[data-intern] .v2-obub, .v2-obub--more");
        const all = shown(".v2-obub, .v2-otag");
        const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return mine.flatMap((m) => all.filter((o) => o !== m && hit(m.getBoundingClientRect(), o.getBoundingClientRect())).map((o) => o.textContent));
      });
      assert.deepEqual(await overlaps(), []);
      send(box, hook("kimi", "chat-k", "PreToolUse", "Agent", "D"), hook("kimi", "chat-k", "PreToolUse", "Agent", "E"));
      await page.locator(".v2-obub--more").waitFor();
      await page.waitForTimeout(300);
      assert.deepEqual(await overlaps(), []);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("instantané : sous-tâche ancienne relue à l'ouverture ; fin reçue pendant la relecture, puis absente : plus de stagiaire", async () => {
    let tasks = [{ event: hook("claude", "chat-avant", "PreToolUse", "Agent", "A"), ageMs: 600_000 }];
    let delay = 0;
    const { ctx, page, errors, box } = await openBureau({ before: (p) => p.route(/\/api\/bureau\/actions$/, async (r) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return json(r, { events: [], tasks });
    }) });
    try {
      assert.deepEqual(await internsAre(page, 1), ["claude"], "dix minutes après son début, la sous-tâche est toujours ouverte");
      // Coupure : la fin arrive pendant la relecture, l'instantané (plus ancien) ne la rouvre pas.
      delay = 800;
      let first = box.socket;
      await first.close();
      while (box.socket === first) await new Promise((resolve) => setTimeout(resolve, 50));
      send(box, hook("claude", "chat-avant", "PostToolUse", "Agent", "A"));
      await page.waitForTimeout(1_500);
      assert.deepEqual(await internsAre(page, 0), []);
      // Nouvelle coupure : l'instantané la contient de nouveau, puis ne la contient plus.
      delay = 0;
      first = box.socket;
      await first.close();
      while (box.socket === first) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(await internsAre(page, 1), ["claude"]);
      tasks = [];
      first = box.socket;
      await first.close();
      while (box.socket === first) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(await internsAre(page, 0), []);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
