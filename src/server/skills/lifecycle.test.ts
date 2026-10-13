// Spec 009 — cycle de vie active → stale → archived à horloge fixée, gates et halt.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { listAuditEvents, setSetting } from "../db.ts";
import { setAutonomyHalt } from "../autonomy/halt.ts";
import { SKILLS_SETTING_KEYS } from "./config.ts";
import { sweepSkillLifecycle } from "./lifecycle.ts";
import { activateSkill, getSkill, pinSkill, recordSkillView, restoreSkill, upsertSkill } from "./store.ts";
import { validateSkill } from "./validate.ts";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const days = (n: number): Date => new Date(T0.getTime() + n * 24 * 3600 * 1000);

function seed(name: string): void {
  const r = validateSkill(`---\nname: ${name}\ndescription: d\n---\ncorps\n`, {});
  if (!r.ok) throw new Error(r.reason);
  upsertSkill(r.skill, { createdBy: "user" }, { now: T0 });
  activateSkill(name, { now: T0 });
}

test("active → stale au-delà de 30 jours sans usage (created_at si jamais utilisée), jamais avant", () => {
  seed("lc-a");
  assert.deepEqual(sweepSkillLifecycle({ now: days(30), halted: false }), { stale: [], archived: [] });
  assert.equal(getSkill("lc-a")?.status, "active");
  const r = sweepSkillLifecycle({ now: days(31), halted: false });
  assert.deepEqual(r.stale, ["lc-a"]);
  assert.equal(getSkill("lc-a")?.status, "stale");
  assert.ok(listAuditEvents(50).some((e) => e.kind === "skill.stale"));
});

test("un usage ramène stale → active et repousse l'échéance", () => {
  seed("lc-b");
  sweepSkillLifecycle({ now: days(31), halted: false });
  assert.equal(getSkill("lc-b")?.status, "stale");
  recordSkillView("lc-b", days(31));
  assert.equal(getSkill("lc-b")?.status, "active");
  assert.deepEqual(sweepSkillLifecycle({ now: days(61), halted: false }).stale, []);
  assert.deepEqual(sweepSkillLifecycle({ now: days(62), halted: false }).stale, ["lc-b"]);
});

test("stale → archived seulement avec skills.auto_archive.enabled ON ET halt levé, après 90 jours", () => {
  seed("lc-c");
  sweepSkillLifecycle({ now: days(31), halted: false });
  // Gate OFF (défaut) : jamais archivée, même très vieille.
  assert.deepEqual(sweepSkillLifecycle({ now: days(400), halted: false }).archived, []);
  assert.equal(getSkill("lc-c")?.status, "stale");

  setSetting(SKILLS_SETTING_KEYS.autoArchive, "true");
  try {
    // Gate ON mais halt posé : rien.
    assert.deepEqual(sweepSkillLifecycle({ now: days(400), halted: true }).archived, []);
    // Gate ON, halt levé, mais pas encore 90 jours : rien.
    assert.deepEqual(sweepSkillLifecycle({ now: days(90), halted: false }).archived, []);
    const r = sweepSkillLifecycle({ now: days(91), halted: false });
    assert.ok(r.archived.includes("lc-c"));
    const s = getSkill("lc-c")!;
    assert.equal(s.status, "archived");
    assert.equal(s.archived_at, days(91).toISOString());
    assert.match(s.archive_reason ?? "", /auto/);
  } finally {
    setSetting(SKILLS_SETTING_KEYS.autoArchive, "false");
  }
});

test("le halt global est lu par défaut (isAutonomyHalted) quand il n'est pas injecté", () => {
  seed("lc-halt");
  sweepSkillLifecycle({ now: days(31), halted: false });
  setSetting(SKILLS_SETTING_KEYS.autoArchive, "true");
  setAutonomyHalt(true, "test");
  try {
    assert.deepEqual(sweepSkillLifecycle({ now: days(400) }).archived, []);
    setAutonomyHalt(false, "test");
    assert.ok(sweepSkillLifecycle({ now: days(400) }).archived.includes("lc-halt"));
  } finally {
    setAutonomyHalt(false, "test");
    setSetting(SKILLS_SETTING_KEYS.autoArchive, "false");
  }
});

test("une skill épinglée n'est jamais ni stale ni archivée ; seuils réglables", () => {
  seed("lc-pin");
  pinSkill("lc-pin", true, { now: T0 });
  setSetting(SKILLS_SETTING_KEYS.autoArchive, "true");
  try {
    const r = sweepSkillLifecycle({ now: days(1000), halted: false });
    assert.equal(r.stale.includes("lc-pin"), false);
    assert.equal(r.archived.includes("lc-pin"), false);
    assert.equal(getSkill("lc-pin")?.status, "active");

    seed("lc-fast");
    setSetting(SKILLS_SETTING_KEYS.staleAfterDays, "2");
    assert.deepEqual(sweepSkillLifecycle({ now: days(3), halted: false }).stale, ["lc-fast"]);
    setSetting(SKILLS_SETTING_KEYS.staleAfterDays, "0"); // hors bornes ⇒ défaut 30
    seed("lc-default");
    assert.equal(sweepSkillLifecycle({ now: days(10), halted: false }).stale.includes("lc-default"), false);
  } finally {
    setSetting(SKILLS_SETTING_KEYS.autoArchive, "false");
    setSetting(SKILLS_SETTING_KEYS.staleAfterDays, "30");
  }
});

test("activation / restauration explicites : nouveau délai (jamais stale ni archivée dans le balayage qui suit)", () => {
  // Brouillon ancien activé tardivement : l'horloge part de l'activation, pas de created_at.
  const r = validateSkill("---\nname: lc-late\ndescription: d\n---\ncorps\n", {});
  if (!r.ok) throw new Error(r.reason);
  upsertSkill(r.skill, { createdBy: "user" }, { now: T0 });
  activateSkill("lc-late", { now: days(100) });
  assert.equal(sweepSkillLifecycle({ now: days(100), halted: false }).stale.includes("lc-late"), false);
  assert.equal(getSkill("lc-late")?.status, "active");
  assert.ok(sweepSkillLifecycle({ now: days(131), halted: false }).stale.includes("lc-late"));

  // Restauration d'une skill archivée de longue date, archivage auto ON : le GET /api/skills
  // (balayage) qui suit l'action ne la fait pas repasser active → stale → archived.
  seed("lc-restore");
  setSetting(SKILLS_SETTING_KEYS.autoArchive, "true");
  try {
    sweepSkillLifecycle({ now: days(31), halted: false });
    assert.ok(sweepSkillLifecycle({ now: days(200), halted: false }).archived.includes("lc-restore"));
    assert.equal(restoreSkill("lc-restore", { now: days(200) }).ok, true);
    const after = sweepSkillLifecycle({ now: days(200), halted: false });
    assert.equal(after.stale.includes("lc-restore"), false, "restaurée à l'instant : pas stale");
    assert.equal(after.archived.includes("lc-restore"), false, "restaurée à l'instant : pas ré-archivée");
    assert.equal(getSkill("lc-restore")?.status, "active");
    assert.equal(getSkill("lc-restore")?.last_used_at, days(200).toISOString());
    assert.ok(sweepSkillLifecycle({ now: days(231), halted: false }).stale.includes("lc-restore"));
  } finally {
    setSetting(SKILLS_SETTING_KEYS.autoArchive, "false");
  }
});
