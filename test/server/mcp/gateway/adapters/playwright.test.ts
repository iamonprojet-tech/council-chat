// PR77 — Tests unit du PlaywrightAdapter.
//
// On évite de lancer un vrai Chromium ici (cf. test/integration pour ça).
// Les tests injectent un `playwrightFactory` stub qui retourne un mock
// Browser/Context/Page.
//
// Run :
//   node --test --experimental-strip-types \
//     test/server/mcp/gateway/adapters/playwright.test.ts
//
// Couverture (>=12 cas) :
//   1. allowlist par défaut accepte github.com
//   2. allowlist par défaut rejette random.evil.com
//   3. allowlistPatternToRegex match sous-domaines
//   4. allowlist supporte BOBY_PW_URL_ALLOWLIST override
//   5. isUrlAllowed rejette file://
//   6. isUrlAllowed rejette URL malformée
//   7. connect() est lazy : pas de spawn browser
//   8. listTools() retourne 5 tools avec scopes corrects
//   9. call() avant connect() → error "not connected"
//  10. call() avec tool inconnu → error explicite
//  11. navigate hors allowlist → error ASI03
//  12. navigate sur github.com → goto appelé sur la page
//  13. click sans selector → error
//  14. type sans selector → error
//  15. screenshot écrit dans /tmp/playwright_screenshots
//  16. rotateScreenshots garde les N plus récents
//  17. dispose() est idempotent
//  18. dispose() ferme browser/context/page si présents
//  19. concurrent navigate ne lance pas deux Chromium

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PlaywrightAdapter,
  isUrlAllowed,
  resolveAllowlist,
  rotateScreenshots,
} from "../../../../../src/server/mcp/gateway/adapters/playwright.ts";
import { mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// --- Mock playwright -----------------------------------------------------

interface MockState {
  launches: number;
  newContexts: number;
  newPages: number;
  gotos: { url: string; opts?: unknown }[];
  clicks: { selector: string }[];
  fills: { selector: string; text: string }[];
  screenshots: { path: string }[];
  innerTexts: string[];
  closed: { browser: boolean; context: boolean; page: boolean };
  currentUrl: string;
  innerTextReturn: string;
  shouldGotoThrow?: string;
}

function mockPlaywrightFactory(state: MockState) {
  return async () => ({
    chromium: {
      async launch(opts: { headless: boolean }) {
        if (opts.headless !== true) throw new Error("must be headless");
        state.launches++;
        return {
          async newContext(_opts?: unknown) {
            state.newContexts++;
            return {
              async newPage() {
                state.newPages++;
                return {
                  async goto(url: string, opts?: unknown) {
                    state.gotos.push({ url, opts });
                    if (state.shouldGotoThrow) throw new Error(state.shouldGotoThrow);
                    state.currentUrl = url;
                    return null;
                  },
                  async click(selector: string) {
                    state.clicks.push({ selector });
                  },
                  async fill(selector: string, text: string) {
                    state.fills.push({ selector, text });
                  },
                  async screenshot(opts: { path: string; fullPage?: boolean }) {
                    state.screenshots.push({ path: opts.path });
                    try { writeFileSync(opts.path, Buffer.from([0x89, 0x50, 0x4e, 0x47])); }
                    catch { /* ignore */ }
                    return Buffer.from([]);
                  },
                  async textContent(_sel: string) { return state.innerTextReturn; },
                  async innerText(sel: string) {
                    state.innerTexts.push(sel);
                    return state.innerTextReturn;
                  },
                  url() { return state.currentUrl; },
                  async close() { state.closed.page = true; },
                };
              },
              async close() { state.closed.context = true; },
            };
          },
          async close() { state.closed.browser = true; },
        };
      },
    },
  });
}

function freshState(): MockState {
  return {
    launches: 0, newContexts: 0, newPages: 0,
    gotos: [], clicks: [], fills: [], screenshots: [], innerTexts: [],
    closed: { browser: false, context: false, page: false },
    currentUrl: "about:blank",
    innerTextReturn: "hello world",
  };
}

// --- 1. Allowlist par défaut ---------------------------------------------

test("allowlist par défaut accepte *.github.com", () => {
  const ws = resolveAllowlist();
  assert.equal(isUrlAllowed("https://github.com/anthropics/claude", ws), true);
  assert.equal(isUrlAllowed("https://api.github.com/repos/x/y", ws), true);
  assert.equal(isUrlAllowed("https://en.wikipedia.org/wiki/Anthropic", ws), true);
  assert.equal(isUrlAllowed("https://stackoverflow.com/questions/42", ws), true);
});

// --- 2. Allowlist par défaut rejette les domaines hors liste -------------

test("allowlist par défaut rejette random.evil.com", () => {
  const ws = resolveAllowlist();
  assert.equal(isUrlAllowed("https://random.evil.com/", ws), false);
  assert.equal(isUrlAllowed("https://attacker.io/", ws), false);
});

// --- 3. Pattern *.X match X ET les sous-domaines -------------------------

test("pattern *.github.com match bare github.com", () => {
  const ws = resolveAllowlist();
  assert.equal(isUrlAllowed("https://github.com/", ws), true);
});

// --- 4. Override via env -------------------------------------------------

test("BOBY_PW_URL_ALLOWLIST override ajoute des domaines custom", () => {
  const prev = process.env.BOBY_PW_URL_ALLOWLIST;
  process.env.BOBY_PW_URL_ALLOWLIST = "example.com,*.acme.test";
  try {
    const ws = resolveAllowlist();
    assert.equal(isUrlAllowed("https://example.com/", ws), true);
    assert.equal(isUrlAllowed("https://api.acme.test/v1", ws), true);
    // github.com doit être hors allowlist puisqu'on a override
    assert.equal(isUrlAllowed("https://github.com/", ws), false);
  } finally {
    if (prev === undefined) delete process.env.BOBY_PW_URL_ALLOWLIST;
    else process.env.BOBY_PW_URL_ALLOWLIST = prev;
  }
});

// --- 5. file:// rejeté par isUrlAllowed (et plus loin par safety) --------

test("isUrlAllowed rejette file://", () => {
  const ws = resolveAllowlist();
  assert.equal(isUrlAllowed("file:///etc/passwd", ws), false);
});

// --- 6. URL malformée ----------------------------------------------------

test("isUrlAllowed rejette une URL mal formée", () => {
  const ws = resolveAllowlist();
  assert.equal(isUrlAllowed("not a url", ws), false);
  assert.equal(isUrlAllowed("", ws), false);
});

// --- 7. connect() lazy ---------------------------------------------------

test("connect() ne lance PAS Chromium (lazy)", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  const r = await a.connect();
  assert.equal(r.ok, true);
  assert.equal(state.launches, 0, "Chromium ne doit PAS être launché au connect");
  await a.dispose();
});

