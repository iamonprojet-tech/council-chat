import { strict as assert } from "node:assert";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;
let seed;
before(async () => {
  harness = await startHarness({ port: 8869 });
  const seeded = spawnSync(process.execPath, [fileURLToPath(new URL("./fixtures/seed-tool-result.mjs", import.meta.url)), harness.dbPath], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)), encoding: "utf8", timeout: 30000,
    env: { PATH: process.env.PATH, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
  });
  assert.equal(seeded.status, 0, seeded.stderr + seeded.stdout);
  seed = JSON.parse(seeded.stdout.trim().split("\n").at(-1));
}, { timeout: 180000 });
after(async () => { if (harness) await harness.close(); });

async function openResults(page) {
  await goTo(page, "Runs agentiques");
  await page.getByText("Retrouver la preuve centrale", { exact: true }).click();
  const results = page.getByRole("region", { name: "Résultats conservés" });
  await results.getByRole("button", { name: /Consulter filesystem.read_text_file/ }).click();
  await results.locator("pre").waitFor();
  return results;
}

test("cockpit réel : rechercher le milieu, consulter la provenance et retrouver après redémarrage", async () => {
  let { ctx, page } = await harness.newPage();
  try {
    let results = await openResults(page);
    assert.ok(!(await results.locator("pre").innerText()).includes("PREUVE_CENTRALE"));
    await results.getByRole("button", { name: "Passage suivant" }).click();
    await results.getByText(/Passage 1000–2000/).waitFor();
    await results.getByLabel("Rechercher dans le résultat").fill("PREUVE_CENTRALE");
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.locator("pre").filter({ hasText: "le contrôle B17 a échoué" }).waitFor();
    await results.getByText("Provenance du passage", { exact: true }).click();
    assert.ok((await results.innerText()).includes(seed.reference.result_id));
    assert.ok((await results.innerText()).includes(seed.reference.sha256));
    await results.getByLabel("Rechercher dans le résultat").fill("aucune correspondance possible");
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.getByText("Aucune correspondance dans ce résultat.", { exact: true }).waitFor();
    await ctx.close();
    await harness.restartServer();
    const restarted = await harness.newPage();
    page = restarted.page; ctx = restarted.ctx;
    results = await openResults(page);
    await results.getByLabel("Rechercher dans le résultat").fill("PREUVE_CENTRALE");
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.locator("pre").filter({ hasText: "le contrôle B17 a échoué" }).waitFor();
    const response = await ctx.request.get(`${harness.baseUrl}/api/agentic/runs/${seed.run.id}`);
    assert.deepEqual((await response.json()).events.map((event) => event.tool_id), ["filesystem.read_text_file", "boby.read_result"]);
  } finally { await ctx.close(); }
});

test("les erreurs de consultation sont visibles", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const results = await openResults(page);
    let attempt = 0;
    await page.route("**/api/agentic/runs/*/results/*?*", async (route) => {
      attempt++;
      if (attempt === 1) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Résultat expiré" }) });
      if (attempt === 2) return route.abort("failed");
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false }) });
    });
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.getByRole("alert").filter({ hasText: "Résultat expiré" }).waitFor();
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.getByRole("alert").waitFor();
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await results.getByRole("alert").filter({ hasText: "Lecture indisponible" }).waitFor();
  } finally { await ctx.close(); }
});


test("les nouveaux résultats arrivent sans fermer la mission ouverte", async () => {
  const { ctx, page } = await harness.newPage();
  const producer = fork(fileURLToPath(new URL("./fixtures/seed-tool-result.mjs", import.meta.url)), [harness.dbPath, "--deferred"], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)), execArgv: [], silent: true,
    env: { PATH: process.env.PATH, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
  });
  const finished = once(producer, "exit");
  let diagnostic = "";
  producer.stderr.on("data", data => { diagnostic += data; });
  producer.stdout.resume();
  try {
    const { runId, goal } = await Promise.race([
      once(producer, "message").then(([ready]) => ready),
      finished.then(([code]) => { throw new Error(`Préparation de la mission interrompue (${code}) : ${diagnostic}`); }),
    ]);
    const path = `/api/agentic/runs/${runId}`;
    const readState = async () => {
      const [detail, refs] = await Promise.all([
        ctx.request.get(harness.baseUrl + path), ctx.request.get(harness.baseUrl + path + "/results"),
      ]);
      assert.equal(detail.status(), 200);
      assert.equal(refs.status(), 200);
      return Promise.all([detail.json(), refs.json()]);
    };
    const [initial, empty] = await readState();
    assert.equal(initial.run.id, runId);
    assert.equal(initial.run.status, "running");
    assert.deepEqual(initial.events, []);
    assert.deepEqual(empty.results, []);
    await goTo(page, "Runs agentiques");
    await page.getByText(goal, { exact: true }).click();
    const results = page.getByRole("region", { name: "Résultats conservés" });
    await results.getByText("Aucun résultat long conservé pour cette mission.", { exact: true }).waitFor();

    producer.send("publish");
    const [code] = await finished;
    assert.equal(code, 0, diagnostic);
    const [done, observed] = await readState();
    assert.equal(done.run.id, runId);
    assert.equal(done.run.status, "done");
    assert.deepEqual(done.events.map(event => event.tool_id), ["filesystem.read_text_file", "boby.read_result"]);
    assert.equal(observed.results.length, 1);
    // Le polling de l'écran ouvert doit livrer la référence sans clic de rafraîchissement.
    const reference = observed.results[0];
    const consult = results.getByRole("button", { name: /Consulter filesystem.read_text_file/ });
    await consult.waitFor({ timeout: 25_000 });
    await consult.click();
    const passage = results.locator("pre");
    await passage.filter({ hasText: "début normal" }).waitFor();
    await results.getByText("Provenance du passage", { exact: true }).click();
    assert.ok((await results.innerText()).includes(reference.result_id));
    const before = await passage.innerText();
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path + "/results" && r.ok()),
      results.getByRole("button", { name: "Actualiser les résultats" }).click(),
    ]);
    assert.equal(await passage.innerText(), before, "l'actualisation garde le passage sélectionné");
  } finally {
    if (producer.exitCode === null && producer.signalCode === null) producer.kill();
    await finished;
    await ctx.close();
  }
});

