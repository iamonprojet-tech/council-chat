// Lien direct (app Mac) contre le vrai serveur de labo : `?nav=inbox` ouvre « À valider »
// au chargement, `?nav=new` posé par history.pushState + popstate ouvre une nouvelle
// demande sans recharger la page ; le paramètre disparaît de l'adresse dans les deux cas.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8951 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("lien direct ?nav=", () => {
  it("inbox au chargement, new par popstate, adresse nettoyée", async () => {
    const { ctx, page } = await harness.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      const on = await page.evaluate(async () => (await fetch("/api/settings/features", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
      })).json());
      assert.equal(on.ok, true, JSON.stringify(on));

      await page.goto(`${harness.baseUrl}/?nav=inbox`, { waitUntil: "networkidle" });
      const inbox = page.locator("nav[aria-label=\"Espaces\"] button[aria-current=\"page\"]", { hasText: "À valider" });
      await inbox.waitFor();
      assert.equal(new URL(page.url()).search, "");

      const before = await page.evaluate(() => performance.getEntriesByType("navigation").length);
      await page.evaluate(() => {
        history.pushState(null, "", "/?nav=new");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      // « Nouvelle demande » n'ouvre plus de conversation avant le premier envoi : la zone de saisie suffit.
      await page.locator(".bclaude__dock textarea").first().waitFor();
      assert.equal(new URL(page.url()).search, "");
      assert.equal(await page.evaluate(() => performance.getEntriesByType("navigation").length), before, "aucun rechargement");

      // Interface v2 éteinte : pas d'écran « À valider », le lien retombe sur la discussion.
      const off = await page.evaluate(async () => (await fetch("/api/settings/features", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "ui.v2.enabled", value: false }),
      })).json());
      assert.equal(off.ok, true, JSON.stringify(off));
      await page.goto(`${harness.baseUrl}/?nav=inbox`, { waitUntil: "networkidle" });
      await page.locator("textarea").first().waitFor();
      assert.equal(new URL(page.url()).search, "");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
