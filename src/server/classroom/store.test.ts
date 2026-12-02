// Tests pour le store classroom (schéma + CRUD + résumé).
//
// On force une DB SQLite temporaire via BOBY_DB_PATH AVANT l'import du store
// (sinon le `db.exec(CREATE TABLE…)` du module ciblerait la vraie DB de prod).

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-classroom-store-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const store = await import("./store.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("classroom store", () => {
  it("crée un run avec status pending et phase extract", () => {
    const run = store.createRun({
      name: "Test run",
      config: { teachers: ["claude", "codex"], judges: ["gemini"], budgetUsd: 1, nProblems: 5 },
    });
    assert.equal(run.status, "pending");
    assert.equal(run.phase, "extract");
    assert.equal(run.name, "Test run");
    assert.equal(run.config.teachers.length, 2);
    assert.equal(run.config.judges.length, 1);
    const fetched = store.getRun(run.id);
    assert.ok(fetched);
    assert.equal(fetched!.id, run.id);
  });

  it("update status + phase et accumule le coût", () => {
    const run = store.createRun({
      name: "r2",
      config: { teachers: ["c"], judges: ["j"], budgetUsd: 1, nProblems: 3 },
    });
    store.updateRunStatus(run.id, "running", { phase: "teachers" });
    store.addRunCost(run.id, 0.5);
    store.addRunCost(run.id, 0.25);
    const r = store.getRun(run.id)!;
    assert.equal(r.status, "running");
    assert.equal(r.phase, "teachers");
    assert.equal(r.costUsd, 0.75);
    assert.ok(r.startedAt); // posé via COALESCE quand status passe running
  });

  it("insère problèmes + réponses + jugements et calcule summary", () => {
    const run = store.createRun({
      name: "r3",
      config: { teachers: ["c"], judges: ["j"], budgetUsd: 1, nProblems: 3 },
    });
    store.insertProblem({
      id: "p1", runId: run.id, split: "train", source: "git",
      prompt: JSON.stringify([{ role: "user", content: "hi" }]),
    });
    store.insertProblem({
      id: "p2", runId: run.id, split: "holdout", source: "task",
      prompt: JSON.stringify([{ role: "user", content: "bye" }]),
    });
    const resp = store.insertResponse({
      runId: run.id, problemId: "p1", teacher: "claude",
      content: "answer", latencyMs: 100, costUsd: 0.001, error: null,
    });
    store.insertJudgment({
      runId: run.id, problemId: "p1", responseId: resp.id, judge: "gemini",
      score: 8, reasons: "good", raw: { detail: "ok" },
    });
    store.insertDataset({
      runId: run.id, kind: "sft", path: "/tmp/sft.jsonl", nRows: 42, sha256: null, meta: {},
    });
    store.insertAdapter({
      runId: run.id, stage: "sft", podPath: "/workspace/adapters/sft-1",
      config: {}, status: "pending", metrics: {}, startedAt: null, finishedAt: null,
    });
    store.insertEval({
      runId: run.id, setup: "qwen-sft", problemId: "p1", rating: 7.5,
      beatsBaseline: true, payload: { foo: 1 },
    });
    const sum = store.runSummary(run.id);
    assert.ok(sum);
    assert.equal(sum!.counts.problems, 2);
    assert.equal(sum!.counts.responses, 1);
    assert.equal(sum!.counts.judgments, 1);
    assert.equal(sum!.counts.datasets, 1);
    assert.equal(sum!.counts.adapters, 1);
    assert.equal(sum!.counts.evals, 1);
    // problèmes filtrés par split
    assert.equal(store.listProblems(run.id, "train").length, 1);
    assert.equal(store.listProblems(run.id, "holdout").length, 1);
    assert.equal(store.listProblems(run.id).length, 2);
    // beats_baseline survit l'aller-retour SQL booléen
    const evals = store.listEvals(run.id);
    assert.equal(evals.length, 1);
    assert.equal(evals[0].beatsBaseline, true);
  });

  it("INSERT OR IGNORE pour réponse en double (même run/problem/teacher)", () => {
    const run = store.createRun({
      name: "r4",
      config: { teachers: ["c"], judges: ["j"], budgetUsd: 1, nProblems: 3 },
    });
    store.insertProblem({
      id: "p10", runId: run.id, split: "train", source: "git",
      prompt: JSON.stringify([{ role: "user", content: "x" }]),
    });
    const original = store.insertResponse({
      runId: run.id, problemId: "p10", teacher: "claude",
      content: "v1", latencyMs: null, costUsd: null, error: null,
    });
    // Second insert avec mêmes coordonnées : doit être ignoré (pas de throw,
    // pas de duplication).
    const repeated = store.insertResponse({
      runId: run.id, problemId: "p10", teacher: "claude",
      content: "v2", latencyMs: null, costUsd: null, error: null,
    });
    assert.deepEqual(repeated, original);
    const responses = store.listResponses(run.id, "p10");
    assert.equal(responses.length, 1);
    assert.equal(responses[0].content, "v1");
  });
});
