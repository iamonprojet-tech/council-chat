// McpPanel doit être monté dans Réglages, avec état explicite hors conversation.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { resolveMcpPanelAccess } from "./mcp_panel_access.ts";

const APP = resolve(import.meta.dirname, "../App.tsx");
const SETTINGS = resolve(import.meta.dirname, "../components/SettingsPanel.tsx");
const PANEL = resolve(import.meta.dirname, "../components/McpPanel.tsx");

test("sans conversationId : état explicite, pas d'activation", () => {
  for (const id of [null, undefined, ""]) {
    const access = resolveMcpPanelAccess(id);
    assert.equal(access.kind, "needs_conversation");
    if (access.kind === "needs_conversation") {
      assert.match(access.message, /conversation/i);
      assert.match(access.message, /scope/i);
    }
  }
});

test("avec conversationId : activation et scopes pour ce fil", () => {
  const access = resolveMcpPanelAccess("conv-abc");
  assert.deepEqual(access, { kind: "per_conversation", conversationId: "conv-abc" });
});

test("SettingsPanel monte McpPanel avec le conversationId reçu", () => {
  const src = readFileSync(SETTINGS, "utf8");
  assert.match(src, /conversationId:\s*string\s*\|\s*null/);
  assert.match(src, /<McpPanel\s+conversationId=\{props\.conversationId\}/);
});

test("App passe conversationId aux deux SettingsPanel", () => {
  const src = readFileSync(APP, "utf8");
  const blocks = [...src.matchAll(/<SettingsPanel\b[\s\S]*?\/>/g)].map((m) => m[0]);
  assert.equal(blocks.length, 2, "deux mounts SettingsPanel (claude + legacy)");
  for (const block of blocks) {
    assert.match(block, /conversationId=\{conversationId\}/);
  }
});

test("McpPanel utilise resolveMcpPanelAccess et n'active rien sans conv", () => {
  const src = readFileSync(PANEL, "utf8");
  assert.match(src, /resolveMcpPanelAccess/);
  assert.match(src, /needs_conversation/);
  assert.match(src, /\/api\/mcp\/gateway\/status\?conversationId=/);
  assert.match(src, /\/api\/mcp\/gateway\/state/);
  assert.match(src, /grantedScopes/);
  assert.match(src, /NOT_SUPPORTED/);
  assert.match(src, /HTTP \$\{res\.status\}/);
  assert.match(src, /if \(!res\.ok\)/);
  assert.match(src, /catch/);
  assert.match(src, /Réessayer/);
  assert.match(src, /mutating/);
  assert.match(src, /disabled=\{mutating/);
  assert.match(src, /setRetryAction\(null\)/);
  assert.doesNotMatch(src, /setRetryAction\(\(\) => run\);\s*await run/);
  assert.doesNotMatch(src, /PR77/);
});

test("McpPanel replie les listes d'outils volumineuses par défaut", () => {
  const src = readFileSync(PANEL, "utf8");
  assert.match(src, /<details className="mcp-tools-disclosure"[^>]*>/);
  assert.match(src, /srv\.tools\.length === 1 \? "outil disponible" : "outils disponibles"/);
});
