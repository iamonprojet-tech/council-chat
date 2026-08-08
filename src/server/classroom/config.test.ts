import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CLASSROOM_TEST_MAX_CALLS,
  validateClassroomConfig,
} from "./config.ts";

const available = { connectorAvailable: () => true };

describe("validateClassroomConfig", () => {
  it("exige deux juges indépendants", () => {
    const result = validateClassroomConfig({
      teachers: ["claude"],
      judges: ["gemini"],
      nProblems: 3,
      maxCalls: 6,
      test: true,
    }, available);

    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /2 juges/);
  });

  it("refuse qu'un connecteur soit professeur et juge", () => {
    const result = validateClassroomConfig({
      teachers: ["claude"],
      judges: ["claude", "gemini"],
      nProblems: 3,
      maxCalls: 9,
      test: true,
    }, available);

    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /professeur et juge/);
  });

  it("refuse un connecteur indisponible avant tout appel", () => {
    const result = validateClassroomConfig({
      teachers: ["claude"],
      judges: ["gemini", "kimi"],
      nProblems: 3,
      maxCalls: 9,
      test: true,
    }, {
      connectorAvailable: (id) => id !== "kimi",
    });

    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /kimi.*absent/);
  });

  it("déduplique les rôles, borne le canari et calcule le minimum exact", () => {
    const result = validateClassroomConfig({
      teachers: ["claude", "claude"],
      judges: ["gemini", "kimi", "gemini"],
      nProblems: 12,
      maxCalls: CLASSROOM_TEST_MAX_CALLS,
      test: true,
      skipTraining: false,
      skipEval: false,
    }, available);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.config.teachers, ["claude"]);
    assert.deepEqual(result.config.judges, ["gemini", "kimi"]);
    assert.equal(result.config.nProblems, 3);
    assert.equal(result.requiredCalls, 9);
    assert.equal(result.config.maxCalls, CLASSROOM_TEST_MAX_CALLS);
    assert.equal(result.config.skipTraining, true);
    assert.equal(result.config.skipEval, true);
  });

  it("refuse un plafond inférieur au cursus", () => {
    const result = validateClassroomConfig({
      teachers: ["claude", "codex"],
      judges: ["gemini", "kimi"],
      nProblems: 3,
      maxCalls: 11,
      test: true,
    }, available);

    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /entre 12/);
  });
});
