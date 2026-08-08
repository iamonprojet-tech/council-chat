import assert from "node:assert/strict";
import { test } from "node:test";

import { buildKimiCliEnv } from "./kimi-cli.ts";

const PROVIDER_KEYS = [
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "OPENROUTER_API_KEY",
] as const;

test("Kimi reçoit un environnement OAuth-only sans clé provider", () => {
  const previous = new Map<string, string | undefined>();
  for (const key of PROVIDER_KEYS) {
    previous.set(key, process.env[key]);
    process.env[key] = `secret-${key}`;
  }

  try {
    const env = buildKimiCliEnv();
    for (const key of PROVIDER_KEYS) {
      assert.equal(env[key], undefined, `${key} ne doit jamais être transmis au CLI`);
    }
    assert.equal(env.KIMI_DISABLE_TELEMETRY, "1");
    assert.equal(env.KIMI_CODE_NO_AUTO_UPDATE, "1");
    assert.equal(env.KIMI_DISABLE_CRON, "1");
  } finally {
    for (const key of PROVIDER_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