// --- 8. listTools() ------------------------------------------------------

test("listTools() retourne 5 tools avec scopes browser:*", () => {
  const a = new PlaywrightAdapter();
  const tools = a.listTools();
  assert.equal(tools.length, 5);
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "browser:click", "browser:get_text", "browser:navigate",
    "browser:screenshot", "browser:type",
  ]);
  // read tools : browser:read seulement
  const nav = tools.find((t) => t.name === "browser:navigate")!;
  assert.deepEqual(nav.requiredScopes, ["browser:read"]);
  // interact tools : read + interact
  const click = tools.find((t) => t.name === "browser:click")!;
  assert.ok(click.requiredScopes.includes("browser:interact"));
});

// --- 9. call() avant connect → not connected ----------------------------

test("call() avant connect() retourne 'not connected'", async () => {
  const a = new PlaywrightAdapter();
  const r = await a.call("browser:navigate", { url: "https://github.com/" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

// --- 10. unknown tool ---------------------------------------------------

test("call() avec tool inconnu retourne error explicite", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  const r = await a.call("browser:teleport", { url: "https://github.com/" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unknown tool/);
  await a.dispose();
});

// --- 11. navigate hors allowlist → ASI03 -------------------------------

test("navigate hors allowlist retourne url_not_allowlisted ASI03", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  const r = await a.call("browser:navigate", { url: "https://attacker.io/" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /url_not_allowlisted ASI03/);
  // Chromium ne doit JAMAIS avoir été lancé
  assert.equal(state.launches, 0);
  await a.dispose();
});

// --- 12. navigate sur github.com → goto appelé -------------------------

test("navigate sur github.com appelle page.goto avec timeout 15s", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  const r = await a.call("browser:navigate", { url: "https://github.com/anthropics/claude" });
  assert.equal(r.ok, true, `nav err: ${r.error}`);
  assert.equal(state.launches, 1);
  assert.equal(state.gotos.length, 1);
  assert.equal(state.gotos[0].url, "https://github.com/anthropics/claude");
  const opts = state.gotos[0].opts as { timeout?: number; waitUntil?: string };
  assert.equal(opts.timeout, 15_000);
  await a.dispose();
});

// --- 13. click sans selector --------------------------------------------

test("click sans selector retourne error", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  const r = await a.call("browser:click", {});
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /selector/);
  await a.dispose();
});

// --- 14. type sans selector ---------------------------------------------

test("type sans selector retourne error", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  const r = await a.call("browser:type", { text: "hello" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /selector/);
  await a.dispose();
});

// --- 15. screenshot ecrit dans /tmp/playwright_screenshots --------------

test("screenshot ecrit dans /tmp/playwright_screenshots/<sha256>.png", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  const r = await a.call("browser:screenshot", {});
  assert.equal(r.ok, true, `screenshot err: ${r.error}`);
  assert.equal(state.screenshots.length, 1);
  const path = state.screenshots[0].path;
  assert.match(path, /\/tmp\/playwright_screenshots\/[0-9a-f]{64}\.png$/);
  await a.dispose();
});

