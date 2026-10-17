// Serveur réel isolé ; seul le fournisseur est une fixture locale qui lit son prompt.
import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startHarness } from "./harness.mjs";

let harness;
const uiBuildCache = {};
beforeEach(async () => { harness = await startHarness({ port: 9103, fixtureConnector: true, uiBuildCache }); }, { timeout: 120_000 });
afterEach(async () => { await harness?.close(); });
const box = (page) => page.locator(".bclaude__dock textarea").first();
const document = { name: "facture.txt", mimeType: "text/plain", buffer: Buffer.from("Total facture : 731 euros") };
async function open() {
  const opened = await harness.newPage();
  const featureStatuses = await opened.page.evaluate(async () => {
    const statuses = [];
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) statuses.push((await fetch("/api/settings/features", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
    })).status);
    return statuses;
  });
  assert.deepEqual(featureStatuses, [200, 200], "initialisation des fonctions v3");
  await opened.page.reload({ waitUntil: "networkidle" });
  await opened.page.waitForFunction(() => document.documentElement.classList.contains("v3"));
  await opened.page.keyboard.press("ControlOrMeta+Shift+Enter");
  await box(opened.page).waitFor();
  return opened;
}
async function captures(page) {
  if (!process.env.AUDIT_CAPTURE_DIR) return;
  mkdirSync(process.env.AUDIT_CAPTURE_DIR, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(350); // fin de la transition du menu au changement de largeur
    for (const theme of ["light", "dark"]) {
      if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
        await page.getByRole("button", { name: /Passer en thème/ }).click();
      }
      await page.screenshot({ animations: "disabled", path: join(process.env.AUDIT_CAPTURE_DIR, `${process.env.AUDIT_STAGE ?? "apres"}-${theme}-${width}x${height}.png`) });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test("L33 : première question + fichier + Entrée, un seul message et une seule discussion", async () => {
  const { ctx, page } = await open();
  try {
    let creations = 0;
    page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/conversations") creations++; });
    await box(page).fill("E2E_ATTACHMENT_PROBE Quel est le montant de la facture ?");
    if (process.env.AUDIT_STAGE === "avant") await captures(page);
    assert.equal(await page.getByRole("button", { name: "Joindre un document depuis cet ordinateur" }).count(), 1);
    await page.locator("input[type=file]").setInputFiles(document);
    await page.getByRole("button", { name: "Retirer facture.txt" }).waitFor();
    assert.equal(creations, 0, "le choix local ne crée aucune discussion");
    if (process.env.AUDIT_STAGE !== "avant") await captures(page);
    await box(page).press("Enter");
    await page.getByText("Montant lu dans le document : 731 euros.", { exact: true }).waitFor();
    assert.equal(creations, 1);
    const data = await page.evaluate(async () => {
      const { conversations } = await (await fetch("/api/conversations")).json();
      return Promise.all(conversations.map(async (c) => (await (await fetch(`/api/conversations/${c.id}`)).json())));
    });
    const populated = data.filter((c) => c.messages.some((m) => m.content.startsWith("E2E_ATTACHMENT_PROBE")));
    assert.equal(populated.length, 1);
    assert.equal(populated[0].messages.filter((m) => m.role === "user").length, 1, "aucun premier message artificiel");
  } finally { await ctx.close(); }
});
test("L33 : création 500, puis dépôt 415, garde le texte et le fichier ; réessai sans seconde discussion", async () => {
  const { ctx, page } = await open();
  try {
    await box(page).fill("E2E_ATTACHMENT_PROBE Relire ma facture");
    await page.locator("input[type=file]").setInputFiles(document);
    await page.route("**/api/conversations", (route) => route.request().method() === "POST" ? route.fulfill({ status: 500, json: {} }) : route.continue());
    await box(page).press("Enter");
    await page.getByText("Impossible de créer une nouvelle conversation.").first().waitFor();
    assert.equal(await box(page).inputValue(), "E2E_ATTACHMENT_PROBE Relire ma facture");
    await page.getByRole("button", { name: "Retirer facture.txt" }).waitFor();
    await page.unroute("**/api/conversations");
    let creations = 0;
    page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/conversations") creations++; });
    await page.route("**/api/conversations/*/files", (route) => route.request().method() === "POST" ? route.fulfill({ status: 415, json: { code: "FILE_TYPE_REFUSED" } }) : route.continue());
    await box(page).press("Enter");
    await page.getByText(/ce type de fichier n'est pas accepté/).first().waitFor();
    assert.equal(await box(page).inputValue(), "E2E_ATTACHMENT_PROBE Relire ma facture");
    assert.equal(await page.getByText("Document absent du prompt fournisseur.").count(), 0);
    await page.getByRole("button", { name: "Retirer facture.txt" }).waitFor();
    await page.unroute("**/api/conversations/*/files");
    await box(page).press("Enter");
    await page.getByText("Montant lu dans le document : 731 euros.", { exact: true }).waitFor();
    assert.equal(creations, 1);
  } finally { await ctx.close(); }
});
test("L33 : dépôt partiel, retrait local et réessai ne dupliquent ni fichier ni demande", async () => {
  const { ctx, page } = await open();
  try {
    await box(page).fill("E2E_ATTACHMENT_PROBE Lire la facture jointe");
    await page.locator("input[type=file]").setInputFiles([document, { ...document, name: "refuse.txt" }]);
    let uploads = 0;
    await page.route("**/api/conversations/*/files", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      uploads++;
      return route.request().headers()["x-file-name"] === "refuse.txt"
        ? route.fulfill({ status: 500, json: {} }) : route.continue();
    });
    await box(page).press("Enter");
    await page.getByText(/refuse.txt.*n'a pas pu être ajouté/).first().waitFor();
    await page.getByRole("button", { name: "Retirer refuse.txt" }).click();
    await box(page).press("Enter");
    await page.getByText("Montant lu dans le document : 731 euros.", { exact: true }).waitFor();
    assert.equal(uploads, 2, "le fichier déjà déposé n'est pas téléversé une seconde fois");
    assert.equal(await page.getByText("Document absent du prompt fournisseur.").count(), 0);
  } finally { await ctx.close(); }
});
test("L33 : changement de discussion pendant le dépôt, aucun envoi tardif et brouillon retrouvé", { timeout: 45_000 }, async () => {
  const { ctx, page } = await open();
  let release;
  try {
    await page.evaluate(async () => { await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Autre discussion", mode: "direct" }) }); });
    await box(page).fill("E2E_ATTACHMENT_PROBE Demande suspendue");
    await page.locator("input[type=file]").setInputFiles(document);
    const pending = new Promise((r) => { release = r; });
    let target;
    let uploads = 0;
    const uploading = page.waitForRequest((r) => r.method() === "POST" && /\/api\/conversations\/[^/]+\/files$/.test(new URL(r.url()).pathname));
    await page.route("**/api/conversations/*/files", async (route) => {
      if (route.request().method() === "POST") { uploads++; target = new URL(route.request().url()).pathname.split("/")[3]; await pending; }
      await route.continue();
    });
    await box(page).press("Enter");
    await uploading;
    assert.equal(await page.getByRole("button", { name: "Retirer facture.txt" }).isDisabled(), true, "aucun retrait trompeur pendant le dépôt");
    await box(page).fill("Tentative pendant le dépôt");
    await box(page).press("Enter");
    await box(page).fill("Brouillon modifié avant navigation");
    await page.locator(".bclaude__side").getByText("Autre discussion", { exact: true }).click();
    release();
    await page.getByText(/Demande non envoyée : la discussion ou les réglages ont changé/).first().waitFor();
    assert.equal(uploads, 1, "Entrée pendant le dépôt ne lance pas un second envoi");
    const recorded = await page.evaluate(async (id) => (await fetch(`/api/conversations/${id}`)).json(), target);
    assert.equal(recorded.messages.length, 0, "aucun message enregistré après le changement de discussion");
    assert.equal(await page.getByText("Montant lu dans le document : 731 euros.").count(), 0);
    await page.locator(".bclaude__side").getByText("E2E_ATTACHMENT_PROBE Demande suspendue", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".bclaude__dock textarea")?.value === "Brouillon modifié avant navigation");
    await page.getByRole("button", { name: "Retirer facture.txt" }).waitFor();
  } finally { release?.(); await ctx.close(); }
});
test("L33 : refus de dépôt tardif conserve le nouveau texte saisi", async () => {
  const { ctx, page } = await open();
  let release;
  try {
    await box(page).fill("E2E_ATTACHMENT_PROBE Première demande");
    await page.locator("input[type=file]").setInputFiles(document);
    const pending = new Promise((r) => { release = r; });
    const uploading = page.waitForRequest((r) => r.method() === "POST" && /\/api\/conversations\/[^/]+\/files$/.test(new URL(r.url()).pathname));
    await page.route("**/api/conversations/*/files", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await pending;
      await route.fulfill({ status: 415, json: { code: "FILE_TYPE_REFUSED" } });
    });
    await box(page).press("Enter");
    await uploading;
    await box(page).fill("Nouveau brouillon à conserver");
    release();
    await page.getByText(/ce type de fichier n'est pas accepté/).first().waitFor();
    assert.equal(await box(page).inputValue(), "Nouveau brouillon à conserver");
  } finally { release?.(); await ctx.close(); }
});
test("L33 : une première demande sans fichier part aussi, une seule fois", async () => {
  const { ctx, page } = await open();
  try {
    await box(page).fill("Première demande sans document");
    await box(page).press("Enter");
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
    const messages = await page.evaluate(async () => {
      const { conversations } = await (await fetch("/api/conversations")).json();
      return (await (await fetch(`/api/conversations/${conversations[0].id}`)).json()).messages;
    });
    assert.equal(messages.filter((m) => m.role === "user").length, 1);
  } finally { await ctx.close(); }
});
test("L33 : Accueil v2 envoie une nouvelle demande sans fichier", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.evaluate(async () => {
      for (const [key, value] of [["ui.v2.enabled", true], ["ui.v3.enabled", false]]) await fetch("/api/settings/features", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value }),
      });
    });
    await page.reload({ waitUntil: "networkidle" });
    const ask = page.getByRole("textbox", { name: "Nouvelle demande", exact: true });
    await ask.fill("Demande sans fichier depuis Accueil v2");
    await ask.press("Enter");
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
  } finally { await ctx.close(); }
});

