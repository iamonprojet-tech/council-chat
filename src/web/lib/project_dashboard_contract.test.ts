import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../components/ProjectDashboard.tsx", import.meta.url), "utf8");

test("ProjectDashboard sépare détails, logs Mission et restauration", () => {
  assert.match(source, /view:\s*"logs"/);
  assert.match(source, /Mission liée/);
  assert.match(source, /latest_mission/);
  assert.match(source, /Projets archivés/);
  assert.match(source, /Restaurer/);
  assert.match(source, /archiveProject\(project\.id, false\)/);
});
