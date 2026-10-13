// Routines (spec 002) — parseur cron + prochaine occurrence en fuseau.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCron, CronError, nextRun, nextRuns, cronMatches, isValidTimeZone, zonedParts } from "./cron.ts";

const PARIS = "Europe/Paris";

test("cron: parse listes, plages et pas", () => {
  const s = parseCron("*/15 9-18 * * 1-5");
  assert.deepEqual([...s.minute], [0, 15, 30, 45]);
  assert.deepEqual([...s.hour], [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.equal(s.domAny, true);
  assert.equal(s.dowAny, false);
  assert.deepEqual([...s.dow], [1, 2, 3, 4, 5]);
  const t = parseCron("5,35 8 1,15 */3 7");
  assert.deepEqual([...t.minute], [5, 35]);
  assert.deepEqual([...t.dom], [1, 15]);
  assert.deepEqual([...t.month], [1, 4, 7, 10]);
  assert.deepEqual([...t.dow], [0], "7 = dimanche normalisé en 0");
  assert.deepEqual([...parseCron("10/20 * * * *").minute], [10, 30, 50], "pas depuis une valeur");
});

test("cron: rejette les expressions invalides", () => {
  for (const bad of ["* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "a * * * *", "5-1 * * * *", "*/0 * * * *", "1/2/3 * * * *", "", "* * * * * *"]) {
    assert.throws(() => parseCron(bad), CronError, `devrait rejeter « ${bad} »`);
  }
});

test("cron: zonedParts donne l'heure murale de Paris", () => {
  const p = zonedParts(new Date("2026-10-13T06:00:00Z"), PARIS);
  assert.deepEqual(p, { minute: 0, hour: 8, dom: 13, month: 10, dow: 2 }, "13 octobre 2026 = mardi, 08:00 CEST");
});

test("cron: nextRun quotidien à 8 h Paris", () => {
  const spec = parseCron("0 8 * * *");
  const n = nextRun(spec, new Date("2026-10-13T06:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-10-14T06:00:00.000Z", "strictement après l'instant courant");
  assert.equal(cronMatches(spec, n as Date, PARIS), true);
});

test("cron: nextRun traverse le passage à l'heure d'hiver (25 octobre 2026)", () => {
  const spec = parseCron("0 8 * * *");
  const n = nextRun(spec, new Date("2026-10-24T06:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-10-25T07:00:00.000Z", "08:00 CET = 07:00Z après le changement d'heure");
});

test("cron: sémantique OU entre jour du mois et jour de semaine", () => {
  const spec = parseCron("0 0 1 * 1");
  const n = nextRun(spec, new Date("2026-10-13T06:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-10-18T22:00:00.000Z", "lundi 19 octobre 00:00 CEST avant le 1er novembre");
});

test("cron: nextRun renvoie null pour une date impossible", () => {
  assert.equal(nextRun(parseCron("0 0 31 2 *"), new Date("2026-10-13T06:00:00Z"), PARIS), null);
});

test("cron: nextRuns enchaîne les occurrences", () => {
  const list = nextRuns(parseCron("*/30 * * * *"), new Date("2026-10-13T06:05:00Z"), "UTC", 3).map((d) => d.toISOString());
  assert.deepEqual(list, ["2026-10-13T06:30:00.000Z", "2026-10-13T07:00:00.000Z", "2026-10-13T07:30:00.000Z"]);
});

test("cron: le saut au jour suivant respecte un jour de 23 h (finding Codex, heure d'été 2026)", () => {
  // Dimanche 29 mars 2026 ne dure que 23 h à Paris. `0 0 * * 1` depuis dimanche
  // 00:00 CET doit tomber lundi 30 mars 00:00 CEST = 29 mars 22:00Z, pas le 5 avril.
  const n = nextRun(parseCron("0 0 * * 1"), new Date("2026-03-28T23:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-03-29T22:00:00.000Z");
});

test("cron: le saut au jour suivant respecte un jour de 25 h (heure d'hiver 2026)", () => {
  // Dimanche 25 octobre 2026 dure 25 h. Depuis dimanche 00:00 CEST → lundi 26 octobre 00:00 CET.
  const n = nextRun(parseCron("0 0 * * 1"), new Date("2026-10-24T22:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-10-25T23:00:00.000Z");
});

test("cron: `*/n` dans les jours reste un joker pour la règle OU (finding Codex)", () => {
  const spec = parseCron("0 8 */1 * 1-5");
  assert.equal(spec.domAny, true);
  assert.equal(cronMatches(spec, new Date("2026-10-17T06:00:00Z"), PARIS), false, "samedi 17 octobre exclu");
  assert.equal(cronMatches(spec, new Date("2026-10-16T06:00:00Z"), PARIS), true, "vendredi 16 octobre inclus");
});

test("cron: `*/2` sur le jour ne couvre que les jours impairs (finding Codex #192)", () => {
  const spec = parseCron("0 8 */2 * *");
  assert.equal(spec.domAny, true);
  assert.equal(cronMatches(spec, new Date("2026-10-14T06:00:00Z"), PARIS), false, "14 octobre exclu");
  assert.equal(cronMatches(spec, new Date("2026-10-15T06:00:00Z"), PARIS), true, "15 octobre inclus");
  const n = nextRun(spec, new Date("2026-10-13T06:00:00Z"), PARIS);
  assert.equal(n?.toISOString(), "2026-10-15T06:00:00.000Z", "après le 13, le prochain jour impair est le 15, pas le 14");
  // Deux champs restreints : OU Vixie conservé.
  assert.equal(cronMatches(parseCron("0 8 15 * 1"), new Date("2026-10-15T06:00:00Z"), PARIS), true, "jeudi 15 : jour du mois suffit");
  assert.equal(cronMatches(parseCron("0 8 15 * 1"), new Date("2026-10-19T06:00:00Z"), PARIS), true, "lundi 19 : jour de semaine suffit");
});

test("cron: isValidTimeZone", () => {
  assert.equal(isValidTimeZone(PARIS), true);
  assert.equal(isValidTimeZone("Mars/Olympus"), false);
});
