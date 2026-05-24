// PR77 — Integration test : spawn réel `@playwright/mcp` + navigate live.
//
// Skip par défaut (BOBY_PW_LIVE=1 pour l'activer) car :
//   - télécharge ~150 MB (Chromium binary)
//   - nécessite npx + accès registry npm + bande passante
//   - prend ~30s
//
// Run :
//   BOBY_PW_LIVE=1 node --test --experimental-strip-types test/integration/playwright.live.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaywrightAdapter } from "../../src/server/mcp/gateway/adapters/playwright.ts";

const SKIP = process.env.BOBY_PW_LIVE !== "1";

test("playwright [live]: connect spawn Chromium, navigate github.com", {
  skip: SKIP,
  // Long timeout : Chromium download + spawn + navigate peut prendre 60s+
  // sur un host froid (1ère fois). Test sur Node 22 où test runner timeout
  // est piloté par AbortSignal interne.
}, async () => {
  const a = new PlaywrightAdapter({ allowlist: ["*.github.com"] });
  try {
    const conn = await a.connect();
    assert.equal(conn.ok, true, `connect: ${conn.error}`);
    assert.equal(a.isConnected(), true);

    const tools = a.listTools();
    assert.equal(tools.length, 5);

    // Live navigate vers github.com (page publique, robuste).
    const nav = await a.call("playwright.navigate", { url: "https://github.com" });
    assert.equal(nav.ok, true, `navigate: ${nav.error}`);
  } finally {
    await a.dispose();
  }
});

test("playwright [live]: navigate vers URL hors allowlist → ASI03", {
  skip: SKIP,
}, async () => {
  const a = new PlaywrightAdapter({ allowlist: ["*.github.com"] });
  try {
    const conn = await a.connect();
    assert.equal(conn.ok, true, `connect: ${conn.error}`);
    // Pas dans l'allowlist
    const nav = await a.call("playwright.navigate", { url: "https://example.com" });
    assert.equal(nav.ok, false);
    assert.match(nav.error ?? "", /ASI03/);
    assert.match(nav.error ?? "", /allowlist/);
  } finally {
    await a.dispose();
  }
});

test("playwright [live]: dispose cleanup subprocess", {
  skip: SKIP,
}, async () => {
  const a = new PlaywrightAdapter({ allowlist: ["*.github.com"] });
  const conn = await a.connect();
  assert.equal(conn.ok, true);
  assert.equal(a.isConnected(), true);
  await a.dispose();
  assert.equal(a.isConnected(), false);
  const after = await a.call("playwright.navigate", { url: "https://github.com" });
  assert.equal(after.ok, false);
  assert.match(after.error ?? "", /not connected/);
});
