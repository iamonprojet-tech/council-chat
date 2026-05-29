// Test isolation des logs : log() écrit dans BOBY_LOG_DIR (pas dans data/logs
// de prod). Empêche la régression de pollution des logs prod par les tests.

import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-logger-"));
process.env.BOBY_LOG_DIR = TMP;

const { log } = await import("./logger.ts");

describe("logger — isolation BOBY_LOG_DIR", () => {
  it("écrit dans BOBY_LOG_DIR, pas dans data/logs prod", () => {
    log("event", { msg: "test-isolation-marker-xyz" });
    const files = readdirSync(TMP).filter((f) => f.endsWith(".jsonl"));
    assert.ok(files.length >= 1, "un fichier .jsonl doit exister dans le dir temp");
    const content = readFileSync(join(TMP, files[0]!), "utf8");
    assert.match(content, /test-isolation-marker-xyz/);
  });
});
