// Connexion automatique de « boby sur ce Mac », de bout en bout : la vraie app Electron
// (Playwright `_electron`) lance elle-même un serveur boby de labo jetable (HOME, données et
// coffre de jetons dans un dossier temporaire, port 8787) et doit arriver connectée, sans saisie.
// Contre-épreuve : un serveur déjà lancé (harnais de labo) n'est pas celui de l'app, donc l'écran
// de connexion reste. Jamais myboby.org ni la base de prod.
//
// Lancer : npm --prefix desktop run e2e (macOS, binaire Electron installé, dist/web compilé).

import { strict as assert } from "node:assert";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { _electron as electron } from "playwright";

import { startHarness } from "../../tests/e2e/harness.mjs";

const DESKTOP = resolve(import.meta.dirname, "..");
const ELECTRON = join(DESKTOP, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const ORIGIN = "http://127.0.0.1:8787";
const SHOTS = process.env.BOBY_SHOTS_DIR;

let app;
let harness;
let scratch;

async function launch({ ownServer }) {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "boby-connexion-")));
  const userData = join(scratch, "userData");
  const home = join(scratch, "home");
  mkdirSync(userData, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(userData, "target.json"), JSON.stringify({ target: "local" }));
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ shortcut: "Control+Alt+Shift+F19", notifications: false }));
  const keychain = join(scratch, "coffre.json");
  let appRoot = DESKTOP;
  if (!ownServer) {
    // Copie sans serveur à côté : l'app ne peut rien démarrer d'autre que le labo déjà en route.
    appRoot = join(scratch, "app");
    for (const d of ["dist", "pages", "assets"]) cpSync(join(DESKTOP, d), join(appRoot, d), { recursive: true });
    cpSync(join(DESKTOP, "package.json"), join(appRoot, "package.json"));
  }
  app = await electron.launch({
    executablePath: ELECTRON,
    args: [appRoot, `--user-data-dir=${userData}`, "--use-mock-keychain"],
    env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: "/tmp", SHELL: "/usr/bin/false", BOBY_KEYCHAIN_FILE: keychain },
    timeout: 20_000,
  });
  return { userData, keychain };
}

const mainPage = async () => {
  const end = Date.now() + 120_000;
  for (;;) {
    const p = app.windows().find((w) => w.url().startsWith(`${ORIGIN}/`));
    if (p) return p;
    assert.ok(Date.now() < end, "fenêtre boby sur l'origine locale");
    await new Promise((r) => setTimeout(r, 200));
  }
};

const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name) });
};

afterEach(async () => {
  await app?.close().catch(() => {});
  await harness?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  app = harness = scratch = undefined;
});
after(() => {});

