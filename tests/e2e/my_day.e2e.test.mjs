// Spec 019 PR 3 — « Ma journée » contre le vrai serveur de labo : masquée gate
// éteinte, états vides utiles, un travail réel du jour ouvre son écran.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8893 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

async function api(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, {
      method: m,
      credentials: "same-origin",
      headers: b ? { "content-type": "application/json" } : {},
      body: b ? JSON.stringify(b) : undefined,
    });
    return r.json();
  }, [method, url, body]);
}

describe("Ma journée", () => {
  it("gate éteinte : aucune entrée ; allumée : blocs, état vide et lien vers l'écran", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const nav = page.getByRole("button", { name: "Ma journée", exact: true });
      assert.equal(await nav.count(), 0, "masquée par défaut");

      assert.equal((await api(page, "POST", "/api/settings/features", { key: "day.screen.enabled", value: true })).ok, true);
      assert.equal((await api(page, "POST", "/api/routines/enabled", { enabled: true })).ok, true);
      const created = await api(page, "POST", "/api/routines", {
        name: "Point du matin", cron: "0 8 * * 1-5", action: { kind: "notify", text: "Bonjour" },
        deliver: { telegram: false, push: false },
      });
      assert.equal((await api(page, "POST", `/api/routines/${created.routine.id}/run`)).ok, true);

      await page.reload({ waitUntil: "networkidle" });
      await nav.click();
      await page.getByRole("heading", { name: "Ma journée", level: 1 }).waitFor();
      await page.getByText(/dépensés sur .* aujourd'hui/).waitFor();
      await page.getByText(/^Rien à valider\./).waitFor();
      await page.getByText(/^Rien à reprendre/).waitFor();
      const item = page.getByRole("button", { name: /^Point du matin, terminé · .*Ouvrir les routines$/ });
      await item.click();
      await page.getByLabel("Routines planifiées").waitFor();
    } finally {
      await ctx.close();
    }
  });
});
