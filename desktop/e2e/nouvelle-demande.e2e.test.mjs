// Nouvelle demande et À valider de l'app Mac, de bout en bout : la vraie app Electron
// (Playwright `_electron`) contre un boby de labo jetable (tests/e2e/harness.mjs : base
// SQLite et coffre temporaires, fournisseur simulé), servi comme « boby sur ce Mac »
// sur 127.0.0.1:8787. Jamais myboby.org ni la base de prod.
//
// L'app est copiée dans un dossier temporaire sans serveur à côté d'elle : si le labo ne
// répondait plus, elle ne pourrait rien démarrer d'autre (« serveur introuvable »).
//
// Lancer : npm --prefix desktop run e2e (macOS, binaire Electron installé).

import { strict as assert } from "node:assert";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { _electron as electron } from "playwright";

import { startHarness } from "../../tests/e2e/harness.mjs";

const DESKTOP = resolve(import.meta.dirname, "..");
const ELECTRON = join(DESKTOP, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const ORIGIN = "http://127.0.0.1:8787";

let harness;
let app;
let scratch;
let sessionCookie;

/** Messages de Bibi enregistrés par le serveur de labo (lecture seule). */
function userMessages() {
  const db = new DatabaseSync(harness.dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT content FROM messages WHERE role = 'user'").all().map((r) => r.content);
  } finally {
    db.close();
  }
}

async function until(fn, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    assert.ok(Date.now() < end, `délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const quickPage = () => until(() => app.windows().find((p) => p.url().startsWith("boby://app/quick.html")), "fenêtre Nouvelle demande");
const mainPage = () => until(() => app.windows().find((p) => p.url().startsWith(`${ORIGIN}/`)), "fenêtre boby sur l'origine du labo", 30_000);

/** Ferme la fenêtre boby (l'app reste dans la barre des menus). */
async function closeMain() {
  await app.evaluate(({ BrowserWindow }, origin) => {
    for (const w of BrowserWindow.getAllWindows()) {
      const url = w.webContents.getURL();
      if (url.startsWith(origin) || url.startsWith("boby://app/offline.html")) w.destroy();
    }
  }, ORIGIN);
}

/** Démarrage du serveur local lent : la sonde de santé de l'app répond après `ms`. */
async function slowHealth(ms) {
  await app.evaluate((_e, delay) => {
    globalThis.__fetch ??= globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      if (String(url).endsWith("/api/health")) await new Promise((r) => setTimeout(r, delay));
      return globalThis.__fetch(url, opts);
    };
  }, ms);
}

async function reloadMain() {
  const main = await mainPage();
  await main.reload();
  await main.locator(".bclaude__top").waitFor({ timeout: 30_000 });
}

/** WebSocket de la page boby coupée et sans reconnexion possible (le reste du réseau passe). */
async function cutWs() {
  await app.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["ws://127.0.0.1:8787/*"] }, (_d, cb) => cb({ cancel: true }));
  });
  await reloadMain(); // la socket ouverte ne tombe qu'avec la page
}

/** Coupe ou rétablit l'IA simulée du labo (le serveur refuse alors tout tour). */
async function kill(killed) {
  const r = await fetch(`${ORIGIN}/api/connectors/claude/killswitch`, {
    method: "POST", headers: { cookie: sessionCookie, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ killed }),
  });
  assert.equal(r.status, 200);
}

/** Saisie dans Nouvelle demande puis Entrée ; état affiché une fois l'envoi fini. */
async function submit(text) {
  const q = await quickPage();
  await q.locator("#q").fill(text);
  await q.locator("#q").press("Enter");
  await q.waitForFunction(() => document.getElementById("sending").hidden, null, { timeout: 30_000 });
  return q.evaluate(() => ({
    state: ["ok", "err", "pending"].find((id) => document.getElementById(id) && !document.getElementById(id).hidden) ?? "idle",
    value: document.getElementById("q").value,
  }));
}

// Une session de labo par groupe : boby limite chaque session à 240 requêtes par minute, et
// chaque rechargement de la page en consomme beaucoup.
async function start() {
  harness = await startHarness({ port: 8787, fixtureConnector: true });
  const { ctx, page } = await harness.newPage();
  const cookies = await ctx.cookies();
  const on = await page.evaluate(async () => (await fetch("/api/settings/features", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
  })).json());
  assert.equal(on.ok, true, JSON.stringify(on));
  await ctx.close();

  scratch = realpathSync(mkdtempSync(join(tmpdir(), "boby-desktop-e2e-")));
  const appDir = join(scratch, "app");
  const userData = join(scratch, "userData");
  for (const d of ["dist", "pages", "assets"]) cpSync(join(DESKTOP, d), join(appDir, d), { recursive: true });
  cpSync(join(DESKTOP, "package.json"), join(appDir, "package.json"));
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "target.json"), JSON.stringify({ target: "local" }));
  // Raccourci improbable : jamais celui d'un boby installé sur ce Mac.
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ shortcut: "Control+Alt+Shift+F19", notifications: false }));

  // shortcut: le lancement par Playwright reste parfois bloqué après la connexion au débogueur
  // (environ 1 fois sur 5 sur ce Mac, cause non trouvée) : relancé, 3 essais au plus.
  for (let attempt = 1; !app; attempt++) {
    app = await electron.launch({
      executablePath: ELECTRON,
      // Trousseau simulé : sinon macOS demande l'accès à « boby Safe Storage » et l'app attend.
      args: [appDir, `--user-data-dir=${userData}`, "--use-mock-keychain"],
      env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin", TMPDIR: "/tmp", SHELL: "/usr/bin/false" },
      timeout: 20_000,
    }).catch((err) => {
      if (attempt === 3) throw err;
      return undefined;
    });
  }
  assert.equal(await app.evaluate(({ app: a }) => a.getPath("userData")), userData);
  const session = cookies.find((c) => c.name === "hermes_session");
  assert.ok(session, "cookie de session du labo");
  sessionCookie = `${session.name}=${session.value}`;
  await app.evaluate(({ session: s }, c) => s.defaultSession.cookies.set({ url: c.url, name: c.name, value: c.value, httpOnly: true }), { url: ORIGIN, name: session.name, value: session.value });
  const main = await mainPage();
  await main.reload();
  await main.locator(".bclaude__top").waitFor({ timeout: 30_000 });
}

async function stop() {
  await app?.close().catch(() => {});
  await harness?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  app = harness = scratch = undefined;
}

describe("app Mac : Nouvelle demande et À valider", { concurrency: 1 }, () => {
  before(start, { timeout: 180_000 });
  after(stop);

  it("une demande ordinaire part et le serveur l'a reçue (saisie non simulée)", async () => {
    const text = "Demande e2e 1 : résume la semaine";
    const r = await submit(text);
    assert.equal(r.state, "ok", JSON.stringify(r));
    assert.equal(r.value, "");
    assert.ok(userMessages().includes(text), "message enregistré par le serveur");
  });

  it("À valider, fenêtre fermée pendant le démarrage du serveur local : ouvert une fois boby chargé", async () => {
    await closeMain();
    await slowHealth(1000);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === "À valider").click());
    const main = await mainPage();
    await main.locator('nav[aria-label="Espaces"] button.v2-nrow--here', { hasText: "À valider" }).waitFor({ timeout: 15_000 });
  });

  it("Nouvelle demande, fenêtre fermée pendant le démarrage : envoyée une fois boby chargé", async () => {
    await closeMain();
    await slowHealth(1000);
    const text = "Demande e2e 2 : pendant le démarrage";
    const r = await submit(text);
    assert.equal(r.state, "ok", JSON.stringify(r));
    assert.ok(userMessages().includes(text));
  });

  it("WebSocket coupée : jamais « Envoyée » sans le serveur, texte gardé, puis reprise", async () => {
    await cutWs();
    const text = "Demande e2e 3 : socket coupée";
    const r = await submit(text);
    assert.notEqual(r.state, "ok", "« Envoyée » alors que le serveur n'a rien reçu");
    assert.ok(!userMessages().includes(text));
    assert.equal(r.state, "pending", JSON.stringify(r));
    assert.equal(r.value, text, "texte gardé");

    // La socket revient : la file part, et la reprise le constate.
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null));
    await until(() => userMessages().includes(text), "message reçu après reconnexion");
    const q = await quickPage();
    await q.locator("#pending button[type=submit]").click();
    await q.locator("#ok").waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await q.locator("#q").inputValue(), "");
  });

  it("une autre demande refusée pendant l'attente n'efface pas le suivi de la première", async () => {
    await cutWs();
    const first = "Demande e2e 8 : première en attente";
    assert.equal((await submit(first)).state, "pending");
    // Tour en cours dans boby (la première attend dans la file) : la seconde est refusée.
    assert.equal((await submit("Demande e2e 8 bis : seconde")).state, "err");
    const q = await quickPage();
    await q.locator("#q").fill(` ${first} `);
    assert.equal(await q.locator("#pending").isVisible(), true, "la première est toujours suivie");
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null));
    await until(() => userMessages().includes(first), "première reçue après reconnexion");
    await q.locator("#pending button[type=submit]").click();
    await q.locator("#ok").waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(userMessages().filter((m) => m === first).length, 1, "jamais renvoyée");
  });

  it("refus du serveur après l'envoi (aucune IA disponible) : « Non envoyée », pas d'attente sans fin", async () => {
    await kill(true);
    try {
      const text = "Demande e2e 6 : aucune IA disponible";
      const r = await submit(text);
      assert.deepEqual(r, { state: "err", value: text });
      const q = await quickPage();
      assert.equal(await q.locator("#err-text").textContent(), "Non envoyée : boby ne l'a pas prise. Raison dans sa fenêtre.");
      assert.ok(!userMessages().includes(text));
    } finally {
      await kill(false);
    }
  });

  it("cible ou coût à confirmer : la demande attend dans le composer de boby, rien n'est envoyé", async () => {
    const main = await mainPage();
    await main.locator("button[aria-controls][aria-expanded]").first().click();
    await main.locator(".v2-adv__mode", { hasText: "Projet" }).click();
    const text = "Demande e2e 4 : mode Projet";
    const r = await submit(text);
    assert.deepEqual(r, { state: "idle", value: "" });
    await until(async () => (await main.locator("textarea").first().inputValue()) === text, "demande posée dans le composer");
    assert.ok(!userMessages().includes(text));
  });
});

describe("app Mac : reprises après une coupure", { concurrency: 1 }, () => {
  before(start, { timeout: 180_000 });
  after(stop);

  it("page boby rechargée avant de recevoir la demande : dite perdue, puis renvoyée une seule fois", async () => {
    await cutWs();
    const text = "Demande e2e 5 : file perdue au rechargement";
    assert.equal((await submit(text)).state, "pending");
    await reloadMain(); // la file en mémoire de la page disparaît avec elle
    const q = await quickPage();
    await q.locator("#pending button[type=submit]").click();
    await q.waitForFunction(() => document.getElementById("sending").hidden, null, { timeout: 15_000 });
    assert.equal(await q.locator("#err-text").textContent(), "Non envoyée : boby a été rechargé avant de la recevoir.");
    assert.equal(await q.locator("#q").inputValue(), text, "texte gardé");

    // Socket rétablie sans recharger (le labo limite les requêtes) : Réessayer renvoie le texte.
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null));
    await q.locator("#err button[type=submit]").click();
    await q.locator("#ok").waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(userMessages().filter((m) => m === text).length, 1);
  });

  it("refus du serveur à la reconnexion, longtemps après l'envoi : Vérifier le dit", async () => {
    await cutWs();
    const text = "Demande e2e 7 : refus tardif";
    assert.equal((await submit(text)).state, "pending");
    await kill(true);
    try {
      await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null));
      const q = await quickPage();
      await q.waitForTimeout(3000); // reconnexion (1,5 s) puis refus du serveur
      await q.locator("#pending button[type=submit]").click();
      await q.waitForFunction(() => document.getElementById("sending").hidden, null, { timeout: 15_000 });
      assert.equal(await q.locator("#err-text").textContent(), "Non envoyée : boby ne l'a pas prise. Raison dans sa fenêtre.");
      assert.equal(await q.locator("#q").inputValue(), text);
      assert.ok(!userMessages().includes(text));
    } finally {
      await kill(false);
    }
  });
});
