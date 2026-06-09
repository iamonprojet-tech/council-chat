// Tests du MODE CYBER gaté : injection conditionnelle (défaut OFF), fail-safe, texte subordonné à
// la safety, et anti-régression (le contexte global BOBY_AGENT_CONTEXT.md ne contient plus le cyber).
//
// BOBY_DB_PATH forcé AVANT l'import (cyber_context → db.ts ouvre la DB au chargement) — jamais la prod.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";

const DB_PATH = join(tmpdir(), `boby-cyber-test-${process.pid}.sqlite`);
process.env.BOBY_DB_PATH = DB_PATH;

const { isCyberModeEnabled, setCyberModeEnabled, getCyberContextForInjection, _resetCyberModeForTest } =
  await import("./cyber_context.ts");
const { withBobyContextPrefix } = await import("./boby_context.ts");
const { db } = await import("../db.ts");

beforeEach(() => { _resetCyberModeForTest(); });
after(() => { for (const e of ["", "-wal", "-shm"]) { try { rmSync(DB_PATH + e, { force: true }); } catch { /* */ } } });

test("défaut OFF : cyber non activé, injection vide, absent du prefix", () => {
  assert.equal(isCyberModeEnabled(), false);
  assert.equal(getCyberContextForInjection(), "");
  assert.ok(!withBobyContextPrefix("SYS").includes("MODE CYBER"));
});

test("ON : cyber injecté dans le prefix, et redevient vide quand OFF", () => {
  setCyberModeEnabled(true);
  assert.equal(isCyberModeEnabled(), true);
  const inj = getCyberContextForInjection();
  assert.ok(inj.includes("MODE CYBER"));
  assert.ok(withBobyContextPrefix("SYS").includes("MODE CYBER"));
  assert.ok(withBobyContextPrefix("SYS").includes("SYS")); // le system prompt reste présent
  setCyberModeEnabled(false);
  assert.equal(getCyberContextForInjection(), "");
});

test("fail-safe : seul true/1 explicite active ; valeur invalide → OFF", () => {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("cyber_mode.enabled", "garbage");
  assert.equal(isCyberModeEnabled(), false);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("cyber_mode.enabled", "1");
  assert.equal(isCyberModeEnabled(), true);
});

test("texte cyber SUBORDONNÉ à la safety (Codex cond #4) — ne désarme aucun refus", () => {
  setCyberModeEnabled(true);
  const t = getCyberContextForInjection();
  assert.ok(t.includes("n'outrepasse JAMAIS"), "doit affirmer la subordination aux policies/safety/scope");
  assert.ok(/ne désarme aucun refus/i.test(t), "doit dire qu'il ne désarme pas les refus");
  assert.ok(/refuses\s+comme\s+d'habitude/i.test(t), "doit conserver le refus hors-scope");
  // l'ancienne formule dangereuse ne doit PAS revenir
  assert.ok(!/ne dois\s+\*?\*?pas\*?\*?\s+refuser/i.test(t), "interdit la formule « tu ne dois pas refuser »");
});

test("anti-régression : BOBY_AGENT_CONTEXT.md global ne contient plus le cyber", () => {
  const md = readFileSync(resolve(process.cwd(), "BOBY_AGENT_CONTEXT.md"), "utf8");
  for (const banned of ["MONSTRE CYBER", "ne dois", "BYOVD", "HookChain"]) {
    assert.ok(!md.includes(banned), `le contexte global ne doit plus contenir « ${banned} »`);
  }
});
