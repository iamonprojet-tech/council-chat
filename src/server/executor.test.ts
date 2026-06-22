import { strict as assert } from "node:assert";
import { test } from "node:test";

import { buildExecutorSpawnCommand, isHostExecutorAllowed } from "./executor.ts";

test("buildExecutorSpawnCommand: Linux lance la commande directe", () => {
  const r = buildExecutorSpawnCommand("codex", ["exec"], {
    platform: "linux",
    caffeinateExists: false,
  });
  assert.deepEqual(r, { cmd: "codex", args: ["exec"], sleepProtected: false });
});

test("buildExecutorSpawnCommand: macOS garde caffeinate si disponible", () => {
  const r = buildExecutorSpawnCommand("claude", ["--print", "hi"], {
    platform: "darwin",
    caffeinateExists: true,
  });
  assert.equal(r.cmd, "/usr/bin/caffeinate");
  assert.deepEqual(r.args, ["-dimsu", "claude", "--print", "hi"]);
  assert.equal(r.sleepProtected, true);
});


test("isHostExecutorAllowed: autorise hors production", () => {
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "development" }), true);
  assert.equal(isHostExecutorAllowed({}), true);
});

test("isHostExecutorAllowed: bloque production sans override explicite", () => {
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "production" }), false);
  assert.equal(
    isHostExecutorAllowed({
      NODE_ENV: "production",
      BOBY_EXECUTOR_ALLOW_HOST_IN_PROD: "1",
    }),
    true,
  );
});
