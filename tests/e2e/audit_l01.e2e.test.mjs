// Vrai catalogue et vraies routes du laboratoire ; aucune connexion fournisseur.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;
const uiBuildCache = {};
beforeEach(async () => { harness = await startHarness({ port: 9102, uiBuildCache }); }, { timeout: 120_000 });
afterEach(async () => { await harness?.close(); });

async function catalogue({ width = 1440, height = 900, theme = "light" } = {}) {
  const opened = await harness.newPage({ width, height, beforeGoto: async (page) => {
    await page.addInitScript((value) => localStorage.setItem("boby.claudeTheme", value), theme);
  } });
  const { page } = opened;
  page.setDefaultTimeout(15_000);
  for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) {
    const result = await page.evaluate(async (key) => (await fetch("/api/settings/features", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
    })).json(), key);
    assert.equal(result.ok, true);
  }
  await page.reload({ waitUntil: "networkidle" });
  if (width < 900) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await goTo(page, "Catalogue");
  await page.getByRole("heading", { name: "Catalogue de connecteurs" }).waitFor();
  return opened;
}

async function fiche(page, name) {
  await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).fill(name);
  await page.getByRole("button", { name: `Ouvrir ${name}`, exact: true }).click();
  return page.getByRole("dialog", { name, exact: true });
}

// Depuis que le catalogue ne propose de fiche que pour ce qui se branche depuis l'écran (#385),
// un service annoncé seulement n'a ni carte ni fiche : il est nommé sous « Pas encore disponible ».
async function annonceSeulement(page, name) {
  await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).fill(name);
  assert.equal(await page.getByRole("button", { name: `Ouvrir ${name}`, exact: true }).count(), 0, name);
  await page.locator("details").filter({ hasText: "Pas encore disponible" }).evaluate((node) => { node.open = true; });
  await page.locator("details li").filter({ hasText: name }).first().waitFor();
}

test("captures du formulaire et de la méthode native dans les quatre variantes", async () => {
  const directory = process.env.AUDIT_L01_CAPTURES;
  if (directory) mkdirSync(directory, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
    const { page, ctx } = await catalogue({ width, height, theme });
    try {
      for (const name of ["Notion", "SQLite", "Slack"]) {
        if (name !== "Slack") { await annonceSeulement(page, name); continue; }
        const modal = await fiche(page, name);
        await modal.getByRole("button", { name: "Annuler" }).waitFor();
        await page.waitForTimeout(400);
        if (directory) await page.screenshot({ animations: "disabled", path: join(directory, `${name.toLowerCase()}-${width}x${height}-${theme}.png`) });
        assert.equal(await modal.locator("input").count(), 0, name);
        await modal.getByRole("button", { name: "Annuler" }).click();
      }
    } finally { await ctx.close(); }
  }
}, { timeout: 120_000 });

test("les 17 impasses et les stdio ne proposent ni saisie ni installation", async () => {
  const { page, ctx } = await catalogue();
  let posts = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/marketplace/install/")) posts++; });
  try {
    const entries = await page.evaluate(async () => (await (await fetch("/api/connectors/marketplace")).json()).marketplace);
    const unavailable = entries.filter((entry) => entry.auth_type === "api_key" && !entry.coming_soon);
    assert.equal(unavailable.every((entry) => entry.connectable === false), true);
    assert.ok(unavailable.length >= 17, `${unavailable.length} impasses`);
    for (const entry of [...unavailable, ...entries.filter((entry) => entry.mcp_transport === "stdio")]) {
      await annonceSeulement(page, entry.name);
      assert.equal(await page.locator('input[type="password"]').count(), 0, entry.id);
    }
    assert.equal(posts, 0);
  } finally { await ctx.close(); }
});

test("les natifs indiquent la vraie méthode ; Slack ouvre les réglages existants", async () => {
  // Le labo ne lance pas le bootstrap : seule la fiche locale est amorcée, aucun fournisseur.
  const db = new DatabaseSync(harness.dbPath);
  db.prepare("INSERT INTO tools_registry (tool_id, server_id, install_status, last_seen, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("slack.list_channels", "slack", "pending", new Date().toISOString(), new Date().toISOString());
  db.close();
  const { page, ctx } = await catalogue();
  try {
    for (const name of ["GitHub", "Tavily", "Perplexity", "Supabase", "Telegram", "Pennylane", "Slack"]) {
      if (["GitHub", "Tavily", "Perplexity", "Supabase"].includes(name)) { await annonceSeulement(page, name); continue; }
      const modal = await fiche(page, name);
      assert.equal(await modal.locator("input").count(), 0);
      await modal.getByRole("button", { name: "Ouvrir les réglages de connexion" }).waitFor();
      if (name !== "Slack") await modal.getByRole("button", { name: "Annuler" }).click();
      else {
        await modal.getByRole("button", { name: "Ouvrir les réglages de connexion" }).click();
        await page.locator(".connectors-admin").waitFor();
        await page.locator(".connectors-admin .bg-panel").filter({ has: page.locator('[title="Slack"]') }).getByRole("button", { name: "Configurer", exact: true }).click();
        await page.getByText("Bot token Slack", { exact: true }).waitFor();
      }
    }
  } finally { await ctx.close(); }
});
