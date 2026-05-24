// PR77 — PlaywrightAdapter unit tests.
//
// Couverture :
//   - URL allowlist parsing + matching (wildcards, schemes)
//   - listTools / isConnected pré-connect
//   - call() avant connect → error
//   - dispose idempotent
//   - safety patterns browser (5 patterns ajoutés à safety.ts via PR77)
//   - rotation des screenshots à 50 fichiers
//   - registry factory pattern
//
// Run :
//   node --test --experimental-strip-types test/server/mcp/gateway/adapters/playwright.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PlaywrightAdapter,
  parseAllowlist,
  isUrlAllowed,
  rotateScreenshots,
} from "../../../../../src/server/mcp/gateway/adapters/playwright.ts";
import { safetyVerdict } from "../../../../../src/server/mcp/gateway/safety.ts";
import { adapterRegistry, createAdapter } from "../../../../../src/server/mcp/gateway/adapter_registry.ts";

// --- Unit : URL allowlist -----------------------------------------------

test("playwright: parseAllowlist défaut quand env vide", () => {
  const r = parseAllowlist(undefined);
  assert.ok(r.includes("*.github.com"));
  assert.ok(r.includes("*.wikipedia.org"));
  assert.ok(r.includes("*.stackoverflow.com"));
});

test("playwright: parseAllowlist parse CSV avec trim", () => {
  const r = parseAllowlist(" *.foo.com , bar.net ,  ");
  assert.deepEqual(r, ["*.foo.com", "bar.net"]);
});

test("playwright: isUrlAllowed matche wildcard subdomain", () => {
  const al = ["*.github.com"];
  assert.equal(isUrlAllowed("https://github.com/anthropic", al), true);
  assert.equal(isUrlAllowed("https://api.github.com/user", al), true);
  assert.equal(isUrlAllowed("https://gist.github.com/x", al), true);
});

test("playwright: isUrlAllowed reject hôte hors allowlist", () => {
  const al = ["*.github.com"];
  assert.equal(isUrlAllowed("https://evil.com/x", al), false);
  assert.equal(isUrlAllowed("https://github.com.evil.com/x", al), false);
});

test("playwright: isUrlAllowed reject schemes non-http(s)", () => {
  const al = ["*.github.com"];
  assert.equal(isUrlAllowed("file:///etc/passwd", al), false);
  assert.equal(isUrlAllowed("javascript:alert(1)", al), false);
  assert.equal(isUrlAllowed("data:text/html,<script>x</script>", al), false);
  assert.equal(isUrlAllowed("ftp://github.com/x", al), false);
});

test("playwright: isUrlAllowed match exact (sans wildcard)", () => {
  const al = ["wikipedia.org"];
  assert.equal(isUrlAllowed("https://wikipedia.org/wiki/X", al), true);
  assert.equal(isUrlAllowed("https://en.wikipedia.org/wiki/X", al), false);
});

// --- Unit : adapter state pré-connect -----------------------------------

test("playwright: listTools() retourne 5 tools fixes", () => {
  const a = new PlaywrightAdapter();
  const tools = a.listTools();
  assert.equal(tools.length, 5);
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "playwright.click",
    "playwright.get_text",
    "playwright.navigate",
    "playwright.screenshot",
    "playwright.type",
  ]);
});

test("playwright: scope mapping click/type requièrent web:write", () => {
  const a = new PlaywrightAdapter();
  const tools = a.listTools();
  const click = tools.find((t) => t.name === "playwright.click")!;
  const type = tools.find((t) => t.name === "playwright.type")!;
  const nav = tools.find((t) => t.name === "playwright.navigate")!;
  assert.ok(click.requiredScopes.includes("web:write"));
  assert.ok(type.requiredScopes.includes("web:write"));
  assert.deepEqual(nav.requiredScopes, ["web:read"]);
});

test("playwright: isConnected() false avant connect", () => {
  const a = new PlaywrightAdapter();
  assert.equal(a.isConnected(), false);
});

