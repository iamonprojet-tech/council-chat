import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 8873 }); }, { timeout: 180_000 });
after(async () => { if (harness) await harness.close(); });
const state = (phase, account = null) => ({ ok: true, phase, account, machine: "Serveur Boby", model: "gpt-6-astra", effort: "high", connection_generation: "generation-1" });
const fulfill = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

test("Mes IA : device login, annulation, expiration, vraie action de test individuelle", async () => {
  let connection = state("idle");
  let starts = 0;
  let tests = 0;
  let testAll = 0;
  const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
    await page.route("**/api/connectors/codex/connection", (r) => fulfill(r, connection));
    await page.route("**/api/connectors/codex/connection/start", (r) => {
      starts++;
      connection = { ...state("pending"), userCode: "ABCD-1234", verificationUrl: "https://auth.openai.com/codex/device", expiresAt: new Date(Date.now() + 480000).toISOString() };
      return fulfill(r, connection);
    });
    await page.route("**/api/connectors/codex/connection/cancel", (r) => { connection = state("cancelled"); return fulfill(r, connection); });
    await page.route("**/api/connectors/test", (r) => { testAll++; return fulfill(r, { connectors: [] }); });
    await page.route("**/api/connectors/codex/health", (r) => {
      tests++;
      return fulfill(r, { id: "codex", health: { ok: true, inference_tested: true, tested_at: new Date().toISOString() } });
    });
  } });
  try {
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    const card = page.getByRole("region", { name: "Mes IA" });
    await card.getByText("Connexion requise", { exact: true }).waitFor();
    assert.equal(tests, 0); assert.equal(testAll, 0);
    await card.getByRole("button", { name: "Connecter Codex", exact: true }).click();
    await card.getByText("ABCD-1234", { exact: true }).waitFor();
    assert.equal(await card.getByRole("link").getAttribute("href"), "https://auth.openai.com/codex/device");
    await card.getByRole("button", { name: "Annuler la connexion" }).click();
    await card.getByText("Connexion annulée", { exact: true }).waitFor();
    assert.equal(await card.getByText("ABCD-1234", { exact: true }).count(), 0);
    await card.getByRole("button", { name: "Connecter Codex", exact: true }).click();
    connection = state("expired");
    await card.getByText("Code expiré — relancez la connexion", { exact: true }).waitFor();
    connection = state("connected", { type: "chatgpt", email: "boby@example.test", plan: "pro" });
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByText("Compte connecté", { exact: true }).waitFor();
    await card.getByText("Réponse non vérifiée dans ce parcours.", { exact: true }).waitFor();
    assert.equal(starts, 2); assert.equal(tests, 0); assert.equal(testAll, 0);
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText(/Réponse vérifiée/).waitFor();
    assert.equal(tests, 1); assert.equal(testAll, 0);
    connection = state("connected", { type: "chatgpt", email: "autre@example.test", plan: "pro" });
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByText("Réponse non vérifiée dans ce parcours.", { exact: true }).waitFor();
    assert.equal(await card.getByText(/Réponse vérifiée/).count(), 0);
    await card.getByRole("button", { name: "Reconnecter Codex", exact: true }).click();
    await card.getByText("ABCD-1234", { exact: true }).waitFor();
    await card.getByRole("button", { name: "Annuler la connexion" }).click();
    connection = state("connected", { type: "chatgpt", email: "autre@example.test", plan: "pro" });
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByText("Compte connecté", { exact: true }).waitFor();
    connection = state("connected", { type: "chatgpt", email: "troisieme@example.test", plan: "pro" });
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("Compte modifié : relancez le test pour ce compte.", { exact: true }).waitFor();
    assert.equal(await card.getByText(/Réponse vérifiée/).count(), 0);
  } finally { await ctx.close(); }
});

test("une erreur HTTP résolue n'annonce jamais une connexion réussie", async () => {
  const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
    await page.route("**/api/connectors/codex/connection", (r) => fulfill(r, { ok: false, error: "CLI indisponible sur le serveur" }, 503));
  } });
  try {
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    const card = page.getByRole("region", { name: "Mes IA" });
    await card.getByRole("alert").waitFor();
    assert.match(await card.innerText(), /CLI indisponible sur le serveur/);
    assert.equal(await card.getByRole("button", { name: "Connecter Codex", exact: true }).isDisabled(), true);
    assert.equal(await card.getByText("Compte connecté", { exact: true }).count(), 0);
  } finally { await ctx.close(); }
});

