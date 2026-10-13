import { strict as assert } from "node:assert";
import { test } from "node:test";

import { displayMissionIdentityBadge } from "./mission_identity_badge.ts";

test("badge UI: OFF / CANDIDATE / CONTRACT_ACTIVE", () => {
  assert.equal(displayMissionIdentityBadge("OFF"), "OFF");
  assert.equal(displayMissionIdentityBadge("CANDIDATE"), "CANDIDATE");
  assert.equal(displayMissionIdentityBadge("CONTRACT_ACTIVE"), "CONTRACT_ACTIVE");
});

test("badge UI: jamais VERIFIED sans pack déterministe", () => {
  assert.equal(displayMissionIdentityBadge("VERIFIED"), null);
  assert.equal(displayMissionIdentityBadge("verified"), null);
  assert.equal(displayMissionIdentityBadge(undefined), null);
  assert.equal(displayMissionIdentityBadge("UNKNOWN"), null);
});
