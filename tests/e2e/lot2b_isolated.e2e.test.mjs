// Parcours isolés Marketplace / Connecteurs / MCP / erreurs. Aucun provider externe.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8793 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("lot2b isolé", () => {
  it("Catalogue : états visibles, pas de READY inventé", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Catalogue");
      await page.getByRole("heading", { name: "Catalogue de connecteurs" }).waitFor({ timeout: 10_000 });
      // Rien n'est branchable dans le labo : les services annoncés sont sous « Pas encore disponible ».
      await page.getByText("Pas encore disponible").click();
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("Catalogue de connecteurs"), true);
      assert.equal(body.includes("GitHub"), true);
      assert.equal(body.includes("Chargement du catalogue"), false);
      assert.equal(body.includes("PR77"), false);
    } finally {
      await ctx.close();
    }
  });

  it("Connecteurs : erreurs HTTP visibles, pas stdio", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Connecteurs");
      await page.waitForTimeout(400);
      const body = await page.locator("body").innerText();
      assert.match(body, /Services branchés|Services à clé/);
      assert.doesNotMatch(body, /Stdio/);
    } finally {
      await ctx.close();
    }
  });

  it("Réglages : McpPanel état explicite sans conversation ou sans activation externe", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await page.waitForTimeout(400);
      const body = await page.locator("body").innerText();
      assert.match(body, /SERVEURS MCP|Outils MCP de cette conversation/);
      assert.match(body, /Disponible|Indisponible|Non pris en charge|Aucune conversation/);
      assert.doesNotMatch(body, /PR77/);
    } finally {
      await ctx.close();
    }
  });
});
