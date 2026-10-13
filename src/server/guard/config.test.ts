// Spec 007 — réglages `guard.*` : défauts, parse strict, validation du patch.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-guard-config-")), "test.sqlite");

const { db, setSetting } = await import("../db.ts");
const { GUARD_DEFAULTS, applyGuardPatch, getGuardSettings, validateGuardPatch } = await import("./config.ts");

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%'").run();
});

test("défauts : enabled ON, hard_stop OFF, seuils de la spec", () => {
  assert.deepEqual(getGuardSettings(), {
    enabled: true,
    hard_stop: false,
    repeated_calls: 3,
    error_streak: 4,
    no_progress_beats: 2,
    token_velocity_per_min: 0,
    run_cost_soft_ratio: 0.75,
    daily_budget_soft_ratio: 0.8,
    grace_iterations: 2,
    engine_max_usd_per_mission: 6,
    job_max_usd: 0.5,
  });
  assert.deepEqual(getGuardSettings(), GUARD_DEFAULTS);
});

test("parse strict : valeurs stockées valides lues, invalides ou hors bornes → défaut champ par champ", () => {
  setSetting("guard.enabled", "false");
  setSetting("guard.hard_stop", "1");
  setSetting("guard.repeated_calls", "5");
  setSetting("guard.error_streak", "abc");
  setSetting("guard.no_progress_beats", "0");
  setSetting("guard.token_velocity_per_min", "60000");
  setSetting("guard.run_cost_soft_ratio", "0.9");
  setSetting("guard.daily_budget_soft_ratio", "1.5");
  setSetting("guard.grace_iterations", "2.5");
  setSetting("guard.engine.max_usd_per_mission", "12");
  setSetting("guard.job.max_usd", "-1");
  const s = getGuardSettings();
  assert.equal(s.enabled, false);
  assert.equal(s.hard_stop, true);
  assert.equal(s.repeated_calls, 5);
  assert.equal(s.error_streak, 4, "« abc » → défaut");
  assert.equal(s.no_progress_beats, 2, "0 hors bornes → défaut");
  assert.equal(s.token_velocity_per_min, 60000);
  assert.equal(s.run_cost_soft_ratio, 0.9);
  assert.equal(s.daily_budget_soft_ratio, 0.8, "1,5 hors bornes → défaut");
  assert.equal(s.grace_iterations, 2, "2,5 non entier → défaut");
  assert.equal(s.engine_max_usd_per_mission, 12);
  assert.equal(s.job_max_usd, 0.5, "négatif → défaut");
  setSetting("guard.enabled", "peut-être");
  assert.equal(getGuardSettings().enabled, true, "booléen illisible → défaut ON");
});

test("validateGuardPatch : booléens, entiers 1-50, ratios 0,5-1, $ 0-100, clés inconnues refusées", () => {
  assert.deepEqual(validateGuardPatch({ enabled: false, hard_stop: true, repeated_calls: 1, error_streak: 50,
    no_progress_beats: 3, token_velocity_per_min: 0, run_cost_soft_ratio: 0.5, daily_budget_soft_ratio: 1,
    grace_iterations: 4, engine_max_usd_per_mission: 0, job_max_usd: 100 }), {
    ok: true,
    patch: { enabled: false, hard_stop: true, repeated_calls: 1, error_streak: 50, no_progress_beats: 3,
      token_velocity_per_min: 0, run_cost_soft_ratio: 0.5, daily_budget_soft_ratio: 1, grace_iterations: 4,
      engine_max_usd_per_mission: 0, job_max_usd: 100 },
  });
  assert.deepEqual(validateGuardPatch({}), { ok: true, patch: {} });
  const refused: Array<[unknown, RegExp]> = [
    [null, /objet requis/],
    [[1], /objet requis/],
    [{ enabled: "true" }, /enabled : booléen/],
    [{ hard_stop: 1 }, /hard_stop : booléen/],
    [{ repeated_calls: 0 }, /repeated_calls : entier entre 1 et 50/],
    [{ error_streak: 51 }, /error_streak/],
    [{ no_progress_beats: 2.5 }, /no_progress_beats/],
    [{ token_velocity_per_min: -1 }, /token_velocity_per_min/],
    [{ run_cost_soft_ratio: 0.49 }, /run_cost_soft_ratio : nombre entre 0.5 et 1/],
    [{ daily_budget_soft_ratio: 1.01 }, /daily_budget_soft_ratio/],
    [{ grace_iterations: Number.NaN }, /grace_iterations/],
    [{ engine_max_usd_per_mission: 100.5 }, /engine_max_usd_per_mission/],
    [{ job_max_usd: "0.5" }, /job_max_usd/],
    [{ inconnu: 1 }, /champ inconnu : inconnu/],
  ];
  for (const [body, pattern] of refused) {
    const v = validateGuardPatch(body);
    assert.equal(v.ok, false, JSON.stringify(body));
    if (!v.ok) assert.match(v.error, pattern);
  }
});

test("applyGuardPatch : persiste et renvoie les réglages effectifs", () => {
  const after = applyGuardPatch({ hard_stop: true, repeated_calls: 7, job_max_usd: 0.08 });
  assert.equal(after.hard_stop, true);
  assert.equal(after.repeated_calls, 7);
  assert.equal(after.job_max_usd, 0.08);
  assert.equal(after.enabled, true, "les champs absents gardent leur valeur");
  assert.deepEqual(getGuardSettings(), after);
});
