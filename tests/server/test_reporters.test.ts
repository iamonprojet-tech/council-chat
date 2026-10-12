import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("reporters preserve the last failure and reject incomplete real runs", { timeout: 25_000 }, () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.BOBY_ISTANBUL_CHILD_REPORT;
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("./test_reporters_probe.mjs", import.meta.url))], {
    env, encoding: "utf8", timeout: 20_000,
  });
  assert.equal(child.status, 0, child.stderr + child.stdout);
  const receipt = child.stdout.split("\n").find((line) => line.startsWith('{"status":'));
  assert.ok(receipt, "missing real-run receipt");
  assert.deepEqual(JSON.parse(receipt), {
    status: "PASS", cases: ["failure", "complete", "skipped", "todo", "count", "invalid"], events: "real node:test runs",
  });
});
