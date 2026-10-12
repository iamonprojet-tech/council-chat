import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "node:test";
import complete from "../../scripts/test-tap-reporter.mjs";
import strict from "../../scripts/no-skip-test-reporter.mjs";

async function collect(reporter, source) {
  let output = "";
  for await (const part of reporter(source)) output += part;
  return output;
}

// run() needs a standalone process: invoking it inside a test worker silently
// suppresses the nested tests. Every scenario below asserts two real results.
const cases = ["failure", "complete", "skipped", "todo", "count", "invalid"];
for (const kind of cases) {
  const root = mkdtempSync(join(tmpdir(), "boby-reporters-"));
  const file = join(root, "fixture.test.mjs");
  const previous = process.env.BOBY_NO_SKIP_EXPECTED_TESTS;
  try {
    process.env.BOBY_NO_SKIP_EXPECTED_TESTS = kind === "count" ? "3" : kind === "invalid" ? "invalid" : "2";
    const last = kind === "failure"
      ? "test('last',()=>{throw Error('expected-last-failure')});"
      : kind === "skipped" ? "test.skip('last',()=>{});"
      : kind === "todo" ? "test.todo('last',()=>{});"
      : "test('last',()=>{});";
    writeFileSync(file, "import{test}from'node:test';test('first',()=>{});" + last);
    const stream = run({ files: [file], concurrency: 1, timeout: 3000 });
    if (kind === "skipped" || kind === "todo") {
      await assert.rejects(collect(strict, stream), /NO_SKIP_REPORTER_VIOLATION expected=2 completed=2 incomplete=last$/u);
    } else if (kind === "count" || kind === "invalid") {
      const expected = kind === "count" ? "3" : "null";
      await assert.rejects(collect(strict, stream), new RegExp(`NO_SKIP_REPORTER_VIOLATION expected=${expected} completed=2 incomplete=none$`, "u"));
    } else {
      const output = await collect(kind === "failure" ? complete : strict, stream);
      assert.match(output, /^# tests 2$/mu);
      assert.match(output, new RegExp(`^# fail ${kind === "failure" ? 1 : 0}$`, "mu"));
      if (kind === "failure") assert.match(output, /expected-last-failure/u);
    }
  } finally {
    if (previous === undefined) delete process.env.BOBY_NO_SKIP_EXPECTED_TESTS;
    else process.env.BOBY_NO_SKIP_EXPECTED_TESTS = previous;
    rmSync(root, { recursive: true, force: true });
  }
}
process.stdout.write(JSON.stringify({ status: "PASS", cases, events: "real node:test runs" }) + "\n");
