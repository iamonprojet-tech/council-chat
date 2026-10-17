import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => {
  harness = await startHarness({ port: 9134, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const at = new Date().toISOString();
    db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)").run("eur-p", "Projet devise", at, at);
    db.prepare("INSERT INTO engine_runs(id,conversation_id,project_id,goal,status,phase,agentic_run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run("eur-m", "eur-c", "eur-p", "Comparer les devis", "executing", "execute", "eur-ar", at, at);
    db.prepare("INSERT INTO agentic_runs(id,user_id,conversation_id,goal,model,status,iterations,tool_calls,cost_usd,cost_kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("eur-ar", "bibi", "engine:eur-m", "Simulation", "simulation:local", "done", 1, 0, 2.5, "estimated", at, at);
  } finally { db.close(); }
}, { timeout: 120_000 });
after(async () => { await harness?.close(); });
const post = (page, url, body) => page.evaluate(async ([url, body]) => (await fetch(url, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json(), [url, body]);
async function capture(page, name) {
  const out = process.env.BOBY_AUDIT_CAPTURES;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height });
    if ((await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"))) !== (theme === "dark")) {
      await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
    }
    await page.waitForTimeout(250);
    if (name === "bureau") await page.locator(".v2-focus", { hasText: "Coût de la tâche" }).scrollIntoViewIfNeeded();
    if (name === "usage") await page.locator("section", { has: page.locator("#v2h-spend-h") }).scrollIntoViewIfNeeded();
    if (name === "credits") await page.locator("#v2h-cred-h").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `${name}-${theme}-${width}x${height}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test("Accueil, usage et Bureau : même coût converti, origine et taux ; budget serveur conservé", async () => {
  // Même taux et mêmes montants synthétiques dans toutes les vues.
  let hasRates = true;
  let usageUsd = 2.5;
  let usageMissing = false;
  const { ctx, page } = await harness.newPage({ beforeGoto: async p => {
    await p.route("**/api/fx/rates", r => r.fulfill({ json: hasRates ? { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: { USD: 1.25 }, last_known: false } : { ok: false } }));
    const provider = { mode: "cle_api", windows: [], spent_today_usd: 1, spent_month_usd: 4, source: "compte", read_at: new Date().toISOString() };
    await p.route("**/api/usage/quotas", r => r.fulfill({ json: { ok: true,
      providers: [
        { ...provider, id: "zero", name: "Solde nul", balance: { amount: 0, currency: "USD" } },
        { ...provider, id: "balance", name: "Solde positif", balance: { amount: 2.5, currency: "USD" }, detail: "Information fournisseur conservée" },
        { ...provider, id: "quota", name: "Quota abonnement", mode: "abonnement", windows: [{ label: "Session", used_pct: 40, resets_at: null }] },
        { ...provider, id: "local", name: "IA locale", mode: "locale", balance: { amount: 2.5, currency: "USD" } },
      ], today: { spent_usd: 2.5, limit_usd: 25, limit_spent_usd: 2.5 }, month: { spent_usd: 2.5, budget_usd: 250 },
    } }));
    await p.route("**/api/usage/costs", r => r.fulfill({ status: usageMissing ? 502 : 200, json: usageMissing ? { error: "Agrégat indisponible" } : {
      basis: "persisted_messages_estimate_v1", timezone: "UTC",
      days: Array.from({ length: 7 }, (_, i) => ({ date: new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10), estimatedUsd: i === 6 ? usageUsd : 0 })),
      totalEstimatedUsd: usageUsd, dailyBudgetUsd: 25, agentCostsUsd: [0, 0, 0, 0, 0, 0, 2.5],
    } }));
  } });
  try {
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await post(page, "/api/settings/features", { key, value: true });
    await post(page, "/api/settings/ui-prefs", { currency: "EUR" });
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil", exact: true }).click();
    const row = page.locator(".v2h-run", { hasText: "Comparer les devis" });
    await row.waitFor();
    await page.locator("#v2h-spend-h").waitFor();
    const homeCost = await row.locator(".v2h-run__cost").innerText();
    const usage = page.locator("section", { has: page.locator("#v2h-spend-h") });
    await capture(page, "accueil");
    const usageCost = await usage.innerText();
    await usage.scrollIntoViewIfNeeded();
    await capture(page, "usage");
    await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Travaux", exact: true }).click();
    await page.getByRole("button", { name: "Le bureau", exact: true }).click();
    await page.locator(".v2-rrow--task", { hasText: "Comparer les devis" }).click();
    const bureau = page.locator(".v2-focus", { hasText: "Coût de la tâche" });
    await bureau.waitFor();
    await capture(page, "bureau");
    assert.match(homeCost, /2,00\s*€/);
    assert.match(usageCost, /2,00\s*€/);
    assert.match(await bureau.innerText(), /2,00\s*€/);
    await bureau.getByRole("button", { name: /détail de conversion/ }).click();
    await page.getByRole("dialog").filter({ hasText: /montant d'origine 2,50.*\$.*taux BCE du 14 oct. 2026/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil", exact: true }).click();
    await usage.getByRole("button", { name: /détail de conversion/ }).click();
    await page.getByRole("dialog").filter({ hasText: /montant d'origine 2,50.*\$.*taux BCE du 14 oct. 2026/ }).waitFor();
    await page.keyboard.press("Escape");
    await row.locator(".v2h-run__main").click();
    const task = page.getByRole("dialog", { name: "Comparer les devis", exact: true });
    await task.getByRole("button", { name: /détail de conversion/ }).click();
    await page.getByRole("dialog").filter({ hasText: /montant d'origine 2,50.*\$.*taux BCE du 14 oct. 2026/ }).last().waitFor();
    await page.keyboard.press("Escape");
    await task.getByRole("button", { name: "Fermer le détail" }).click();
    const credit = name => page.locator(".v2h-crow", { hasText: name });
    assert.equal(await credit("Solde nul").locator(".v2h-crow__val").innerText(), "Épuisé");
    assert.match(await credit("Solde positif").innerText(), /Information fournisseur conservée/);
    assert.match(await credit("Solde positif").locator(".v2h-crow__val").innerText(), /2,00\s*€/);
    assert.match(await credit("Quota abonnement").locator(".v2h-crow__val").innerText(), /60/);
    assert.equal(await credit("IA locale").locator(".v2h-crow__val").innerText(), "Illimitée");
    await credit("Solde positif").scrollIntoViewIfNeeded();
    await capture(page, "credits");
    hasRates = false;
    await page.reload({ waitUntil: "networkidle" });
    await row.getByText(/taux indisponible/).waitFor();
    assert.match(await row.locator(".v2h-run__cost").innerText(), /2,50\s*\$/);
    const server = await page.evaluate(async () => (await fetch("/api/usage/costs")).json());
    assert.equal(server.dailyBudgetUsd, 25);
    assert.equal(server.totalEstimatedUsd, 2.5);
    // Les anciennes surfaces restent couvertes sans dépendre des flags activés par défaut.
    hasRates = true;
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await post(page, "/api/settings/features", { key, value: false });
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Afficher le panneau système" }).click();
    const legacyUsage = page.locator(".bclaude__sys-sec").filter({ hasText: "Usage estimé 7j" });
    await legacyUsage.getByRole("button", { name: /2,00.*€.*détail/ }).waitFor();
    usageUsd = 0.004;
    await page.reload({ waitUntil: "networkidle" });
    await legacyUsage.getByText(/moins de 0,01.*€/).waitFor();
    assert.equal(await legacyUsage.getByText("0,00 €", { exact: true }).count(), 0);
    usageMissing = true;
    await page.reload({ waitUntil: "networkidle" });
    await legacyUsage.getByText("Indisponible", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally { await ctx.close(); }
});