describe("app Mac : connexion automatique à boby sur ce Mac", { concurrency: 1 }, () => {
  it("avant : serveur déjà lancé (pas celui de l'app), l'écran de connexion reste", { timeout: 180_000 }, async () => {
    harness = await startHarness({ port: 8787, fixtureConnector: true });
    await launch({ ownServer: false });
    const main = await mainPage();
    await main.locator('input[type="password"], input[name="token"], .login-cl').first().waitFor({ timeout: 30_000 });
    await shot(main, "avant-ecran-de-connexion.png");
    assert.equal(await main.locator(".bclaude__top").count(), 0);
  });

  it("après : serveur lancé par l'app, session ouverte sans saisie, jeton nulle part", { timeout: 240_000 }, async () => {
    const { userData, keychain } = await launch({ ownServer: true });
    const main = await mainPage();
    await main.locator(".bclaude__top, .v2-side__top").first().waitFor({ timeout: 90_000 });
    assert.equal(await main.locator('.login-cl, input[type="password"]').count(), 0, "aucun écran de connexion");
    await shot(main, "apres-boby-connecte.png");

    const token = JSON.parse(readFileSync(keychain, "utf8"))["council-chat:auth-token"];
    assert.ok(token && token.length > 20, "jeton créé par le serveur de labo");
    // Le jeton n'est ni dans l'URL, ni dans la page, ni dans le journal du serveur.
    assert.ok(!main.url().includes(token));
    assert.ok(!(await main.content()).includes(token));
    assert.ok(!readFileSync(join(userData, "logs", "serveur.log"), "utf8").includes(token));
    // Cookie de session : posé pour 127.0.0.1 seulement.
    const cookies = await app.evaluate(({ session }) => session.defaultSession.cookies.get({ name: "hermes_session" }));
    assert.deepEqual(cookies.map((c) => c.domain), ["127.0.0.1"]);
    assert.equal(cookies[0].httpOnly, true);
  });

  it("session expirée : rouverte sans rien demander ; jeton proche de 30 jours : renouvelé par l'app", { timeout: 300_000 }, async () => {
    const { userData, keychain } = await launch({ ownServer: true });
    const main = await mainPage();
    await main.locator(".bclaude__top, .v2-side__top").first().waitFor({ timeout: 90_000 });
    const read = () => JSON.parse(readFileSync(keychain, "utf8"));
    const t0 = read()["council-chat:auth-token"];
    const focus = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.emit("focus")));
    const until = async (fn, what, ms = 60_000) => {
      const end = Date.now() + ms;
      while (!(await fn())) {
        assert.ok(Date.now() < end, `délai dépassé : ${what}`);
        await focus();
        await new Promise((r) => setTimeout(r, 2000));
      }
    };
    const signedIn = () => app.evaluate(async ({ session }) => (await (await session.defaultSession.fetch("http://127.0.0.1:8787/api/auth/whoami", { credentials: "include" })).json()).authenticated);

    // Session perdue (cookie effacé, comme à l'expiration des 12 h).
    await app.evaluate(({ session }) => session.defaultSession.clearStorageData({ storages: ["cookies"] }));
    assert.equal(await signedIn(), false);
    await until(signedIn, "session rouverte");
    await (await mainPage()).locator(".bclaude__top, .v2-side__top").first().waitFor({ timeout: 30_000 });
    assert.equal(await (await mainPage()).locator('.login-cl, input[type="password"]').count(), 0);
    await shot(await mainPage(), "session-rouverte.png");

    // Jeton âgé de 25 jours : l'app le fait tourner elle-même.
    writeFileSync(keychain, JSON.stringify({ ...read(), "council-chat:auth-token-created-at": new Date(Date.now() - 25 * 86_400_000).toISOString() }));
    await until(() => read()["council-chat:auth-token"] !== t0, "jeton renouvelé");
    const t1 = read()["council-chat:auth-token"];
    assert.notEqual(t1, t0);
    assert.ok(Date.now() - Date.parse(read()["council-chat:auth-token-created-at"]) < 60_000, "date de création remise à zéro");
    assert.equal(await signedIn(), true);
    // Nouvelle ouverture avec le nouveau jeton, sans saisie.
    await app.evaluate(({ session }) => session.defaultSession.clearStorageData({ storages: ["cookies"] }));
    await until(signedIn, "session rouverte avec le nouveau jeton");
    for (const t of [t0, t1]) assert.ok(!readFileSync(join(userData, "logs", "serveur.log"), "utf8").includes(t));
  });

  it("saisie unique du jeton (en ligne) : fenêtre de l'app, jeton refusé puis accepté, chiffré sur disque", { timeout: 240_000 }, async () => {
    const { userData, keychain } = await launch({ ownServer: true });
    const main = await mainPage();
    await main.locator(".bclaude__top, .v2-side__top").first().waitFor({ timeout: 90_000 });
    const token = JSON.parse(readFileSync(keychain, "utf8"))["council-chat:auth-token"];
    await app.evaluate(({ session }) => session.defaultSession.clearStorageData({ storages: ["cookies"] }));
    // Fenêtre de saisie ouverte par le menu de l'app (même page, même préchargement).
    const [win] = await Promise.all([
      app.waitForEvent("window"),
      app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === "Saisir le jeton d'accès…").click()),
    ]);
    await win.locator("#t").waitFor();
    await win.locator("#t").fill("pas-le-bon-jeton");
    await win.locator("#go").click();
    await win.locator("#err").waitFor({ state: "visible", timeout: 15_000 });
    await shot(win, "saisie-unique-refus.png");
    assert.equal(await win.locator("#t").inputValue(), "", "champ vidé après envoi");
    await win.locator("#t").fill(token);
    await win.locator("#go").click();
    const end = Date.now() + 30_000;
    while (!(await app.evaluate(async ({ session }) => (await (await session.defaultSession.fetch("http://127.0.0.1:8787/api/auth/whoami", { credentials: "include" })).json()).authenticated))) {
      assert.ok(Date.now() < end, "session ouverte par la saisie");
      await new Promise((r) => setTimeout(r, 500));
    }
    const { readdirSync } = await import("node:fs");
    const saved = readFileSync(join(userData, "jeton-127.0.0.1.bin"));
    assert.ok(!saved.includes(Buffer.from(token)), "jeton chiffré, pas en clair");
    assert.ok(readdirSync(userData).includes("jeton-127.0.0.1.bin"));
  });

  it("déconnexion volontaire : l'app ne rouvre pas la session toute seule", { timeout: 240_000 }, async () => {
    await launch({ ownServer: true });
    const main = await mainPage();
    await main.locator(".bclaude__top, .v2-side__top").first().waitFor({ timeout: 90_000 });
    const r = await main.evaluate(async () => (await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" })).status);
    assert.equal(r, 200);
    for (let i = 0; i < 4; i++) {
      await new Promise((res) => setTimeout(res, 3000));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.emit("focus")));
    }
    const signedIn = await app.evaluate(async ({ session }) => (await (await session.defaultSession.fetch("http://127.0.0.1:8787/api/auth/whoami", { credentials: "include" })).json()).authenticated);
    assert.equal(signedIn, false);
  });
});
