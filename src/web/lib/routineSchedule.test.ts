import assert from "node:assert/strict";
import { test } from "node:test";
import { routineCron, describeRoutineSchedule, formatRoutineDate } from "./routineSchedule.ts";
import { nextRuns, parseCron } from "../../server/routines/cron.ts";
test("planning sans cron : lundi, jours ouvrés, quotidien et saisies invalides", () => {
  assert.equal(routineCron("1", "08:00"), "0 8 * * 1");
  assert.equal(routineCron("1-5", "17:30"), "30 17 * * 1-5");
  assert.equal(routineCron("*", "00:00"), "0 0 * * *");
  for (const time of ["", "25:00", "08:60"]) assert.equal(routineCron("1", time), null);
  assert.equal(routineCron("bad", "08:00"), null);
  assert.equal(describeRoutineSchedule("0 8 * * 1"), "Tous les lundis à 08:00");
  assert.equal(describeRoutineSchedule("30 17 * * 1-5"), "Du lundi au vendredi à 17:30");
  assert.equal(describeRoutineSchedule("0 8 * * *"), "Tous les jours à 08:00");
  assert.equal(describeRoutineSchedule("*/5 * * * *"), "Planning personnalisé : */5 * * * *");
});
test("les lundis restent à 8 h de Paris au changement d'heure", () => {
  const next = nextRuns(parseCron(routineCron("1", "08:00")!), new Date("2026-10-18T00:00:00Z"), "Europe/Paris", 3);
  assert.deepEqual(next.map(d => d.toISOString()), ["2026-10-19T06:00:00.000Z", "2026-10-26T07:00:00.000Z", "2026-11-02T07:00:00.000Z"]);
  for (const d of next) assert.match(formatRoutineDate(d.toISOString(), "Europe/Paris"), /08:00/);
  assert.match(formatRoutineDate(next[0].toISOString(), "America/New_York"), /02:00/);
  assert.equal(formatRoutineDate(null, "Europe/Paris"), "—");
  assert.equal(formatRoutineDate("bad", "Europe/Paris"), "—");
});

test("routineParts : relit ce que routineCron a écrit, refuse un planning personnalisé", async () => {
  const { routineParts, routineCron } = await import("./routineSchedule.ts");
  assert.deepEqual(routineParts(routineCron("1-5", "08:05")!), { day: "1-5", time: "08:05" });
  assert.equal(routineParts("*/5 * * * *"), null);
});
