import { strict as assert } from "node:assert";
import { test } from "node:test";
import { externalUrl, navigationAllowed, permissionAllowed, windowOpenDecision } from "./policy.ts";

const BOBY = "https://myboby.org";

test("liens externes : http, https et mailto seulement", () => {
  assert.equal(externalUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(externalUrl("mailto:x@example.com"), "mailto:x@example.com");
  for (const u of ["file:///etc/passwd", "javascript:alert(1)", "smb://x/y", "x"]) assert.equal(externalUrl(u), null);
});

test("window.open : jamais de fenêtre ; navigateur seulement si la page boby le demande", () => {
  assert.deepEqual(windowOpenDecision(BOBY, BOBY, "https://example.com/"), { action: "deny", openExternally: "https://example.com/" });
  // Iframe d'aperçu en bac à sable : origine opaque « null ».
  assert.deepEqual(windowOpenDecision(BOBY, "null", "https://evil.example/"), { action: "deny", openExternally: null });
  assert.deepEqual(windowOpenDecision(BOBY, undefined, "https://evil.example/"), { action: "deny", openExternally: null });
  assert.deepEqual(windowOpenDecision(BOBY, BOBY, "file:///etc/passwd"), { action: "deny", openExternally: null });
});

test("navigation limitée à l'origine boby", () => {
  assert.ok(navigationAllowed(BOBY, "https://myboby.org/login"));
  assert.ok(!navigationAllowed(BOBY, "https://evil.example/"));
  assert.ok(!navigationAllowed(BOBY, "file:///tmp/x.html"));
});

test("permissions : micro et copie pour boby, rien d'autre", () => {
  assert.ok(permissionAllowed(BOBY, "https://myboby.org/", "media", ["audio"]));
  assert.ok(!permissionAllowed(BOBY, "https://myboby.org/", "media", ["audio", "video"]));
  assert.ok(!permissionAllowed(BOBY, "https://myboby.org/", "media", []));
  assert.ok(permissionAllowed(BOBY, "https://myboby.org/", "clipboard-sanitized-write"));
  for (const p of ["notifications", "geolocation", "openExternal", "clipboard-read"]) assert.ok(!permissionAllowed(BOBY, "https://myboby.org/", p));
  assert.ok(!permissionAllowed(BOBY, "https://evil.example/", "media", ["audio"]));
});
