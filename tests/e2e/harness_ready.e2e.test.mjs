import { strict as assert } from "node:assert";
import { after, before, it } from "node:test";
import { createPageRateTracker, startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 18988 }); }, { timeout: 180_000 });
after(async () => { await harness?.close(); });

it("ouvre le cockpit pendant une requête de fond encore en vol", async () => {
  let backgroundRoute;
  const { ctx, page } = await harness.newPage({
    readySelector: ".bclaude__top",
    beforeGoto: async (target) => {
      target.setDefaultNavigationTimeout(15_000);
      await target.route("**/__fond_de_test", (route) => { backgroundRoute = route; });
      await target.addInitScript(() => {
        void fetch("/__fond_de_test").then(() => { window.fondTermine = true; });
      });
    },
  });
  try {
    assert.equal(await page.locator(".bclaude__top").isVisible(), true);
    assert.ok(backgroundRoute);
    assert.equal(await page.evaluate(() => window.fondTermine), undefined);
    await backgroundRoute.fulfill({ json: { ok: true } });
    await page.waitForFunction(() => window.fondTermine === true);
  } finally {
    await ctx.close();
  }
});

it("conserve le statut HTTP lorsque le document lui-même est en panne", async () => {
  await assert.rejects(harness.newPage({
    path: "/__document_en_panne",
    readySelector: ".bclaude__top",
    beforeGoto: (page) => page.route("**/__document_en_panne", (route) =>
      route.fulfill({ status: 503, contentType: "text/html", body: "<main>Serveur indisponible</main>" })),
  }), /HTTP 503/);
});


it("sépare les lectures, écritures et connexions avant d'ouvrir la page suivante", () => {
  let time = 0;
  const counter = createPageRateTracker(() => time);
  for (let i = 0; i < 3000; i++) counter.record("/api/status", i % 2 ? "GET" : "HEAD");
  for (let i = 0; i < 120; i++) counter.record("/api/preferences", "POST");
  for (let i = 0; i < 4; i++) counter.record("/api/auth/login", "POST");
  assert.equal(counter.remainingWaitMs(), 0);
  time = 100;
  counter.record("/api/status", "GET");
  assert.equal(counter.remainingWaitMs(), 59_901);
  time = 60_001;
  assert.equal(counter.remainingWaitMs(), 0);
  for (let i = 0; i < 121; i++) counter.record("/api/preferences", "PATCH");
  assert.equal(counter.remainingWaitMs(), 60_001);
  time += 60_001;
  assert.equal(counter.remainingWaitMs(), 0);
  for (let i = 0; i < 5; i++) counter.record("/api/auth/login", "POST");
  assert.equal(counter.remainingWaitMs(), 60_001);
});