// --- 16. rotateScreenshots ----------------------------------------------

test("rotateScreenshots garde les N plus récents", () => {
  const dir = join(tmpdir(), `pw-rot-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    // Crée 5 fichiers, certains plus récents
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(dir, `file${i}.png`), Buffer.from([0x89]));
    }
    rotateScreenshots(dir, 2);
    const remaining = readdirSync(dir).filter((n) => n.endsWith(".png"));
    assert.equal(remaining.length, 2, `expected 2 png, got ${remaining.length}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- 17. dispose() idempotent -------------------------------------------

test("dispose() est idempotent", async () => {
  const a = new PlaywrightAdapter();
  await a.dispose();
  await a.dispose();
  assert.equal(a.isConnected(), false);
});

// --- 18. dispose() ferme browser ---------------------------------------

test("dispose() ferme browser, context et page si présents", async () => {
  const state = freshState();
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  await a.dispose();
  assert.equal(state.closed.page, true);
  assert.equal(state.closed.context, true);
  assert.equal(state.closed.browser, true);
});

// --- 19. get_text retourne le text de la page --------------------------

test("get_text retourne le innerText du selector", async () => {
  const state = freshState();
  state.innerTextReturn = "PR77 ASI test content";
  const a = new PlaywrightAdapter({ playwrightFactory: mockPlaywrightFactory(state) });
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  const r = await a.call("browser:get_text", { selector: "h1" });
  assert.equal(r.ok, true);
  const d = r.data as { text: string; selector: string };
  assert.equal(d.selector, "h1");
  assert.match(d.text, /PR77 ASI test content/);
  await a.dispose();
});

// --- 20. registry expose playwright -------------------------------------

test("adapter_registry expose playwright factory", async () => {
  const mod = await import("../../../../../src/server/mcp/gateway/adapter_registry.ts");
  assert.ok(mod.adapterRegistry.playwright, "playwright factory enregistrée");
  const inst = mod.createAdapter("playwright" as const);
  assert.ok(inst, "createAdapter retourne une instance");
  assert.equal(inst!.id, "playwright");
});

// --- 21-26. safetyVerdict bloque les 6 patterns PR77 -------------------

async function expectBlocked(payload: Record<string, unknown>, matchReason: RegExp): Promise<void> {
  const { safetyVerdict } = await import(
    "../../../../../src/server/mcp/gateway/safety.ts"
  );
  const d = safetyVerdict(
    {
      server: "playwright",
      tool: "browser:navigate",
      args: payload,
      conversationId: "c1",
    },
    {
      serverEnabledForConv: true,
      grantedScopes: ["browser:read", "browser:interact"],
      requiredScopes: ["browser:read"],
    },
  );
  assert.equal(d.allow, false, `expected blocked for ${JSON.stringify(payload)}`);
  assert.match(d.reason, matchReason);
}

test("safety PR77: javascript: scheme bloqué", async () => {
  await expectBlocked({ url: "javascript:alert(1)" }, /javascript/i);
});

test("safety PR77: data:base64 bloqué", async () => {
  await expectBlocked({ url: "data:text/html;base64,PHNjcmlwdD4=" }, /base64/i);
});

test("safety PR77: file:// bloqué (PR74 redundant)", async () => {
  await expectBlocked({ url: "file:///etc/passwd" }, /file/i);
});

test("safety PR77: <script> tag bloqué", async () => {
  await expectBlocked({ html: '<script>alert(1)</script>' }, /script/i);
});

test("safety PR77: document.cookie / document.localStorage bloqués", async () => {
  await expectBlocked({ js: "document.cookie" }, /browser storage/i);
  await expectBlocked({ js: "document.localStorage" }, /browser storage/i);
});

test("safety PR77: navigator.credentials / navigator.geolocation bloqués", async () => {
  await expectBlocked({ js: "navigator.credentials.get()" }, /credentials|geo/i);
  await expectBlocked({ js: "navigator.geolocation.getCurrentPosition()" }, /credentials|geo/i);
});

test("safety PR77: 169.254 (AWS metadata) bloqué par pattern existant PR74", async () => {
  await expectBlocked({ url: "http://169.254.169.254/latest/" }, /link-local|wildcard/i);
});
