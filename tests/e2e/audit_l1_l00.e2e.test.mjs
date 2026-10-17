// L00 : serveur SQLite jetable ; génération et panne 500 simulées, décisions 409/200 réelles.
import { strict as assert } from "node:assert";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, it } from "node:test";
import { startHarness } from "./harness.mjs";

let harness, db;
const uiBuildCache = {};
beforeEach(async () => {
  harness = await startHarness({ port: 9100, uiBuildCache });
  db = new DatabaseSync(harness.dbPath);
  const at = new Date().toISOString();
  db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("l00", "Plan de devis", "direct", at, at);
}, { timeout: 120_000 });
afterEach(async () => { db?.close(); await harness?.close(); });

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const plan = { project_name: "Devis", project_path: "/tmp/l00", goal: "Préparer le devis de test", executor: "codex",
  tasks: ["Préparer le devis"], constraints: [], files_to_create: [], files_to_modify: [], acceptance_criteria: [], risk_level: "low", requires_human_approval: true };
const captures = process.env.BOBY_AUDIT_CAPTURES;

async function checkButtons(panel, failures) {
  // Mesurer les couleurs finales après réactivation, pas une transition de 160 ms.
  await panel.locator("button.btn:visible").evaluateAll(async buttons => {
    await Promise.all(buttons.flatMap(b => b.getAnimations()).map(a => a.finished.catch(() => {})));
  });
  const issues = await panel.locator("button.btn:visible").evaluateAll((buttons) => {
    const issues = [];
    const canvas = document.createElement("canvas");
    const c = canvas.getContext("2d");
    const luminance = (color) => {
      c.clearRect(0, 0, 1, 1); c.fillStyle = color; c.fillRect(0, 0, 1, 1);
      const pixel = c.getImageData(0, 0, 1, 1).data;
      if (pixel[3] !== 255) issues.push(`couleur non opaque : contraste non mesurable (${color})`);
      const rgb = [...pixel].slice(0, 3).map((v) => {
        v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    for (const b of buttons) {
      const name = b.textContent.trim(), box = b.getBoundingClientRect(), style = getComputedStyle(b);
      const icon = b.querySelector("svg")?.getBoundingClientRect();
      const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      let text, measured = 0;
      while ((text = walker.nextNode())) {
        if (!text.textContent.trim() || text.parentElement.closest("svg")) continue;
        measured++;
        const range = document.createRange(); range.selectNodeContents(text);
        const t = range.getBoundingClientRect();
        if (t.top < box.top || t.bottom > box.bottom || t.left < box.left || t.right > box.right) issues.push(`${name}: texte coupé`);
        if (icon && Math.abs((icon.top + icon.bottom - t.top - t.bottom) / 2) > 2) issues.push(`${name}: icône et texte désalignés`);
      }
      if (!measured) issues.push(`${name}: géométrie du libellé absente`);
      if (!b.disabled) {
        const fg = luminance(style.color), bg = luminance(style.backgroundColor);
        const contrast = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (contrast < 4.5) issues.push(`${name}: contraste ${contrast.toFixed(2)}`);
      }
    }
    return issues;
  });
  failures.push(...issues);
}


for (const [theme, width, height] of [["light", 1440, 900], ["dark", 1440, 900], ["light", 390, 844], ["dark", 390, 844]]) {
  it(`décisions confirmées, ${theme}, ${width}`, async () => {
    let currentId, fail = 0, generation = 0, hold;
    const failures = [];
    const { ctx, page } = await harness.newPage({ width, height, beforeGoto: async (p) => {
      await p.addInitScript((t) => {
        localStorage.setItem("boby.claudeTheme", t);
        window.__tones = 0;
        const original = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function (...args) { window.__tones++; return original.apply(this, args); };
      }, theme);
      await p.route("**/api/settings", async (route) => {
        const response = await route.fetch();
        return json(route, { ...await response.json(), allowedRoots: ["/tmp/l00"] });
      });
      await p.route("**/api/workorder", (route) => {
        currentId = `l00-${theme}-${width}-${++generation}`;
        db.prepare("INSERT INTO work_orders(id,conversation_id,payload,status,created_at) VALUES(?,?,?,?,?)")
          .run(currentId, "l00", JSON.stringify(plan), "draft", new Date().toISOString());
        return json(route, { ok: true, row: { id: currentId, status: "draft", conversation_id: "l00" }, workOrder: plan });
      });
      await p.route("**/api/workorder/*/decision", async (route) => {
        if (hold) await hold;
        return fail === 500 ? json(route, { ok: false, error: "Service indisponible (test 500)" }, 500)
          : fail === -1 ? route.abort("failed") : route.continue();
      });
    } });
    try {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) {
        const res = await page.request.post(`${harness.baseUrl}/api/settings/features`, { data: { key, value: true } });
        assert.equal(res.status(), 200);
      }
      await page.reload({ waitUntil: "networkidle" });
      if (width === 390) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await page.locator(".bclaude__side").getByText("Plan de devis", { exact: true }).click();
      if (width === 390) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Travaux" }).click();
      await page.getByRole("button", { name: "Ordres de travail", exact: true }).click();
      const panel = page.getByRole("region", { name: "Ordres de travail" });
      await panel.getByRole("textbox").first().fill("/tmp/l00");
      const generate = panel.getByRole("button", { name: "Générer l'ordre de travail", exact: true });
      for (const status of [409, 500, -1]) {
        for (const decision of ["approved", "rejected"]) {
          await generate.click();
          await panel.getByText("Préparer le devis de test", { exact: false }).waitFor();
          if (status === 409) db.prepare("UPDATE work_orders SET status = 'rejected' WHERE id = ?").run(currentId);
          fail = status;
          const tonesBefore = await page.evaluate(() => window.__tones);
          const button = panel.getByRole("button", { name: decision === "approved" ? "Approuver" : "Rejeter", exact: true });
          await button.click();
          await page.waitForTimeout(250);
          if (captures && status === 500 && decision === "approved") {
            mkdirSync(captures, { recursive: true });
            await panel.locator(".wo-display").scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(captures, `${theme}-${width}.png`) });
          }
          await checkButtons(panel, failures);
          try {
            assert.equal(await panel.locator(".wo-display .wo-status").first().textContent(), "draft", `${status} ${decision} : statut inchangé`);
            assert.equal(await panel.locator(".execution-section").count(), 0, "aucune exécution proposée");
            assert.equal(await page.evaluate(() => window.__tones), tonesBefore, "aucun son de décision");
            assert.ok(await panel.getByRole("alert").isVisible(), "erreur dans le panneau");
            assert.equal(await button.isEnabled(), true, "reprise possible");
          } catch (error) { failures.push(error.message); }
        }
      }
      fail = 0;
      for (const decision of ["approved", "rejected"]) {
        await generate.click();
        await panel.getByRole("button", { name: "Approuver", exact: true }).waitFor();
        let release;
        hold = new Promise((resolve) => { release = resolve; });
        const tonesBefore = await page.evaluate(() => window.__tones);
        await panel.getByRole("button", { name: decision === "approved" ? "Approuver" : "Rejeter", exact: true }).click();
        try {
          assert.equal(await panel.locator(".wo-display .wo-status").first().textContent(), "draft", "attendre la confirmation");
          assert.equal(await panel.getByRole("button", { name: "Approuver", exact: true }).isDisabled(), true);
          assert.equal(await panel.getByRole("button", { name: "Rejeter", exact: true }).isDisabled(), true);
          assert.equal(await generate.isDisabled(), true, "ne pas remplacer le plan pendant sa décision");
          assert.equal(await page.evaluate(() => window.__tones), tonesBefore);
        } catch (error) { failures.push(error.message); }
        release();
        hold = null;
        await page.waitForFunction((expected) => document.querySelector(".wo-display .wo-status")?.textContent === expected, decision);
        assert.equal(db.prepare("SELECT status FROM work_orders WHERE id = ?").get(currentId).status, decision);
        assert.equal(await panel.locator(".execution-section").count(), decision === "approved" ? 1 : 0);
        assert.ok(await page.evaluate(() => window.__tones) > tonesBefore);
        if (decision === "approved") {
          const launch = panel.getByRole("button", { name: /^Lancer Codex/ });
          await launch.scrollIntoViewIfNeeded();
          if (captures) await page.screenshot({ path: join(captures, `${theme}-${width}-execution.png`) });
          await checkButtons(panel, failures);
          await launch.hover();
          await page.waitForTimeout(200);
          await checkButtons(panel, failures);
        }
      }
      assert.deepEqual(failures, []);
    } finally { await ctx.close(); }
  });
}
