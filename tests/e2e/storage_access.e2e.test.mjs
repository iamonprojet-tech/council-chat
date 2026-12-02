import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 19583, fixtureConnector: true }); });
after(async () => { if (harness) await harness.close(); });

test("stockage du site bloqué au démarrage : diagnostic accessible et retour à l’accueil", async t => {
  const pageErrors = [];
  let sockets = 0;
  const { ctx, page } = await harness.newPage({
    readySelector: "html",
    beforeGoto: async p => {
      p.on("pageerror", error => pageErrors.push(String(error)));
      p.on("websocket", () => { sockets++; });
      await p.addInitScript(() => {
        const original = Object.getOwnPropertyDescriptor(window, "localStorage");
        window.restoreStorageAccess = () => Object.defineProperty(window, "localStorage", original);
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          get() { throw new DOMException("Accès bloqué en recette", "SecurityError"); },
        });
      });
    },
  });
  t.after(() => ctx.close());
  const diagnostic = page.getByRole("main", { name: "Stockage du site bloqué" });
  await diagnostic.getByRole("heading", { name: "Stockage du site bloqué" }).waitFor({ timeout: 5000 });
  assert.match(await diagnostic.innerText(), /brouillons/);
  const retry = diagnostic.getByRole("button", { name: "Réessayer" });
  await retry.focus();
  await page.keyboard.press("Enter");
  await diagnostic.getByRole("status").filter({ hasText: /toujours bloqué/ }).waitFor();
  assert.equal(await page.getByRole("textbox").count(), 0);
  assert.equal(sockets, 0);
  await page.evaluate(() => window.restoreStorageAccess());
  await retry.click();
  await page.getByRole("button", { name: "Rechercher", exact: true }).waitFor();
  assert.equal(await diagnostic.isVisible(), false);
  assert.deepEqual(pageErrors, []);
});

test("stockage saturé après ouverture : la demande reste éditable puis part une seule fois après rétablissement", async t => {
  const commands = [];
  const { ctx, page } = await harness.newPage({
    beforeGoto: async p => {
      p.on("websocket", socket => socket.on("framesent", event => {
        const cmd = JSON.parse(String(event.payload));
        if (cmd.type === "send") commands.push(cmd);
      }));
    },
  });
  t.after(() => ctx.close());
  await page.waitForFunction(() => localStorage.getItem("boby.equipe") !== null);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  const input = page.locator(".bclaude__dock textarea").first();
  const send = page.getByRole("button", { name: "Envoyer", exact: true });
  await input.fill("Ouvrir une discussion témoin");
  await send.click();
  await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).first().waitFor();
  const target = commands.find(cmd => cmd.text === "Ouvrir une discussion témoin").conversationId;
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreStorageWrites = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = () => { throw new DOMException("Quota atteint en recette", "QuotaExceededError"); };
  });
  const text = "Ma demande après ouverture";
  const messages = async () => (await (await page.request.get(harness.baseUrl + "/api/conversations/" + target)).json()).messages;
  await input.fill(text);
  await send.click();
  await page.getByText(/Stockage local indisponible/).first().waitFor();
  assert.equal(await input.inputValue(), text);
  assert.equal(commands.filter(cmd => cmd.text === text).length, 0);
  assert.equal((await messages()).filter(m => m.content === text).length, 0);
  const revised = text + " et sa précision";
  await input.fill(revised);
  await page.evaluate(() => window.restoreStorageWrites());
  await send.click();
  await page.getByText(revised, { exact: true }).first().waitFor();
  assert.equal(commands.filter(cmd => cmd.text === revised).length, 1);
  assert.equal((await messages()).filter(m => m.role === "user" && m.content === revised).length, 1);
});
