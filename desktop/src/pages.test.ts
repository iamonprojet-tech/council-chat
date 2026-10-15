import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isPage, isWaitingPage, pageUrl, resolvePage } from "./pages.ts";

const DIR = "/App/boby.app/Contents/Resources/app.asar/pages";

test("pages servies : seulement dans le dossier, l'hôte et les types prévus", () => {
  assert.deepEqual(resolvePage(DIR, "boby://app/choose.html"), { file: `${DIR}/choose.html`, type: "text/html; charset=utf-8" });
  assert.deepEqual(resolvePage(DIR, "boby://app/fonts/newsreader-v26-latin_latin-ext-600.woff2?x=1")?.type, "font/woff2");
  for (const url of [
    "boby://app/../package.json",
    "boby://app/%2e%2e/%2e%2e/main.cjs",
    "boby://app/..%2fpackage.json",
    "boby://autre/choose.html",
    "boby://app/secret.json",
    "boby://app/%E0%A4%A",
    "file:///etc/passwd",
    "pas une url",
  ]) assert.equal(resolvePage(DIR, url), null, url);
});

test("IPC : seule la page attendue est reconnue", () => {
  assert.equal(pageUrl("offline.html", { etat: "injoignable" }), "boby://app/offline.html?etat=injoignable");
  assert.ok(isPage("boby://app/choose.html", "choose.html"));
  assert.ok(isPage("boby://app/quick.html?x=1", "quick.html"));
  for (const sender of ["boby://app/quick.html", "https://myboby.org/choose.html", "file:///x/pages/choose.html", "boby://autre/choose.html", ""]) {
    assert.ok(!isPage(sender, "choose.html"), sender);
  }
});

test("fenêtre en route vers boby : vierge ou démarrage du serveur local, jamais la panne", () => {
  for (const url of ["", "about:blank", pageUrl("offline.html", { etat: "demarrage", cible: "local" })]) assert.equal(isWaitingPage(url), true, url);
  for (const url of [pageUrl("offline.html", { etat: "injoignable", cible: "local" }), pageUrl("quick.html", { etat: "demarrage" }), "http://127.0.0.1:8787/", "pas une url"]) assert.equal(isWaitingPage(url), false, url);
});
