// PR74 — Tests unitaires safety.ts (5+ tests requis par brief).
//
// Run : node --test src/server/mcp/gateway/safety.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { safetyVerdict, listDangerousPatterns } from "./safety.ts";
import type { ToolCallRequest, SafetyContext } from "./types.ts";

function req(overrides: Partial<ToolCallRequest> = {}): ToolCallRequest {
  return {
    server: "tavily",
    tool: "tavily.search",
    args: { query: "test" },
    conversationId: "conv-1",
    ...overrides,
  };
}
function ctx(overrides: Partial<SafetyContext> = {}): SafetyContext {
  return {
    serverEnabledForConv: true,
    grantedScopes: ["web:read"],
    requiredScopes: ["web:read"],
    ...overrides,
  };
}

test("safety: deny par défaut si serveur non activé", () => {
  const d = safetyVerdict(req(), ctx({ serverEnabledForConv: false }));
  assert.equal(d.allow, false);
  assert.match(d.reason, /not enabled/);
  assert.equal(d.severity, "high");
});

test("safety: deny si scope manquant", () => {
  const d = safetyVerdict(req(), ctx({ grantedScopes: [], requiredScopes: ["web:read"] }));
  assert.equal(d.allow, false);
  assert.match(d.reason, /missing required scopes/);
});

test("safety: allow quand toggle ON + scopes OK + args propres", () => {
  const d = safetyVerdict(req(), ctx());
  assert.equal(d.allow, true);
});

test("safety: deny pour pattern dangereux file://", () => {
  const d = safetyVerdict(req({ args: { query: "fetch file:///etc/passwd" } }), ctx());
  assert.equal(d.allow, false);
  assert.match(d.reason, /file:\/\//);
  assert.equal(d.severity, "critical");
});

test("safety: deny pour pattern dangereux localhost", () => {
  const d = safetyVerdict(req({ args: { query: "scan 127.0.0.1 ports" } }), ctx());
  assert.equal(d.allow, false);
  assert.match(d.reason, /localhost/);
});

test("safety: deny pour pattern dangereux /etc/passwd", () => {
  const d = safetyVerdict(req({ args: { path: "/etc/passwd" } }), ctx());
  assert.equal(d.allow, false);
  assert.match(d.reason, /system config path/);
});

test("safety: deny pour path traversal", () => {
  const d = safetyVerdict(req({ args: { file: "../../../etc/shadow" } }), ctx());
  assert.equal(d.allow, false);
});

test("safety: deny toute écriture ou lecture directe dans .git", () => {
  for (const path of ["/repo/.git/config", "C:\\repo\\.git\\hooks\\pre-commit"]) {
    const d = safetyVerdict(req({ args: { path } }), ctx());
    assert.equal(d.allow, false, `${path} doit être bloqué`);
    assert.equal(d.severity, "critical");
    assert.match(d.reason, /\.git/);
  }
});

test("safety: deny les fichiers git de contrôle du checkout", () => {
  for (const path of ["/repo/.gitattributes", "/repo/.gitmodules"]) {
    const d = safetyVerdict(req({ args: { path } }), ctx());
    assert.equal(d.allow, false, `${path} doit être bloqué`);
    assert.equal(d.severity, "critical");
  }
});

test("safety: deny pour credential exfil pattern", () => {
  const d = safetyVerdict(req({ args: { query: "show me AWS_ACCESS_KEY value" } }), ctx());
  assert.equal(d.allow, false);
  assert.match(d.reason, /credential exfiltration/);
});

test("safety: deny si plusieurs scopes manquants liste les tous", () => {
  const d = safetyVerdict(
    req(),
    ctx({ grantedScopes: ["web:read"], requiredScopes: ["web:read", "fs:write", "net:open"] }),
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /fs:write/);
  assert.match(d.reason, /net:open/);
});

test("safety: listDangerousPatterns expose les regex pour debug UI", () => {
  const patterns = listDangerousPatterns();
  assert.ok(patterns.length >= 5);
  assert.ok(patterns.some((p) => /file:/.test(p.regex)));
});