test("une lecture tardive ne remplace pas le passage choisi ensuite", async () => {
  const { ctx, page } = await harness.newPage();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let observed;
  const pending = new Promise((resolve) => { observed = resolve; });
  try {
    const results = await openResults(page);
    let count = 0;
    await page.route("**/api/agentic/runs/*/results/*?*", async (route) => {
      const response = await route.fetch();
      if (++count === 1) { observed(); await held; }
      await route.fulfill({ response });
    });
    await results.getByLabel("Rechercher dans le résultat").fill("PREUVE_CENTRALE");
    await results.getByRole("button", { name: "Rechercher le passage" }).click();
    await pending;
    await results.getByRole("button", { name: /Consulter filesystem.read_text_file/ }).click();
    await results.locator("pre").filter({ hasText: "début normal" }).waitFor();
    release();
    await page.waitForLoadState("networkidle");
    assert.ok(!(await results.locator("pre").innerText()).includes("PREUVE_CENTRALE"));
    assert.equal(await results.getByLabel("Rechercher dans le résultat").inputValue(), "");
  } finally { release(); await ctx.close(); }
});


test("un chargement de références en échec peut être repris explicitement", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    let attempts = 0;
    await page.route(`**/api/agentic/runs/${seed.run.id}/results`, async (route) => {
      attempts++;
      if (attempts === 1) return route.abort("failed");
      if (attempts === 2) return route.fulfill({ json: { ok: true } });
      return route.continue();
    });
    await goTo(page, "Runs agentiques");
    await page.getByText("Retrouver la preuve centrale", { exact: true }).click();
    const results = page.getByRole("region", { name: "Résultats conservés" });
    await results.getByRole("alert").filter({ hasText: "Impossible de charger" }).waitFor();
    await results.getByRole("button", { name: "Actualiser les résultats" }).click();
    await page.waitForLoadState("networkidle");
    await results.getByRole("button", { name: "Actualiser les résultats" }).click();
    await results.getByRole("button", { name: /Consulter filesystem.read_text_file/ }).click();
    await results.locator("pre").waitFor();
    assert.equal(await results.getByRole("alert").count(), 0);
  } finally { await ctx.close(); }
});


test("fermer une mission invalide sa liste et sa lecture encore en attente", async () => {
  for (const stage of ["list", "read"]) {
    const { ctx, page } = await harness.newPage();
    let release;
    let arrived;
    const held = new Promise((resolve) => { release = resolve; });
    const pending = new Promise((resolve) => { arrived = resolve; });
    try {
      let results;
      if (stage === "read") results = await openResults(page);
      await page.route(stage === "list" ? `**/api/agentic/runs/${seed.run.id}/results` : "**/api/agentic/runs/*/results/*?*", async (route) => {
        const response = await route.fetch(); arrived(); await held;
        await route.fulfill({ response });
      });
      if (stage === "list") {
        await goTo(page, "Runs agentiques");
        await page.getByText("Retrouver la preuve centrale", { exact: true }).click();
      } else await results.getByRole("button", { name: "Rechercher le passage" }).click();
      await pending;
      await page.getByText("Retrouver la preuve centrale", { exact: true }).click();
      await page.getByRole("region", { name: "Résultats conservés" }).waitFor({ state: "detached" });
      release(); await page.waitForLoadState("networkidle");
      assert.equal(await page.getByRole("region", { name: "Résultats conservés" }).count(), 0);
    } finally { release(); await ctx.close(); }
  }
});
