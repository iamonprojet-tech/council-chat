// Harnais e2e : instance boby laboratoire + navigateur.
//
// Isolation : SQLite jetable, port dédié, coffre BOBY_KEYCHAIN_FILE, allowlist
// d'env (jamais process.env complet). Ne touche pas data/council.sqlite ni
// le service de production. Spawn : tests/e2e/lab-server.mjs (buildApp).

import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

import { labSpawnEnv } from "../../src/server/e2e_lab_env.ts";
import { mergeIstanbulCoverage, persistIstanbulCoverage } from "./coverage.mjs";
import { snapshotTreeSha256, validatePrivateTemporaryArtifact } from "./artifact-safety.mjs";

const REPO = resolve(import.meta.dirname, "../..");
const LAB_SERVER = join(REPO, "tests/e2e/lab-server.mjs");
const VITE_BIN = join(REPO, "node_modules/vite/bin/vite.js");

function writeLabAuthToken(keychainFile) {
  const token = randomBytes(32).toString("base64url");
  writeFileSync(
    keychainFile,
    JSON.stringify({
      "council-chat:auth-token": token,
      "council-chat:auth-token-created-at": new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
  chmodSync(keychainFile, 0o600);
}

function readScratchAuthToken(keychainFile) {
  const token = JSON.parse(readFileSync(keychainFile, "utf8"))["council-chat:auth-token"];
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("jeton e2e absent du coffre isolé");
  }
  return token;
}

const uiBuildCaches = new WeakMap();
function ensureFreshUiBuild(coverageEnabled, outDir, nodeV8Coverage, cacheKey) {
  const signature = JSON.stringify([coverageEnabled, nodeV8Coverage ?? null]);
  const cached = cacheKey ? uiBuildCaches.get(cacheKey) : undefined;
  if (cached) {
    if (cached.signature !== signature) throw new Error("configuration de couverture du cache UI divergente");
    for (const entry of cached.entries) {
      const path = join(outDir, entry.path);
      if (entry.directory) mkdirSync(path, { recursive: true });
      else writeFileSync(path, entry.bytes);
      chmodSync(path, entry.mode);
    }
    if (snapshotTreeSha256(outDir) !== cached.sha256) throw new Error("copie du bundle UI divergente");
    return { reused: true, sha256: cached.sha256 };
  }
  const env = {
    PATH: "/usr/bin:/bin",
    // Vite compare web-dist à son propre tmpdir() : sans TMPDIR hérité, macOS retombe sur /var/tmp.
    TMPDIR: tmpdir(),
    VITE_COVERAGE: coverageEnabled ? "true" : "false",
    BOBY_E2E_WEB_DIST: outDir,
  };
  if (nodeV8Coverage) env.NODE_V8_COVERAGE = nodeV8Coverage;
  const result = spawnSync(process.execPath, [VITE_BIN, "build"], {
    cwd: REPO,
    encoding: "utf8",
    env,
  });
  if (result.status !== 0) {
    throw new Error(`build UI e2e échoué (exit ${result.status})`);
  }
  const sha256 = snapshotTreeSha256(outDir);
  if (cacheKey) {
    const entries = [];
    const capture = (directory, prefix = "") => {
      for (const name of readdirSync(directory).sort()) {
        const path = join(directory, name);
        const relative = prefix ? `${prefix}/${name}` : name;
        const info = lstatSync(path);
        if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error("entrée UI de cache interdite");
        entries.push({ path: relative, directory: info.isDirectory(), mode: info.mode & 0o7777, bytes: info.isFile() ? readFileSync(path) : null });
        if (info.isDirectory()) capture(path, relative);
      }
    };
    capture(outDir);
    uiBuildCaches.set(cacheKey, { signature, entries, sha256 });
  }
  return { reused: false, sha256 };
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

async function waitForChildExit(child, timeoutMs = 8_000) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

/** Garder une demi-fenêtre de marge pour le travail déclenché par la prochaine page.
 * Les trois budgets correspondent aux seaux de buildApp (src/server/app.ts).
 * Le compteur ne modifie ni les requêtes ni les réponses du serveur.
 */
export function createPageRateTracker(now = Date.now) {
  const buckets = {
    read: { hits: [], threshold: 3000 },
    write: { hits: [], threshold: 120 },
    login: { hits: [], threshold: 4 },
  };
  const windowMs = 60_000;
  return {
    record(path, method) {
      if (!path.startsWith("/api/")) return;
      const reads = method === "GET" || method === "HEAD";
      const bucket = path === "/api/auth/login" ? buckets.login : reads ? buckets.read : buckets.write;
      bucket.hits.push(now());
    },
    remainingWaitMs() {
      const time = now();
      let wait = 0;
      for (const { hits, threshold } of Object.values(buckets)) {
        while (hits.length && hits[0] + windowMs < time) hits.shift();
        if (hits.length > threshold) wait = Math.max(wait, hits[hits.length - threshold - 1] + windowMs + 1 - time);
      }
      return wait;
    },
  };
}

/**
 * Démarre le serveur laboratoire + le navigateur. Renvoie de quoi ouvrir des
 * pages déjà authentifiées, et un `close()` qui range tout.
 */
// `v3: false` : les tests de l'interface v2 (`.v2-side`, `.v2-sbar`…) l'obtiennent en éteignant la v3, allumée par défaut.
export async function startHarness({ port = 8791, fixtureConnector = false, fixtureDecisions = false, fixtureMissions = false, classroomEnabled = false, uiBuildCache, v3 = true } = {}) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-")));
  const deployableRoot = join(REPO, "dist", "web");
  const deployableBefore = snapshotTreeSha256(deployableRoot);
  const cleanupScratch = () => {
    rmSync(scratch, { recursive: true, force: true });
    const deployableAfter = snapshotTreeSha256(deployableRoot);
    if (deployableAfter !== deployableBefore) {
      throw new Error("le dossier web déployable a changé pendant la campagne E2E");
    }
  };
  const keychainDir = join(scratch, "keychain");
  const keychainFile = join(keychainDir, "secrets.json");
  mkdirSync(keychainDir, { recursive: true, mode: 0o700 });
  chmodSync(keychainDir, 0o700);
  writeLabAuthToken(keychainFile);
  const baseUrl = `http://127.0.0.1:${port}`;
  const dbPath = join(scratch, "e2e.sqlite");
  const webDistDir = join(scratch, "web-dist");
  mkdirSync(webDistDir, { mode: 0o700 });
  chmodSync(webDistDir, 0o700);
  const coverageFile = process.env.BOBY_E2E_COVERAGE_FILE
    ? validatePrivateTemporaryArtifact(process.env.BOBY_E2E_COVERAGE_FILE, {
        repoRoot: REPO,
        kind: "file",
      })
    : undefined;
  const nodeV8Coverage = process.env.NODE_V8_COVERAGE
    ? validatePrivateTemporaryArtifact(process.env.NODE_V8_COVERAGE, {
        repoRoot: REPO,
        kind: "directory",
      })
    : undefined;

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
    if (err instanceof Error && err.message.startsWith("port ")) {
      cleanupScratch();
      throw err;
    }
    /* connexion refusée = port libre, c'est ce qu'on veut */
  }

  let uiBuild;
  try {
    uiBuild = ensureFreshUiBuild(Boolean(coverageFile), webDistDir, nodeV8Coverage, uiBuildCache);
  } catch (error) {
    cleanupScratch();
    throw error;
  }

  const logs = [];
  // Relançable à l'identique (même base, même env) pour prouver la persistance
  // à travers un vrai redémarrage de l'instance laboratoire.
  const spawnServer = () => {
    const args = [LAB_SERVER];
    if (fixtureConnector) args.push("--fixture-connector");
    if (fixtureDecisions) args.push("--fixture-decisions");
    if (fixtureMissions) args.push("--fixture-missions");
    if (classroomEnabled) args.push("--enable-classroom");
    const child = spawn(process.execPath, args, {
      cwd: REPO,
      env: labSpawnEnv({
        port,
        dbPath,
        keychainFile,
        editorRoot: join(scratch, "editor-workspace"),
        logDir: join(scratch, "logs"),
        auditPath: join(scratch, "audit.jsonl"),
        workflowsDir: join(scratch, "workflows"),
        mediaDir: join(scratch, "media"),
        projectsRoot: join(scratch, "projects"),
        webDistDir,
        nodeV8Coverage,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => logs.push(String(d)));
    child.stderr.on("data", (d) => logs.push(String(d)));
    return child;
  };
  let server = spawnServer();
  const stopServer = async () => {
    server.kill("SIGTERM");
    if (!(await waitForChildExit(server))) {
      server.kill("SIGKILL");
      await waitForChildExit(server, 2_000);
    }
  };

  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    server.kill("SIGKILL");
    await waitForChildExit(server, 2_000);
    cleanupScratch();
    throw new Error(`${err.message}\n--- logs serveur ---\n${logs.join("").slice(-3000)}`);
  }

  // UNE seule authentification pour toute la campagne : le serveur verrouille
  // après quelques tentatives rapprochées (protection anti-bruteforce), et se
  // reconnecter à chaque test faisait tomber les derniers sur l'écran de login.
  let browser;
  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: readScratchAuthToken(keychainFile) }),
    });
    if (loginRes.status !== 200) {
      throw new Error(`login e2e refusé (HTTP ${loginRes.status})`);
    }
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    const sessionValue = /hermes_session=([^;]+)/.exec(setCookie)?.[1];
    if (!sessionValue) {
      throw new Error("cookie de session absent de la réponse de login");
    }
    if (!v3) {
      const off = await fetch(`${baseUrl}/api/settings/features`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `hermes_session=${sessionValue}` },
        body: JSON.stringify({ key: "ui.v3.enabled", value: false }),
      });
      if (off.status !== 200) throw new Error(`extinction de la v3 refusée (HTTP ${off.status})`);
    }

    browser = await launchChromium();
    let uiCoverage = {};
    const openContexts = new Set();

    async function collectPageCoverage(page) {
      if (!coverageFile) return;
      const pageCoverage = await page.evaluate(() => globalThis.__coverage__ ?? null).catch(() => null);
      if (pageCoverage) uiCoverage = mergeIstanbulCoverage(uiCoverage, pageCoverage);
    }
    async function collectContextCoverage(ctx) {
      for (const page of ctx.pages()) await collectPageCoverage(page);
    }

    const rateTracker = createPageRateTracker();
    rateTracker.record("/api/auth/login", "POST");

    /** Ouvre une page authentifiée et attend le signal visible propre à cet écran. */
    async function newPage({ width = 1440, height = 900, beforeGoto, readySelector = ".bclaude__top", path = "/" } = {}) {
      if (typeof readySelector !== "string" || !readySelector.trim()) throw new Error("sélecteur de disponibilité manquant");
      for (let wait = rateTracker.remainingWaitMs(); wait > 0; wait = rateTracker.remainingWaitMs()) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      const ctx = await browser.newContext({ viewport: { width, height } });
      ctx.on("request", (request) => rateTracker.record(new URL(request.url()).pathname, request.method()));
      openContexts.add(ctx);
      const closeContext = ctx.close.bind(ctx);
      ctx.close = async (...args) => {
        await collectContextCoverage(ctx);
        openContexts.delete(ctx);
        return closeContext(...args);
      };
      await ctx.addCookies([
        { name: "hermes_session", value: sessionValue, url: baseUrl, httpOnly: true, sameSite: "Lax" },
      ]);
      const page = await ctx.newPage();
      // A navigation replaces the JavaScript realm and its counters. Retain
      // the actual observations before tests exercise reload persistence.
      for (const method of ["reload", "goto"]) {
        const navigate = page[method].bind(page);
        page[method] = async (...args) => {
          await collectPageCoverage(page);
          return navigate(...args);
        };
      }
      try {
        if (typeof beforeGoto === "function") await beforeGoto(page);
        const dest = path.startsWith("http") ? path : `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
        const response = await page.goto(dest, { waitUntil: "domcontentloaded" });
        if (!response) throw new Error(`aucune réponse de navigation pour ${dest}`);
        if (!response.ok()) throw new Error(`navigation vers ${dest} : HTTP ${response.status()}`);
        await page.waitForSelector(readySelector, { state: "visible", timeout: 30_000 });
        return { ctx, page };
      } catch (error) {
        await ctx.close().catch(() => {});
        throw error;
      }
    }

    return {
      baseUrl,
      dbPath,
      uiBuild,
      newPage,
      serverLogs: () => logs.join(""),
      /** Arrête puis relance le serveur labo sur la MÊME base (sessions en base : cookie conservé). */
      async restartServer() {
        await stopServer();
        server = spawnServer();
        await waitForHealth(baseUrl);
      },
      async close() {
        for (const ctx of openContexts) await collectContextCoverage(ctx);
        if (coverageFile) persistIstanbulCoverage(coverageFile, uiCoverage);
        await browser.close().catch(() => {});
        await stopServer();
        cleanupScratch();
      },
    };
  } catch (err) {
    await browser?.close().catch(() => {});
    server.kill("SIGKILL");
    await waitForChildExit(server, 2_000);
    cleanupScratch();
    throw err;
  }
}

async function launchChromium() {
  try {
    return await chromium.launch();
  } catch (err) {
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    if (typeof executablePath === "string" && executablePath.length > 0) {
      return await chromium.launch({ executablePath });
    }
    throw err;
  }
}
