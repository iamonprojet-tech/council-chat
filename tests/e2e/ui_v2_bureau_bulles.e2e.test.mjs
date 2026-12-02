// Interface v2, « Le bureau » : bulles d'action réelles (Bureau v3, PR 2). Une IA lit, écrit,
// demande un accord, est refusée, livre ; bulle à jour en moins de 300 ms, aucun chevauchement,
// « Qui fait quoi » à jour sans attendre la scène (mouvement réduit : ui_v2_bureau.e2e).
// Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { DESKS, deskSpot, SCENE_H } from "../../src/web/lib/office_scene.ts";
import { setupLab, openBureau, playScenario, tag, row, json } from "./ui_v2_bureau_lab.mjs";

setupLab(8891);

const bubbleIs = (page, key, text) => page.waitForFunction(([k, t]) => {
  const el = document.querySelector(`.v2-otag[data-agent="${k}"]`);
  return el !== null && el.parentElement.previousElementSibling.textContent.startsWith(t);
}, [key, text], { timeout: 2_000, polling: "raf" });
/** Paires de bulles visibles qui se recouvrent. */
const overlapCount = (page) => page.evaluate(() => {
  const rs = [...document.querySelectorAll(".v2-obub")].filter((el) => !el.hidden && el.style.opacity !== "0" && getComputedStyle(el).visibility !== "hidden").map((el) => el.getBoundingClientRect());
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
            const line = await row(page, agent).innerText();
            assert.ok(line.includes(`En ce moment : ${expected === "." ? "réfléchit" : expected}`));
            // Gemini reprend le run qui attendait : la ligne d'attente relue ne la contredit plus.
            if (agent === "gemini") assert.doesNotMatch(line, /attend votre accord/, line);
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
  it("point de contrôle 1 : écran et tête visibles ; au repos, aucune bulle ; liste sans contradiction", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      const bubble = (key) => tag(page, key).evaluate((el) => {
        const b = el.parentElement.previousElementSibling;
        return { text: b.textContent, shown: !b.hidden && b.style.opacity !== "0" };
      });
      // La bulle (pointe comprise, 8 px sous son cadre) reste au-dessus de l'écran du poste (y − 9 du bureau).
      const clear = (key) => page.evaluate(([k, top, height]) => {
        const c = document.querySelector(".v2-office canvas").getBoundingClientRect();
        const b = document.querySelector(`.v2-otag[data-agent="${k}"]`).parentElement.previousElementSibling.getBoundingClientRect();
        return Math.round(c.top + ((top - 9) / height) * c.height - (b.bottom + 8));
      }, [key, DESKS[deskSpot(key).desk][1], SCENE_H]);
      await bubbleIs(page, "claude", "Rédiger le devis Perrin");
      await bubbleIs(page, "kimi", "répond");
      // Une action dont la bulle cède sa place demeure consultable au clavier et dans la liste.
      for (const [key, detail] of [["claude", /Rédiger le devis Perrin/], ["kimi", /Répond dans une discussion/]]) {
        await tag(page, key).focus();
        const tip = page.locator("#v2-otip-" + key);
        await tip.waitFor();
        assert.match(await tip.innerText(), detail);
        assert.match(await row(page, key).innerText(), detail);
      }
      await page.keyboard.press("Escape");
      assert.ok(await page.locator(".v2-obub:visible").count() > 0, "la scène conserve ses bulles quand il y a de la place");
      // Codex, sans tâche suivie : pas de bulle (l'état d'avant le chargement s'efface).
      await page.waitForFunction(() => document.querySelector('.v2-otag[data-agent="codex"]').parentElement.previousElementSibling.hidden, null, { timeout: 2_500 })
        .catch(async () => assert.fail(JSON.stringify(await bubble("codex"))));
      const hook = (toolName, object) => ({ type: "cli.hook", runId: "chat-codex", kind: "chat", agent: "codex", seq: 1, ts: new Date().toISOString(), event: "PreToolUse", toolName, decision: "allow", object });
      box.socket.send(JSON.stringify(hook("Read", "notes.md")));
      await bubbleIs(page, "codex", "lit notes.md");
      assert.ok(await clear("codex") >= 0, `codex : ${await clear("codex")} px`);
      await page.waitForTimeout(1_600);
      box.socket.send(JSON.stringify({ type: "cli.state", runId: "chat-codex", agent: "codex", state: "stopped" }));
      await bubbleIs(page, "codex", "a terminé, à relire");
      const line = await row(page, "codex").innerText();
      assert.match(line, /En ce moment : a terminé, à relire/);
      assert.doesNotMatch(line, /Aucune tâche suivie/, line);
      // Fin de session : la bulle tient son tour (1,5 s), s'attarde, s'efface, et rien ne la remplace.
      box.socket.send(JSON.stringify({ type: "cli.state", runId: "chat-codex", agent: "codex", state: "ended" }));
      const seen = new Set();
      for (let i = 0; i < 40; i += 1) {
        const b = await bubble("codex");
        if (b.shown) seen.add(b.text);
        await page.waitForTimeout(100);
      }
      assert.deepEqual([...seen], ["a terminé, à relire"]);
      assert.equal((await bubble("codex")).shown, false);
      assert.match(await row(page, "codex").innerText(), /Au repos, prête pour une demande/);
      // DeepSeek en pause agit de nouveau (action plus récente que la relecture) : « Limite atteinte » ne la contredit plus.
      box.socket.send(JSON.stringify({ ...hook("Read", "tarifs.csv"), runId: "chat-deepseek", agent: "deepseek" }));
      await bubbleIs(page, "deepseek", "lit tarifs.csv");
      const pause = await row(page, "deepseek").innerText();
      assert.match(pause, /En ce moment : lit tarifs\.csv/);
      assert.doesNotMatch(pause, /Limite atteinte/, pause);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(100);
      const positions = () => page.locator(".v2-obub").evaluateAll(els => els.map(el => `${el.style.left},${el.style.top}`).join(";"));
      const before = await positions();
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.waitForFunction(previous => [...document.querySelectorAll(".v2-obub")].map(el => `${el.style.left},${el.style.top}`).join(";") !== previous, before, { timeout: 700 });
      assert.equal(await overlapCount(page), 0, "redimensionnement en mouvement réduit : placement recalculé");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("actions déjà en cours : bulle dès l'ouverture, puis après une reconnexion", async () => {
    // Outil commencé avant l'ouverture du Bureau, puis un autre pendant une coupure : aucun événement direct.
    const hook = (toolName, object) => ({ type: "cli.hook", runId: "chat-avant", kind: "chat", agent: "claude", seq: 1, ts: new Date().toISOString(), event: "PreToolUse", decision: "allow", toolName, object });
    let events = [{ event: hook("Read", "devis-perrin.pdf"), ageMs: 5_000 }];
    let delay = false, release;
    const { ctx, page, errors, box } = await openBureau({ before: (p) => p.route(/\/api\/bureau\/actions$/, async (r) => {
      if (delay) await new Promise(resolve => { release = resolve; });
      return json(r, { events });
    }) });
    try {
      await bubbleIs(page, "claude", "lit devis-perrin.pdf");
      events = [{ event: hook("Edit", "devis-perrin.md"), ageMs: 1_000 }];
      const first = box.socket;
      await first.close();
      // La page se reconnecte d'elle-même (1,5 s) et relit les actions en cours.
      while (box.socket === first) await new Promise((resolve) => setTimeout(resolve, 100));
      await bubbleIs(page, "claude", "modifie devis-perrin.md");
      assert.ok((await row(page, "claude").innerText()).includes("En ce moment : modifie devis-perrin.md"));
      delay = true;
      events = [{ event: hook("Edit", "ancien.md"), ageMs: 0 }];
      const second = box.socket;
      await second.close();
      while (box.socket === second || !release) await new Promise(resolve => setTimeout(resolve, 100));
      box.socket.send(JSON.stringify({ type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: Date.now() + 60_000 }));
      await page.waitForTimeout(150);
      release();
      await page.waitForTimeout(2000);
      assert.doesNotMatch(await row(page, "claude").innerText(), /En ce moment : modifie/);

      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