test("playwright: call() avant connect retourne error explicite", async () => {
  const a = new PlaywrightAdapter();
  const r = await a.call("playwright.navigate", { url: "https://github.com" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("playwright: dispose() idempotent (sans subprocess)", async () => {
  const a = new PlaywrightAdapter();
  await a.dispose();
  await a.dispose();
  assert.equal(a.isConnected(), false);
});

// --- Unit : allowlist enforcement bypass connect ---
// On simule un adapter "connected" pour tester l'enforce de l'allowlist
// dans call() sans dépendre de Chromium. On accède au champ private via cast.

test("playwright: call('navigate') hors allowlist → ASI03 sans atteindre stdio", async () => {
  const a = new PlaywrightAdapter({ allowlist: ["*.github.com"] });
  // Force isConnected = true sans réellement spawner Chromium.
  (a as unknown as { connected: boolean; child: object }).connected = true;
  (a as unknown as { connected: boolean; child: object }).child = { stdin: { write() { /* no-op */ } } };
  const r = await a.call("playwright.navigate", { url: "https://evil.example.com/x" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /ASI03/);
  assert.match(r.error ?? "", /allowlist/);
});

test("playwright: call('navigate') sans url → error required", async () => {
  const a = new PlaywrightAdapter({ allowlist: ["*.github.com"] });
  (a as unknown as { connected: boolean; child: object }).connected = true;
  (a as unknown as { connected: boolean; child: object }).child = { stdin: { write() { /* no-op */ } } };
  const r = await a.call("playwright.navigate", {});
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /url.*required/);
});

// --- Unit : safety patterns browser (PR77 additions) --------------------

test("safety[PR77]: javascript: scheme bloqué", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.navigate", args: { url: "javascript:alert(1)" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read"], requiredScopes: ["web:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /javascript/);
});

test("safety[PR77]: data:base64 scheme bloqué", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.navigate", args: { url: "data:text/html;base64,PHNjcmlwdD4=" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read"], requiredScopes: ["web:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /data:base64/);
});

test("safety[PR77]: inline <script> dans args bloqué", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.type", args: { selector: "#x", text: "<script>alert(1)</script>" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read", "web:write"], requiredScopes: ["web:read", "web:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /script/);
});

test("safety[PR77]: document.cookie bloqué", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.type", args: { selector: "#x", text: "document.cookie" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read", "web:write"], requiredScopes: ["web:read", "web:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /cookie|localStorage/);
});

test("safety[PR77]: navigator.credentials bloqué", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.type", args: { selector: "#x", text: "navigator.credentials.get()" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read", "web:write"], requiredScopes: ["web:read", "web:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /credentials|geolocation/);
});

test("safety[PR77]: file:// reste bloqué (pattern PR74 hérité)", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.navigate", args: { url: "file:///etc/passwd" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read"], requiredScopes: ["web:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /file/);
});

test("safety[PR77]: 169.254.169.254 (AWS metadata) bloqué (PR74 link-local)", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.navigate", args: { url: "http://169.254.169.254/latest/meta-data/" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read"], requiredScopes: ["web:read"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /link-local|169\.254/);
});

test("safety[PR77]: navigate vers URL bénigne hors patterns dangereux passe (allowlist gérée ailleurs)", () => {
  const d = safetyVerdict(
    { server: "playwright", tool: "playwright.navigate", args: { url: "https://github.com/anthropic" }, conversationId: "c1" },
    { serverEnabledForConv: true, grantedScopes: ["web:read"], requiredScopes: ["web:read"] },
  );
  assert.equal(d.allow, true);
});

// --- Unit : screenshots rotation ----------------------------------------

test("playwright: rotateScreenshots garde max N fichiers", () => {
  const dir = join(tmpdir(), `boby-pw-rot-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    // Crée 7 fichiers .png, espacés en mtime via fsync ordering séquentiel.
    for (let i = 0; i < 7; i++) {
      writeFileSync(join(dir, `s${i}.png`), Buffer.from([i]));
      // mtime résolution = 1ms sur ext4 ; on garantit l'ordre par boucle synchrone
    }
    rotateScreenshots(dir, 3);
    const remaining = readdirSync(dir).filter((f) => f.endsWith(".png"));
    assert.equal(remaining.length, 3, `expected 3, got ${remaining.length}: ${remaining.join(",")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playwright: rotateScreenshots no-op si dir inexistant", () => {
  // Doit pas throw
  rotateScreenshots("/tmp/non-existent-boby-pw-dir", 10);
  assert.ok(true);
});

// --- Unit : rate limiter (ASI08) ----------------------------------------

test("playwright: checkRateLimit autorise jusqu'à 30 navigate puis bloque", () => {
  const a = new PlaywrightAdapter();
  const t0 = 1_000_000;
  for (let i = 0; i < 30; i++) {
    const r = a.checkRateLimit(t0 + i);
    assert.equal(r.allowed, true, `iter ${i} doit être autorisé`);
  }
  const r31 = a.checkRateLimit(t0 + 30);
  assert.equal(r31.allowed, false);
  assert.match(r31.reason ?? "", /rate limit|ASI08/i);
});

test("playwright: checkRateLimit re-autorise après la fenêtre glissante", () => {
  const a = new PlaywrightAdapter();
  const t0 = 1_000_000;
  for (let i = 0; i < 30; i++) a.checkRateLimit(t0 + i);
  // 61s plus tard la fenêtre est passée
  const r = a.checkRateLimit(t0 + 61_000);
  assert.equal(r.allowed, true);
});

// --- Unit : registry ----------------------------------------------------

test("registry: adapterRegistry contient playwright", () => {
  assert.ok(typeof adapterRegistry.playwright === "function");
});

test("registry: createAdapter('playwright') retourne PlaywrightAdapter", () => {
  const a = createAdapter("playwright");
  assert.equal(a.id, "playwright");
  assert.equal(a.isConnected(), false);
  assert.equal(a.listTools().length, 5);
});

test("registry: createAdapter('inconnu') throw error explicite", () => {
  assert.throws(() => createAdapter("does-not-exist"), /unknown adapter id/);
});
