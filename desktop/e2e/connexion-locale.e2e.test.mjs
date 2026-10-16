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
});
