// Routines (spec 002) — persistance.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(mkdtempSync(join(tmpdir(), "boby-routines-store-")), "test.sqlite");

const store = await import("./store.ts");
import type { RoutineInput } from "./store.ts";

function sample(over: Partial<RoutineInput> = {}): RoutineInput {
  return {
    name: "Point du matin",
    cron: "0 8 * * *",
    tz: "Europe/Paris",
    action: { kind: "notify", text: "Bonjour" },
    deliverTelegram: true,
    deliverPush: false,
    enabled: true,
    nextRunAt: "2026-10-14T06:00:00.000Z",
    ...over,
  };
}

test("store: création, lecture, liste triée par nom", () => {
  store._resetForTest();
  const b = store.createRoutine(sample({ name: "Zèbre" }));
  const a = store.createRoutine(sample({ name: "abeille" }));
  assert.equal(store.getRoutine(a.id)?.name, "abeille");
  assert.deepEqual(store.listRoutines().map((r) => r.name), ["abeille", "Zèbre"]);
  assert.equal(b.deliverPush, false);
  assert.equal(b.lastRunAt, null);
});

test("store: update fusionne et conserve ce qui n'est pas patché", () => {
  store._resetForTest();
  const r = store.createRoutine(sample());
  const u = store.updateRoutine(r.id, { enabled: false, nextRunAt: null });
  assert.equal(u?.enabled, false);
  assert.equal(u?.nextRunAt, null);
  assert.equal(u?.cron, "0 8 * * *");
  assert.equal(store.updateRoutine("inconnu", { name: "x" }), null);
});

test("store: listDue ne renvoie que les routines activées et échues", () => {
  store._resetForTest();
  const due = store.createRoutine(sample({ name: "due", nextRunAt: "2026-10-13T06:00:00.000Z" }));
  store.createRoutine(sample({ name: "future", nextRunAt: "2026-10-13T07:00:00.000Z" }));
  store.createRoutine(sample({ name: "off", enabled: false, nextRunAt: "2026-10-13T06:00:00.000Z" }));
  store.createRoutine(sample({ name: "sans échéance", nextRunAt: null }));
  assert.deepEqual(store.listDue("2026-10-13T06:30:00.000Z").map((r) => r.id), [due.id]);
});

test("store: setNextRun pose l'échéance et la date du dernier run", () => {
  store._resetForTest();
  const r = store.createRoutine(sample());
  store.setNextRun(r.id, "2026-10-15T06:00:00.000Z", "2026-10-14T06:00:00.000Z");
  const g = store.getRoutine(r.id);
  assert.equal(g?.nextRunAt, "2026-10-15T06:00:00.000Z");
  assert.equal(g?.lastRunAt, "2026-10-14T06:00:00.000Z");
  store.setNextRun(r.id, null);
  assert.equal(store.getRoutine(r.id)?.nextRunAt, null);
  assert.equal(store.getRoutine(r.id)?.lastRunAt, "2026-10-14T06:00:00.000Z", "lastRunAt inchangé");
});

test("store: runs — cycle de vie, troncature et suppression en cascade", () => {
  store._resetForTest();
  const r = store.createRoutine(sample());
  const run = store.startRun(r.id, "manual");
  assert.equal(run.status, "running");
  const done = store.finishRun(run.id, "ok", "x".repeat(store.MAX_OUTPUT_CHARS + 50), null);
  assert.equal(done?.status, "ok");
  assert.equal(done?.output?.length, store.MAX_OUTPUT_CHARS);
  assert.ok(done?.finishedAt);
  store.finishRun(store.startRun(r.id, "schedule").id, "error", null, "boom");
  const runs = store.listRuns(r.id);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, "error", "tri décroissant : le plus récent d'abord");
  assert.equal(store.deleteRoutine(r.id), true);
  assert.equal(store.deleteRoutine(r.id), false);
  assert.deepEqual(store.listRuns(r.id), []);
});
