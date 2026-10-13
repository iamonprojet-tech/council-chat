// Spec 007 — colonnes guard_level / guard_reason et statut guard_stopped (agentic_runs).

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-store-guard-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const store = await import("./store.ts");
const engineStore = await import("../engine/store.ts");
const { db } = await import("../db.ts");

describe("agentic store — garde-fou (spec 007)", () => {
  beforeEach(() => store._resetForTest());

  it("migration : les colonnes existent sur agentic_runs et engine_runs", () => {
    for (const table of ["agentic_runs", "engine_runs"]) {
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
      assert.ok(cols.includes("guard_level"), `${table}.guard_level`);
      assert.ok(cols.includes("guard_reason"), `${table}.guard_reason`);
    }
  });

  it("createRun : palier null ; updateRun persiste palier + motif ; guard_stopped est un statut valide et filtrable", () => {
    const r = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
    assert.equal(r.guard_level, null);
    assert.equal(r.guard_reason, null);
    store.updateRun(r.id, { guard_level: "constrained", guard_reason: "erreurs d'outil consécutives (5)" });
    let got = store.getRun(r.id)!;
    assert.equal(got.guard_level, "constrained");
    assert.equal(got.guard_reason, "erreurs d'outil consécutives (5)");
    store.updateRun(r.id, { status: "guard_stopped", guard_level: "stopped", guard_reason: null, finished_at: "2026-10-13T00:00:00.000Z" });
    got = store.getRun(r.id)!;
    assert.equal(got.status, "guard_stopped");
    assert.equal(got.guard_level, "stopped");
    assert.equal(got.guard_reason, null);
    assert.equal(store.listRuns("bibi", 10, { status: "guard_stopped" }).length, 1);
    assert.equal(store.countRuns("bibi", "guard_stopped"), 1);
  });

  it("engine store : updateEngineRun persiste guard_level / guard_reason", () => {
    engineStore._resetForTest();
    const run = engineStore.createEngineRun({ conversation_id: "conv-guard", goal: "g" });
    assert.equal(run.guard_level, null);
    engineStore.updateEngineRun(run.id, { guard_level: "steering", guard_reason: "75 % du plafond $ de la mission (6.00 $) atteint" });
    const got = engineStore.getEngineRun(run.id)!;
    assert.equal(got.guard_level, "steering");
    assert.equal(got.guard_reason, "75 % du plafond $ de la mission (6.00 $) atteint");
    assert.throws(() => engineStore.updateEngineRun(run.id, { guard_bidon: 1 } as never), /champ non autorisé/);
  });
});
