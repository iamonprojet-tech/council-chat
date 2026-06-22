import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildGitLogArgs } from "./indexer.ts";

test("buildGitLogArgs: construit des argv git sans shell string", () => {
  assert.deepEqual(buildGitLogArgs('/tmp/repo" tricky', 7), [
    "-C",
    '/tmp/repo" tricky',
    "log",
    "--all",
    "--no-merges",
    "-n",
    "7",
    "--pretty=format:%H%x1f%ai%x1f%an%x1f%s%x1f%b%x1e",
  ]);
});
