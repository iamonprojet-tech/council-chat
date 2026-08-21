import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { db, setSetting } from "../db.ts";
import {
  isEngineEnabled,
  isEnginePlanApprovalEnabled,
  isEngineReviewEnabled,
  isEngineTelegramEnabled,
  selfAuditGovernanceError,
} from "./config.ts";

function clear(key: string): void {
  db.prepare("DELETE FROM settings WHERE key=?").run(key);
}

test("gates lot1: défauts OFF inchangés", () => {
  clear("engine.enabled");
  clear("engine.plan_approval.enabled");
  clear("engine.telegram.enabled");
  assert.equal(isEngineEnabled(), false);
  assert.equal(isEnginePlanApprovalEnabled(), false);
  assert.equal(isEngineTelegramEnabled(), false);
});

test("gates lot1: true/1 activent, valeurs inconnues fail-closed", () => {
  setSetting("engine.enabled", "true");
  assert.equal(isEngineEnabled(), true);
  setSetting("engine.enabled", "1");
  assert.equal(isEngineEnabled(), true);
  setSetting("engine.enabled", "yes");
  assert.equal(isEngineEnabled(), false);
  setSetting("engine.plan_approval.enabled", "1");
  assert.equal(isEnginePlanApprovalEnabled(), true);
  setSetting("engine.telegram.enabled", "false");
  assert.equal(isEngineTelegramEnabled(), false);
});

test("engine.review.enabled: défaut ON non migré", () => {
  clear("engine.review.enabled");
  assert.equal(isEngineReviewEnabled(), true);
  setSetting("engine.review.enabled", "false");
  assert.equal(isEngineReviewEnabled(), false);
});

test("auto-audit: refuse tant que moteur et juge humain ne sont pas tous deux actifs", () => {
  setSetting("engine.enabled", "false");
  setSetting("engine.plan_approval.enabled", "true");
  assert.match(selfAuditGovernanceError() ?? "", /moteur désactivé/);

  setSetting("engine.enabled", "true");
  setSetting("engine.plan_approval.enabled", "false");
  assert.match(selfAuditGovernanceError() ?? "", /juge humain requis/);

  setSetting("engine.plan_approval.enabled", "true");
  assert.equal(selfAuditGovernanceError(), null);
});
