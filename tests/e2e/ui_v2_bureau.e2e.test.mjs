// Interface v2, écran « Le bureau » : placement par état réel, déplacement sur un vrai changement d'état, animation, pause mémorisée, mouvement réduit, relecture à la reconnexion.
// Labo et données semées : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, goBureau, openBureau, startDebate, tag, row, canvasShot, SCENARIO } from "./ui_v2_bureau_lab.mjs";

setupLab(8898);

describe("interface v2 — Le bureau", () => {
  it("chaque IA est placée par son état réel ; scène et liste disent la même chose", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await assert.doesNotReject(page.getByRole("button", { name: "Le bureau" }).and(page.locator("[aria-current='page']")).waitFor());
      assert.match(await page.locator(".v2-tbar__title").innerText(), /Le bureau/);
      const status = async (key) => tag(page, key).getAttribute("data-status");
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      assert.match(await row(page, "kimi").innerText(), /Répond dans une discussion/);
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      assert.equal(await status("claude"), "working");
      assert.equal(await status("gemini"), "waiting");
      assert.equal(await status("kimi"), "meeting");
      assert.equal(await status("deepseek"), "cooldown");
      assert.equal(await tag(page, "grok").count(), 0, "une IA non connectée n'est pas dans la scène");
      // Bulles fixes : tâche, tour, accord, reprise.
      const bubbles = await page.locator(".v2-obub").allTextContents();
      assert.ok(bubbles.includes("Rédiger le devis Perrin"), bubbles.join(" | "));
      assert.ok(bubbles.includes("tour 2"));
      assert.ok(bubbles.includes("en attente de votre accord"));
      assert.ok(bubbles.some((b) => /^en pause, reprise à \d+ h \d\d$/.test(b)), bubbles.join(" | "));
      assert.match(await page.locator(".v2-obub--wait").textContent(), /votre accord/);
      // Liste « Qui fait quoi » : celle qui vous attend d'abord, les non connectées à part.
      assert.match(await row(page, "gemini").innerText(), /à votre porte[\s\S]*Trier les e-mails du matin : attend votre accord/);
      assert.match(await row(page, "deepseek").innerText(), /cuisine[\s\S]*reprise à/);
      assert.match(await row(page, "codex").innerText(), /salle de réunion[\s\S]*tour 2/);
      assert.match(await row(page, "claude").innerText(), /à son poste[\s\S]*Rédiger le devis Perrin/);
      assert.equal(await page.locator(".v2-rrow").first().getAttribute("data-agent"), "gemini");
      assert.match(await page.locator(".v2-roster").innerText(), /Non connectées\s*Grok/);
      assert.match(await page.locator(".v2-roster__head").innerText(), /1 demande à valider/);
      assert.match(await page.locator(".v2-office canvas").getAttribute("aria-label"), /Gemini, à votre porte : Trier les e-mails/);
      // Aucune validation depuis le bureau.
      assert.equal(await page.getByRole("button", { name: /^(Valider|Approuver|Accepter)/ }).count(), 0);
      await page.getByRole("button", { name: "Voir dans À valider" }).first().click();
      await page.locator(".v2-tbar__h", { hasText: "À valider" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("une IA ne se déplace que sur un vrai changement d'état ; l'animation tourne", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await tag(page, "codex").waitFor();
      const where = () => tag(page, "codex").evaluate((el) => (el.parentElement).style.left + " " + (el.parentElement).style.top);
      const atDesk = await where();
      await page.waitForTimeout(1_500);
      assert.equal(await where(), atDesk, "sans événement, aucun déplacement");
      // L'animation tourne (écran allumé, frappe) : deux images différentes.
      const a = await canvasShot(page);
      await page.waitForTimeout(700);
      assert.notEqual(await canvasShot(page), a);
      const bubble = () => tag(page, "codex").evaluate((el) => el.parentElement.previousElementSibling.textContent);
      // Le débat commence : l'état est affiché tout de suite (bulle, liste) ; la marche à 48 px/s dure au plus 6 s.
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      assert.equal(await bubble(), "tour 2");
      assert.match(await row(page, "codex").innerText(), /salle de réunion[\s\S]*tour 2/);
      await page.waitForFunction(() => {
        const el = document.querySelector('.v2-otag[data-agent="codex"]');
        return el !== null && parseFloat(el.parentElement.style.top) < 30;
      }, null, { timeout: 8_000 });
      // Fin du tour : retour au poste.
      box.socket.send(JSON.stringify({ type: "message.done", messageId: "m-codex", status: "done" }));
      box.socket.send(JSON.stringify({ type: "turn.complete", conversationId: "conv-debat" }));
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      // Au repos : la bulle « tour 2 » s'efface et rien ne la remplace (point de contrôle 1) ; « au repos » est écrit à côté du nom (D4).
      await page.waitForFunction(() => document.querySelector('.v2-otag[data-agent="codex"]').parentElement.previousElementSibling.hidden, null, { timeout: 2_500 });
      assert.equal(await page.locator(".v2-otag-at:has([data-agent='codex']) .v2-oproj").textContent(), "au repos");
      assert.match(await row(page, "codex").innerText(), /à son poste[\s\S]*Au repos, prête pour une demande/);
      await page.waitForFunction((pos) => {
        const el = document.querySelector('.v2-otag[data-agent="codex"]');
        return el !== null && `${el.parentElement.style.left} ${el.parentElement.style.top}` === pos;
      }, atDesk, { timeout: 8_000 });
      // Limite atteinte en direct : Claude part à la cuisine.
      box.socket.send(JSON.stringify({ type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: Date.now() + 600_000 }));
      await tag(page, "claude").and(page.locator("[data-status='cooldown']")).waitFor();
      // Coupure : la reconnexion relit les discussions en cours.
      const before = box.socket;
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      await before.close();
      for (let i = 0; i < 50 && box.socket === before; i += 1) await page.waitForTimeout(100);
      assert.notEqual(box.socket, before, "socket rouverte");
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("pause des animations mémorisée ; mouvement réduit : scène figée", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      const pause = page.getByRole("button", { name: "Mettre en pause les animations" });
      await pause.click();
      const resume = page.getByRole("button", { name: "Reprendre les animations" });
      assert.equal(await resume.getAttribute("aria-pressed"), "true");
      // L'image figée est dessinée juste après la validation de React : on l'attend (état gelé posé, puis deux images) avant de comparer.
      await page.locator(".v2-office[data-frozen=true]").waitFor();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const a = await canvasShot(page);
      await page.waitForTimeout(800);
      assert.equal(await canvasShot(page), a, "rien ne bouge en pause");
      await page.reload({ waitUntil: "networkidle" });
      await goBureau(page, 1440);
      await page.getByRole("button", { name: "Reprendre les animations" }).click();
      await page.getByRole("button", { name: "Mettre en pause les animations" }).waitFor();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const frozen = page.getByRole("button", { name: "Animations réduites par votre appareil" });
      await frozen.waitFor();
      assert.equal(await frozen.isDisabled(), true);
      await page.locator(".v2-office[data-frozen=true]").waitFor();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const b = await canvasShot(page);
      await page.waitForTimeout(800);
      assert.equal(await canvasShot(page), b);
      // Mouvement réduit : pas de trajet, Codex apparaît directement en salle de réunion.
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      assert.ok(await tag(page, "codex").evaluate((el) => parseFloat(el.parentElement.style.top) < 30), "saut direct, sans marche");
      // Bulle d'action instantanée, sans fondu (Bureau v3).
      box.socket.send(JSON.stringify(SCENARIO[0][0]));
      await page.waitForFunction(() => { const b = document.querySelector('.v2-otag[data-agent="claude"]').parentElement.previousElementSibling; return b.textContent.endsWith("lit devis-perrin.pdf") && b.style.opacity === "1"; }, null, { timeout: 1_000 });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
