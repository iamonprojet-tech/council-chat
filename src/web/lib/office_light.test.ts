import assert from "node:assert/strict";
import { test } from "node:test";
import { dayPhase, FLICKER_LEVELS, flicker, lanternsLit, sunUtc } from "./office_light.ts";

test("soleil de Paris : lever et coucher à quelques minutes près (éphémérides publiées)", () => {
  // 16 oct. 2026 : 8 h 12 / 18 h 59 (heure d'été) ; 21 juin : 5 h 47 / 21 h 58 ; 21 déc. : 8 h 42 / 16 h 56 (heure d'hiver).
  for (const [day, rise, set] of [["2026-10-16", 6 * 60 + 12, 16 * 60 + 59], ["2026-06-21", 3 * 60 + 47, 19 * 60 + 58], ["2026-12-21", 7 * 60 + 42, 15 * 60 + 56]] as const) {
    const s = sunUtc(new Date(`${day}T12:00:00Z`));
    assert.ok(Math.abs(s.rise - rise) <= 6 && Math.abs(s.set - set) <= 6, `${day} : ${s.rise} / ${s.set}`);
  }
});

test("moment du jour à l'heure de Paris, constant sur une tranche de 15 min", () => {
  const at = (iso: string): string => dayPhase(new Date(iso));
  assert.deepEqual(["07:30", "08:20", "13:00", "18:30", "19:15", "19:30", "23:00"].map((h) => at(`2026-10-16T${h}:00+02:00`)),
    ["nuit", "aube", "jour", "crepuscule", "crepuscule", "nuit", "nuit"]);
  // Hiver : la nuit tombe tôt ; été : il fait encore jour à 20 h.
  assert.equal(at("2026-12-10T18:00:00+01:00"), "nuit");
  assert.equal(at("2026-06-21T20:00:00+02:00"), "jour");
  for (const iso of ["2026-10-16T09:00:00+02:00", "2026-10-16T18:45:00+02:00"]) {
    const t0 = new Date(iso).getTime();
    assert.equal(new Set([0, 60_000, 899_999].map((d) => dayPhase(new Date(t0 + d)))).size, 1, iso);
  }
});

test("scintillement doux : niveaux bornés, au plus 3 allers-retours par seconde, figé sans animation", () => {
  assert.equal(flicker(null, 0), flicker(null, 3));
  for (let k = 0; k < 4; k++) {
    const lv = Array.from({ length: 120 * 60 }, (_, i) => flicker((i * 1000) / 60, k));
    assert.ok(lv.every((v) => v >= 0 && v < FLICKER_LEVELS) && new Set(lv).size > 1);
    // Retournements (montée puis descente ou l'inverse), comptés sur chaque fenêtre d'une seconde.
    const turns: number[] = [];
    let dir = 0;
    lv.forEach((v, i) => {
      if (i === 0 || v === lv[i - 1]) return;
      const d = Math.sign(v - lv[i - 1]);
      if (dir !== 0 && d !== dir) turns.push(i);
      dir = d;
    });
    for (const i of turns) assert.ok(turns.filter((j) => j >= i && j < i + 60).length <= 6, `lanterne ${k} : trop de retournements à ${i / 60} s`);
  }
  assert.notDeepEqual([0, 1, 2, 3].map((k) => flicker(5_000, k)), [0, 0, 0, 0].map(() => flicker(5_000, 0)), "une phase par lanterne");
});

test("lanternes allumées pour Halloween hors du jour seulement", () => {
  assert.deepEqual([["halloween", "nuit"], ["halloween", "aube"], ["halloween", "jour"], ["noel", "nuit"], [null, "nuit"]].map(([s, p]) => lanternsLit(s, p as never)), [true, true, false, false, false]);
});