test("train : une réconciliation tardive pendant deux dépôts ne retire aucun document du message", async () => {
  const { ctx, page } = await open();
  try {
    let sent;
    page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === "send") sent = message;
    }));
    await page.reload({ waitUntil: "networkidle" });
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    let releaseRead, releaseSecond, secondStarted;
    const staleRead = new Promise((resolve) => { releaseRead = resolve; });
    const second = new Promise((resolve) => { releaseSecond = resolve; });
    const started = new Promise((resolve) => { secondStarted = resolve; });
    const uploaded = [];
    await page.route("**/api/conversations/*/files", async (route) => {
      if (route.request().method() === "GET") {
        await staleRead;
        return route.fulfill({ status: 200, json: { files: [] } });
      }
      if (uploaded.length === 1) { secondStarted(); await second; }
      const response = await route.fetch();
      uploaded.push((await response.json()).file.id);
      await route.fulfill({ response });
    });
    await box(page).fill("E2E_ATTACHMENT_PROBE Lire les deux documents");
    await page.locator("input[type=file]").setInputFiles([document, { name: "annexe.txt", mimeType: "text/plain", buffer: Buffer.from("Annexe de la facture") }]);
    await box(page).press("Enter");
    await started;
    await page.getByRole("button", { name: "Retirer facture.txt", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Retirer facture.txt", exact: true }).isDisabled(), true, "le fichier déjà déposé reste verrouillé pendant le second dépôt");
    releaseRead();
    await page.getByRole("button", { name: "Retirer facture.txt", exact: true }).waitFor({ state: "detached" });
    releaseSecond();
    await page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/files"));
    await page.getByText("E2E_ATTACHMENT_PROBE Lire les deux documents", { exact: true }).first().waitFor();
    assert.deepEqual(sent.fileIds, uploaded, "les deux IDs calculés sont transmis malgré le remplacement du store");
    await page.unroute("**/api/conversations/*/files");
    const files = (await (await page.request.get(`${harness.baseUrl}/api/conversations/${sent.conversationId}/files`)).json()).files;
    assert.equal(files.length, 2);
    assert.ok(files[0].message_id);
    assert.equal(files[0].message_id, files[1].message_id);
  } finally { await ctx.close(); }
});
