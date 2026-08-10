// Harnais e2e : démarre une instance boby ISOLÉE et pilote un navigateur.
//
// Audit UI 2026-08-10, P4 #28. Chaque défaut corrigé dans cette campagne était
// invisible aux tests unitaires : ils portaient sur des routes absentes, des
// boutons non câblés, un focus perdu, des boîtes mal calculées. Il fallait un
// harnais qui charge la vraie page.
//
// Isolation stricte : base SQLite jetable, port dédié, workspace éditeur à
// part. Ne touche JAMAIS data/council.sqlite ni le service de production.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const REPO = resolve(import.meta.dirname, "../..");

/** Jeton d'auth de l'installation (le même backend Keychain que le serveur). */
function readAuthToken() {
  const p = join(process.env.HOME ?? "/root", ".config/council-chat/secrets.json");
  return JSON.parse(readFileSync(p, "utf8"))["council-chat:auth-token"];
}

async function waitForHealth(baseUrl, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.status === 200) return;
    } catch {
      /* pas encore écouté */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`serveur e2e injoignable après ${timeoutMs} ms`);
}

/**
 * Démarre le serveur + le navigateur. Renvoie de quoi ouvrir des pages déjà
 * authentifiées, et un `close()` qui range tout.
 */
export async function startHarness({ port = 8791 } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "boby-e2e-"));
  const baseUrl = `http://127.0.0.1:${port}`;

  // Refuse de démarrer si le port répond déjà : sinon le harnais s'attache à un
  // serveur résiduel d'un run précédent, le déclare sain, puis toute la
  // campagne tombe en ERR_CONNECTION_REFUSED quand ce résidu est tué.
  try {
    const probe = await fetch(`${baseUrl}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (probe.status) {
      throw new Error(
        `port ${port} déjà occupé par un autre serveur — arrête-le avant de lancer les e2e ` +
          `(ss -ltnp | grep ${port})`,
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("port ")) throw err;
    /* connexion refusée = port libre, c'est ce qu'on veut */
  }

  const server = spawn("node", ["src/server/index.ts"], {
    cwd: REPO,
    env: {
      ...process.env,
      NODE_ENV: "development",
      COUNCIL_PORT: String(port),
      BOBY_DB_PATH: join(scratch, "e2e.sqlite"),
      BOBY_EDITOR_ROOT: join(scratch, "editor-workspace"),
      // L'indexation mémoire au boot ajoute ~4 s pour rien ici.
      BOBY_MEMORY_V2_BOOT_INDEX: "0",
      // loadEnvFile() lit le .env prod (COUNCIL_COOKIE_SECURE=true). Sur
      // http://127.0.0.1 le cookie Secure peut être refusé par le navigateur
      // → login 200 puis session absente, e2e bloqué sur .bclaude__top.
      COUNCIL_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  server.stdout.on("data", (d) => logs.push(String(d)));
  server.stderr.on("data", (d) => logs.push(String(d)));

  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    server.kill("SIGKILL");
    throw new Error(`${err.message}\n--- logs serveur ---\n${logs.join("").slice(-3000)}`);
  }

  // UNE seule authentification pour toute la campagne : le serveur verrouille
  // après quelques tentatives rapprochées (protection anti-bruteforce), et se
  // reconnecter à chaque test faisait tomber les derniers sur l'écran de login.
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: readAuthToken() }),
  });
  if (loginRes.status !== 200) {
    server.kill("SIGKILL");
    throw new Error(`login e2e refusé (HTTP ${loginRes.status})`);
  }
  const setCookie = loginRes.headers.get("set-cookie") ?? "";
  const sessionValue = /hermes_session=([^;]+)/.exec(setCookie)?.[1];
  if (!sessionValue) {
    server.kill("SIGKILL");
    throw new Error(`cookie de session absent de la réponse de login : ${setCookie}`);
  }

  const browser = await chromium.launch();

  /** Ouvre une page déjà authentifiée (cookie de session réinjecté). */
  async function newPage({ width = 1440, height = 900 } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.addCookies([
      { name: "hermes_session", value: sessionValue, url: baseUrl, httpOnly: true, sameSite: "Lax" },
    ]);
    const page = await ctx.newPage();
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    // `networkidle` ne dit rien du montage React : sans cette attente, les
    // tests qui mesurent le header couraient contre une page encore vide.
    await page.waitForSelector(".bclaude__top", { timeout: 30_000 });
    return { ctx, page };
  }

  return {
    baseUrl,
    newPage,
    serverLogs: () => logs.join(""),
    async close() {
      await browser.close().catch(() => {});
      server.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 400));
      server.kill("SIGKILL");
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
