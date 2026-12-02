import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, it } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => {
  harness = await startHarness({ port: 8997, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    for (const width of [1440, 390]) for (const count of [12, 80]) {
      const cid = `saisie-${count}-${width}`;
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run(cid, `Devis atelier ${count} ${width}`, "direct", new Date().toISOString(), new Date().toISOString());
      const insert = db.prepare("INSERT INTO messages(id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
      for (let i = 0; i < count; i++) {
        insert.run(`${cid}-${i}`, cid, i % 2 ? "assistant" : "user", i % 2 ? "claude" : "user", i % 2 ? "Claude" : "Vous", 1, 0,
          i % 2 ? `Réponse ${i}.\n\n${"Préparation du chantier et détail des fournitures.\n\n".repeat(8)}` : `Demande ${i}`, "done", "{}", new Date(Date.now() - (count - i) * 1000).toISOString());
      }
    }
  } finally { db.close(); }
}, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

for (const width of [1440, 390]) for (const count of [12, 80]) {
  it(`saisie : position conservée, ${count} messages, ${width}px`, async () => {
    const { ctx, page } = await harness.newPage({ width, height: 900 });
    const progress = new Map();
    page.on("websocket", socket => socket.on("framereceived", frame => {
      const event = JSON.parse(String(frame.payload));
      if (["message.chunk", "message.chunk.batch"].includes(event.type) && event.delta.includes("Avancement du devis")) {
        progress.set(event.messageId, (progress.get(event.messageId) ?? 0) + 1);
      }
    }));
    try {
      await page.evaluate(async () => {
        for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await fetch("/api/settings/features", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
        });
      });
      await page.reload({ waitUntil: "networkidle" });
      const menu = page.getByRole("button", { name: "Ouvrir le menu" });
      if (width === 390) await menu.click();
      await page.locator(".bclaude__side").getByText(`Devis atelier ${count} ${width}`, { exact: true }).click();
      const box = page.locator(".bclaude__scroll");
      const input = page.locator(".bclaude__dock textarea").first();
      await page.locator(".v2-thread").waitFor();
      await input.focus();
      for (const position of ["bas", "lecture", "streaming-bas", "streaming-lecture"]) {
        await input.fill("");
        if (position.startsWith("streaming")) {
          await input.fill(`E2E_SCROLL_PROBE devis ${position}`);
          await page.getByRole("button", { name: "Envoyer", exact: true }).click();
          await page.getByText(`E2E_SCROLL_PROBE devis ${position}`, { exact: true }).waitFor();
          await page.locator(".v2-turn").last().getByText("Avancement du devis 0.", { exact: true }).waitFor();
          await input.focus();
        }
        await page.waitForTimeout(300); // Laisser finir le redimensionnement du brouillon vidé.
        await box.evaluate((el, p) => { el.scrollTop = p.endsWith("bas") ? el.scrollHeight : Math.max(200, el.scrollHeight - el.clientHeight - 600); }, position);
        await page.waitForTimeout(500);
        const initial = await box.evaluate(el => el.scrollTop);
        if (!position.endsWith("bas")) assert.ok(await box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop > 160), `${position} : lecture hors de la zone de suivi automatique`);
        assert.ok(initial > 200, "historique effectivement défilé");
        const currentStream = position.startsWith("streaming") ? [...progress.keys()].at(-1) : undefined;
        const chunksBeforeTyping = progress.get(currentStream) ?? 0;
        let expected = "";
        for (const char of "Merci de modifier le prix du devis et l’adresse du chantier. ".repeat(2)) {
          await page.keyboard.type(char);
          expected += char;
          // Mesurer le recalage dans le moteur de rendu, sans facturer au navigateur
          // le temps de planification de commandes Playwright entre deux mesures.
          const sample = await box.evaluate(async (el, bottom) => {
            const frame = () => new Promise(requestAnimationFrame);
            const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop;
            await frame();
            await frame();
            const started = performance.now();
            while (bottom && gap() >= 3 && performance.now() - started < 500) await frame();
            return { top: el.scrollTop, gap: gap(), text: document.querySelector(".bclaude__dock textarea").value };
          }, position.endsWith("bas"));
          assert.equal(sample.text, expected);
          if (position.endsWith("bas")) assert.ok(sample.gap < 3,
            `${position}, caractère ${JSON.stringify(char)} : écart au bas ${sample.gap} px`);
          else assert.ok(Math.abs(sample.top - initial) < 3,
            `${position}, caractère ${JSON.stringify(char)} : avant=${initial}, après=${sample.top}`);
        }
        if (position.startsWith("streaming")) {
          assert.ok(currentStream && progress.get(currentStream) > chunksBeforeTyping,
            "le flux a transmis au moins un nouveau fragment pendant la saisie");
          assert.ok(await page.getByRole("button", { name: "Arrêter", exact: true }).isVisible(), "réponse encore en streaming après la saisie");
          await page.getByRole("button", { name: "Arrêter", exact: true }).click();
          await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
        }
      }
    } catch (error) {
      process.stderr.write(`${String(error)}\n`);
      if (process.env.BOBY_SCROLL_EVIDENCE) await page.screenshot({ path: `${process.env.BOBY_SCROLL_EVIDENCE}/defilement-${count}-${width}.png` });
      throw error;
    } finally { await ctx.close(); }
  });
}