test("pannes réseau et preuve non attribuable restent explicites et permettent une nouvelle tentative", async () => {
  let accountMode = "network";
  let probeMode = "network";
  const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
    await page.route("**/api/connectors/codex/connection", (r) => accountMode === "network" ? r.abort("failed")
      : fulfill(r, accountMode === "unavailable" ? { ok: false } : state("connected", { type: "chatgpt", email: "boby@example.test" })));
    await page.route("**/api/connectors/codex/health", (r) => {
      if (probeMode === "network") return r.abort("failed");
      if (probeMode === "unattributed") accountMode = "unavailable";
      return fulfill(r, { id: "codex", health: { ok: false, inference_tested: false, detail: "Réponse du fournisseur absente" } });
    });
  } });
  try {
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    const card = page.getByRole("region", { name: "Mes IA" });
    await card.getByText("Le serveur ne répond pas. Actualisez pour retrouver la connexion.", { exact: true }).waitFor();
    accountMode = "connected";
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("Test de réponse interrompu. Vous pouvez le relancer.", { exact: true }).waitFor();
    probeMode = "failure";
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("Réponse du fournisseur absente", { exact: true }).waitFor();
    probeMode = "unattributed";
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("La réponse ne peut pas être attribuée à un compte vérifié. Actualisez la connexion.", { exact: true }).waitFor();
    assert.equal(await card.getByText(/Réponse vérifiée/).count(), 0);
  } finally { await ctx.close(); }
});

test("type de facturation, réponse sans date et état incomplet restent honnêtes", async () => {
  let connection = { ok: false };
  let health = {};
  const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
    await page.route("**/api/connectors/codex/connection", (r) => fulfill(r, connection));
    await page.route("**/api/connectors/codex/health", (r) => fulfill(r, { id: "codex", health }));
  } });
  try {
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    const card = page.getByRole("region", { name: "Mes IA" });
    await card.getByText("État de connexion indisponible.", { exact: true }).waitFor();
    for (const [type, label] of [["apiKey", "Clé API — facturation API"], ["amazonBedrock", "Amazon Bedrock — facturation fournisseur"]]) {
      connection = state("connected", { type });
      await card.getByRole("button", { name: "Actualiser la connexion" }).click();
      await card.getByText(`Compte serveur · ${label}`, { exact: true }).waitFor();
    }
    connection = state("connected", { type: "chatgpt" });
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    for (const incomplete of [undefined, {}, { ok: true, inference_tested: false }]) {
      health = incomplete;
      await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
      await card.getByText("Le test n'a pas confirmé de réponse.", { exact: true }).waitFor();
    }
    health = { ok: true, inference_tested: true };
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("Réponse vérifiée. Ce résultat décrit ce test.", { exact: true }).waitFor();
  } finally { await ctx.close(); }
});

test("fermer les réglages pendant une lecture ou une réponse ignore leur résultat tardif", async () => {
  for (const duringProbe of [false, true]) {
    let hold = !duringProbe;
    let release;
    let arrived;
    const blocked = new Promise((resolve) => { arrived = resolve; });
    const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
      await page.route("**/api/connectors/codex/connection", async (r) => {
        if (hold) { await new Promise((resolve) => { release = resolve; arrived(); }); }
        return fulfill(r, state("connected", { type: "chatgpt", email: "late@example.test" }));
      });
      await page.route("**/api/connectors/codex/health", (r) => {
        hold = true;
        return fulfill(r, { id: "codex", health: { ok: true, inference_tested: true } });
      });
    } });
    try {
      await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
      if (duringProbe) await page.getByRole("button", { name: "Tester une réponse Codex", exact: true }).click();
      await blocked;
      await page.getByRole("button", { name: "Discussions", exact: true }).first().click();
      await page.getByRole("region", { name: "Mes IA" }).waitFor({ state: "detached" });
      const response = page.waitForResponse("**/api/connectors/codex/connection");
      release();
      await (await response).finished();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.getByText(/Réponse vérifiée/).count(), 0);
    } finally { release?.(); await ctx.close(); }
  }
});


test("une reconnexion au même compte invalide la preuve, y compris pendant le test", async () => {
  let connection = state("connected", { type: "chatgpt", email: "same@example.test", plan: "pro" });
  let rotateDuringProbe = false;
  const { ctx, page } = await harness.newPage({ beforeGoto: async (page) => {
    await page.route("**/api/connectors/codex/connection", (r) => fulfill(r, connection));
    await page.route("**/api/connectors/codex/health", (r) => {
      if (rotateDuringProbe) connection = { ...connection, connection_generation: "generation-3" };
      return fulfill(r, { id: "codex", health: { ok: true, inference_tested: true } });
    });
  } });
  try {
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    const card = page.getByRole("region", { name: "Mes IA" });
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText(/Réponse vérifiée/).waitFor();
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByText(/Réponse vérifiée/).waitFor();
    connection = { ...connection, connection_generation: "generation-2" };
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByText("Réponse non vérifiée dans ce parcours.", { exact: true }).waitFor();
    rotateDuringProbe = true;
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("Compte modifié : relancez le test pour ce compte.", { exact: true }).waitFor();
    assert.equal(await card.getByText(/Réponse vérifiée/).count(), 0);
    delete connection.connection_generation;
    rotateDuringProbe = false;
    await card.getByRole("button", { name: "Actualiser la connexion" }).click();
    await card.getByRole("button", { name: "Tester une réponse Codex" }).click();
    await card.getByText("La réponse ne peut pas être attribuée à un compte vérifié. Actualisez la connexion.", { exact: true }).waitFor();
  } finally { await ctx.close(); }
});
