import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 8978 }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
async function capture(page, suffix = "") {
  const out = process.env.BOBY_AUDIT_CAPTURES;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height });
    const toggle = page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true });
    if (await toggle.count()) await toggle.click();
    await page.screenshot({ path: join(out, `${process.env.BOBY_AUDIT_PHASE ?? "apres"}${suffix}-${theme}-${width}x${height}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test("L08 : planning lisible, aperçu obligatoire, livraison explicite et arrêt individuel", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.getByRole("button", { name: "Travaux", exact: true }).click();
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const panel = page.getByLabel("Routines planifiées");
    await panel.waitFor();
    await capture(page);
    assert.equal(await panel.getByRole("combobox", { name: /^Répétition/ }).count(), 1);
    await panel.getByLabel("Nom", { exact: true }).fill("Point du lundi");
    await panel.getByRole("combobox", { name: /^Action/ }).selectOption("notify");
    await panel.getByLabel("Texte", { exact: true }).fill("Message local de test");
    const create = panel.getByRole("button", { name: "Créer", exact: true });
    assert.equal(await create.isDisabled(), true);
    await panel.getByRole("combobox", { name: /^Répétition/ }).selectOption("1");
    await panel.getByLabel("Heure", { exact: true }).fill("08:00");
    await panel.getByText("Tous les lundis à 08:00", { exact: true }).waitFor();
    assert.match(await panel.innerText(), /Telegram.*configuré/s);
    assert.match(await panel.innerText(), /notifications.*autorisées/s);
    assert.match(await panel.innerText(), /Historique/);
    let failPreview = true;
    let holdPreview;
    await page.route("**/api/routines/preview", route => holdPreview ? holdPreview(route) : failPreview
      ? route.fulfill({ status: 500, json: { ok: false, error: "Aperçu indisponible" } }) : route.continue());
    await panel.getByRole("button", { name: "Aperçu", exact: true }).click();
    await panel.getByText("Aperçu indisponible", { exact: true }).waitFor();
    assert.equal(await create.isDisabled(), true);
    failPreview = false;
    const response = page.waitForResponse(r => r.url().endsWith("/api/routines/preview"));
    await panel.getByRole("button", { name: "Aperçu", exact: true }).click();
    const { next } = await (await response).json();
    assert.equal(next.length, 3);
    for (const iso of next) {
      const date = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
      assert.match(date, /lundi.*08:00/);
    }
    await panel.getByText(/Prochains passages — Europe\/Paris/).waitFor();
    await capture(page);
    assert.equal(await create.isDisabled(), false);
    const held = new Promise(resolve => { holdPreview = resolve; });
    await panel.getByRole("button", { name: "Aperçu", exact: true }).click();
    const oldRequest = await held;
    await panel.getByLabel("Heure", { exact: true }).fill("09:00");
    await oldRequest.fulfill({ json: { ok: true, next } });
    holdPreview = null;
    await page.waitForTimeout(50);
    assert.equal(await create.isDisabled(), true);
    assert.equal(await panel.getByText(/Prochains passages/).count(), 0);
    await panel.getByRole("button", { name: "Aperçu", exact: true }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll("button")].find(b => b.textContent === "Créer")?.disabled);
    await create.click();
    const row = panel.locator(".wf-banner").filter({ has: page.getByText("Point du lundi", { exact: true }) });
    await row.getByRole("button", { name: "Arrêter cette routine", exact: true }).waitFor();
    let failStop = true;
    await page.route("**/api/routines/*", route => route.request().method() === "PATCH" && failStop
      ? route.fulfill({ status: 500, json: { ok: false, error: "Arrêt indisponible" } }) : route.continue());
    await row.getByRole("button", { name: "Arrêter cette routine", exact: true }).click();
    await panel.getByText("Arrêt indisponible", { exact: true }).waitFor();
    assert.equal(await row.getByRole("button", { name: "Arrêter cette routine", exact: true }).count(), 1);
    failStop = false;
    await row.getByRole("button", { name: "Arrêter cette routine", exact: true }).click();
    await row.getByText("Arrêtée", { exact: true }).waitFor();
    const list = await page.evaluate(async () => (await fetch("/api/routines")).json());
    assert.equal(list.routines[0].enabled, false);
    assert.equal(list.routines[0].nextRunAt, null);
    await row.scrollIntoViewIfNeeded();
    await capture(page, "-arret");
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Travaux", exact: true }).click();
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await panel.getByText("Arrêtée", { exact: true }).waitFor();
    await row.getByRole("button", { name: "Reprendre", exact: true }).click();
    await row.getByText(/Reprise — Europe\/Paris/).waitFor();
    assert.equal((await page.evaluate(async () => (await fetch("/api/routines")).json())).routines[0].enabled, false);
    await row.getByRole("button", { name: "Confirmer la reprise", exact: true }).click();
    await row.getByRole("button", { name: "Arrêter cette routine", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally { await ctx.close(); }
});
test("L08 : une coupure réseau de l'aperçu reste visible et permet de réessayer", async t => {
  for (const resume of [false, true]) await t.test(resume ? "reprise" : "création", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      if (resume) await page.evaluate(async () => fetch("/api/routines", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Reprise réseau", cron: "0 8 * * 1", enabled: false,
          action: { kind: "notify", text: "Test" }, deliver: { telegram: false, push: false } }),
      }));
      await page.getByRole("button", { name: "Travaux", exact: true }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const panel = page.getByLabel("Routines planifiées");
      const row = panel.locator(".wf-banner").filter({ has: page.getByText("Reprise réseau", { exact: true }) });
      const action = resume ? row.getByRole("button", { name: "Reprendre", exact: true }) : panel.getByRole("button", { name: "Aperçu", exact: true });
      await page.route("**/api/routines/preview", route => route.abort("failed"));
      await action.click();
      await panel.getByText("Aperçu indisponible : vérifiez la connexion.", { exact: true }).waitFor({ timeout: 2000 });
      assert.equal(await panel.getByRole("button", { name: "Créer", exact: true }).isDisabled(), true);
      assert.equal(await panel.getByRole("button", { name: "Confirmer la reprise", exact: true }).count(), 0);
      assert.deepEqual(errors, []);
      await page.unroute("**/api/routines/preview");
      await action.click();
      await panel.getByText(resume ? /Reprise — Europe\/Paris/ : /Prochains passages — Europe\/Paris/).waitFor();
    } finally { await ctx.close(); }
  });
});
