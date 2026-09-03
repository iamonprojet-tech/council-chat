// PR-A v0.85.1 — tests boby_context loader + injection.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, unlinkSync, existsSync } from "node:fs";
import { resolve } from "node:path";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-bobyctx-test.sqlite";

const ctx = await import("./boby_context.ts");
const { db } = await import("../db.ts");

const CONTEXT_PATH = resolve(process.cwd(), "BOBY_AGENT_CONTEXT.md");
const HAS_REAL_FILE = existsSync(CONTEXT_PATH);

beforeEach(() => {
  db.exec("DELETE FROM settings WHERE key IN ('boby_context.enabled', 'boby_context.verbosity')");
  ctx._setContextPathForTest(null);
  ctx._resetCacheForTest();
});

test("loadBobyContext returns content from file when present", () => {
  if (!HAS_REAL_FILE) {
    // Crée un fichier temporaire pour ce test
    writeFileSync(CONTEXT_PATH, "# Préambule système boby\n\nTest content.\n");
  }
  const text = ctx.loadBobyContext();
  assert.ok(text.length > 0);
  assert.match(text, /boby|Préambule/i);
  if (!HAS_REAL_FILE) unlinkSync(CONTEXT_PATH);
});

test("le préambule injecté annonce le roster 7 et le modèle Gemini configuré", () => {
  if (!HAS_REAL_FILE) return;
  const text = ctx.loadBobyContext();
  assert.match(text, /CONNECTORS DU COUNCIL \(7 IAs\)/u);
  assert.match(text, /gemini-3\.8-flash-low/u);
  assert.match(text, /sonde d'inférence réelle le 3-septembre-2026/iu);
  assert.doesNotMatch(text, /Gemini 3\.5 Flash|CONNECTORS DU COUNCIL \(11 IAs\)/u);
});

test("loadBobyContext returns fallback hardcoded when file absent", () => {
  const missingContextPath = resolve(
    process.env.TMPDIR ?? "/tmp",
    `boby-context-does-not-exist-${process.pid}`,
    "BOBY_AGENT_CONTEXT.md",
  );
  assert.equal(existsSync(missingContextPath), false);
  ctx._setContextPathForTest(missingContextPath);
  try {
    const text = ctx.loadBobyContext();
    assert.match(text, /fallback hardcodé/i);
    assert.match(text, /Karpathy/i);
  } finally {
    ctx._setContextPathForTest(null);
  }
});

test("isBobyContextEnabled defaults to true", () => {
  assert.equal(ctx.isBobyContextEnabled(), true);
});

test("setBobyContextEnabled persists in DB", () => {
  ctx.setBobyContextEnabled(false);
  assert.equal(ctx.isBobyContextEnabled(), false);
  ctx.setBobyContextEnabled(true);
  assert.equal(ctx.isBobyContextEnabled(), true);
});

test("getVerbosity defaults to standard", () => {
  assert.equal(ctx.getVerbosity(), "standard");
});

test("setVerbosity persists compact / extended", () => {
  ctx.setVerbosity("compact");
  assert.equal(ctx.getVerbosity(), "compact");
  ctx.setVerbosity("extended");
  assert.equal(ctx.getVerbosity(), "extended");
});

test("withBobyContextPrefix prepends context when enabled", () => {
  const out = ctx.withBobyContextPrefix("USER_SYSTEM");
  assert.ok(out.length > 30);
  assert.match(out, /USER_SYSTEM$/);
  // Le préambule arrive en tête
  assert.ok(out.indexOf("USER_SYSTEM") > 30);
});

test("withBobyContextPrefix returns systemPrompt unchanged when toggle off", () => {
  ctx.setBobyContextEnabled(false);
  ctx._resetCacheForTest();
  const out = ctx.withBobyContextPrefix("USER_SYSTEM");
  assert.equal(out, "USER_SYSTEM");
});

test("withBobyContextPrefix returns context only when systemPrompt empty", () => {
  const out = ctx.withBobyContextPrefix("");
  assert.ok(out.length > 30);
  assert.doesNotMatch(out, /---/);
});

test("verbosity compact truncates at HIÉRARCHIE", () => {
  if (!HAS_REAL_FILE) return; // skip if no real file
  ctx.setVerbosity("compact");
  ctx._resetCacheForTest();
  const out = ctx.getBobyContextForInjection();
  assert.doesNotMatch(out, /HIÉRARCHIE D'AUTORITÉ/);
});

test("verbosity extended appends examples footer", () => {
  ctx.setVerbosity("extended");
  ctx._resetCacheForTest();
  const out = ctx.getBobyContextForInjection();
  assert.match(out, /Exemples concrets/);
});

test("reloadBobyContext refreshes cache", () => {
  if (!HAS_REAL_FILE) {
    writeFileSync(CONTEXT_PATH, "v1\n");
    ctx._resetCacheForTest();
    assert.match(ctx.loadBobyContext(), /v1/);
    writeFileSync(CONTEXT_PATH, "v2\n");
    // Cache encore v1
    assert.match(ctx.loadBobyContext(), /v1/);
    ctx.reloadBobyContext();
    assert.match(ctx.loadBobyContext(), /v2/);
    unlinkSync(CONTEXT_PATH);
  } else {
    // Avec le vrai fichier on test juste que reload renvoie une meta
    const meta = ctx.reloadBobyContext();
    assert.ok(meta.bytes > 0);
    assert.equal(meta.source, "file");
  }
});

test("getBobyContextMeta returns loaded_at + bytes + source", () => {
  const meta = ctx.getBobyContextMeta();
  assert.ok(meta.loaded_at);
  assert.ok(meta.bytes > 0);
  assert.ok(meta.source === "file" || meta.source === "fallback");
});
