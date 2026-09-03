import { test } from "node:test";
import assert from "node:assert/strict";
import { projectStatusForEngineStatus } from "./engine_projection.ts";

test("projectStatusForEngineStatus projette toute la machine d'états Mission", () => {
  const transitions = [
    ["created", "planning"],
    ["planning", "planning"],
    ["awaiting_plan_approval", "planning"],
    ["executing", "building"],
    ["reviewing", "review"],
    ["delivering", "review"],
    ["done", "review"],
    ["aborted", "cancelled"],
    ["error", "failed"],
    ["interrupted", "failed"],
  ] as const;

  for (const [missionStatus, expectedProjectStatus] of transitions) {
    assert.equal(
      projectStatusForEngineStatus(missionStatus),
      expectedProjectStatus,
      `${missionStatus} → ${expectedProjectStatus}`,
    );
  }
});
