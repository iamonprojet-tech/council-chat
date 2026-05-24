// PR77 — Integration test : vrai Chromium spawn + navigate github.com.
//
// Gated par SKIP_PW_INTEGRATION=1 (utile en CI sans binaire Chromium).
// Pré-requis local :
//   - npm install playwright
//   - npx playwright install chromium
//
// Run :
//   node --test --experimental-strip-types \
//     test/integration/playwright.live.test.ts
//
// Le test fait UN vrai navigate sur github.com (ASI03 allowlist), un get_text,
// puis vérifie qu'un domaine hors allowlist est bien rejeté server-side
// AVANT d'atteindre le réseau (Chromium ne se lance pas dans ce cas).

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaywrightAdapter } from "../../src/server/mcp/gateway/adapters/playwright.ts";

const SKIP_INTEGRATION = process.env.SKIP_PW_INTEGRATION === "1";

test("playwright [integration]: spawn Chromium, navigate github.com, get_text", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const a = new PlaywrightAdapter();
  const conn = await a.connect();
  assert.equal(conn.ok, true);

  const nav = await a.call("browser:navigate", { url: "https://github.com/" });
  assert.equal(nav.ok, true, `navigate err: ${nav.error}`);

  const txt = await a.call("browser:get_text", { selector: "body" });
  assert.equal(txt.ok, true, `get_text err: ${txt.error}`);
  const text = (txt.data as { text: string }).text;
  // Page github.com contient toujours "GitHub" quelque part.
  assert.match(text, /GitHub/i);

  await a.dispose();
});

test("playwright [integration]: allowlist enforced AVANT spawn Chromium", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const a = new PlaywrightAdapter();
  await a.connect();
  const r = await a.call("browser:navigate", { url: "https://attacker.example/" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /url_not_allowlisted ASI03/);
  await a.dispose();
});

test("playwright [integration]: screenshot écrit un PNG dans /tmp/playwright_screenshots", {
  skip: SKIP_INTEGRATION,
}, async () => {
  const a = new PlaywrightAdapter();
  await a.connect();
  await a.call("browser:navigate", { url: "https://github.com/" });
  const r = await a.call("browser:screenshot", {});
  assert.equal(r.ok, true, `screenshot err: ${r.error}`);
  const d = r.data as { path: string };
  assert.match(d.path, /\/tmp\/playwright_screenshots\/[0-9a-f]{64}\.png$/);
  const { statSync } = await import("node:fs");
  const st = statSync(d.path);
  assert.ok(st.size > 100, "PNG doit faire >100 bytes");
  await a.dispose();
});
