import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCENARIO_ENV = "BOBY_FAKE_CONNECTOR_SCENARIO";
const scenario = process.env[SCENARIO_ENV];

function executable(path: string, source: string): string {
  writeFileSync(path, source, { mode: 0o700 });
  return path;
}

async function collect(iterable: AsyncIterable<{ delta: string; thinking?: string }>) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

async function runScenario(name: string): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "boby-fake-connector-" + name + "-"));
  const controller = new AbortController();
  try {
    if (name === "grok") {
      process.env.GROK_CLI = executable(join(scratch, "grok"), "#!/bin/sh\nprintf 'grok local'\n");
      const { GrokApiConnector } = await import("../../src/server/connectors/grok_api.ts");
      const connector = new GrokApiConnector();
      const handle = await connector.sendMessage({ prompt: "test", history: [], signal: controller.signal });
      assert.equal((handle.internal as { signal?: AbortSignal }).signal, controller.signal);
      assert.deepEqual(await collect(connector.fetchReply(handle)), [{ delta: "grok local" }]);
      return;
    }
    if (name === "claude") {
      process.env.CLAUDE_CLI = executable(join(scratch, "claude"), [
        "#!/bin/sh",
        "cat >/dev/null",
        "printf '%s\\n' '{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"claude local\"}}}'",
        "",
      ].join("\n"));
      const { ClaudeCliConnector } = await import("../../src/server/connectors/claude-cli.ts");
      const connector = new ClaudeCliConnector();
      const handle = await connector.sendMessage({ prompt: "test", history: [], signal: controller.signal });
      assert.equal((handle.internal as { signal?: AbortSignal }).signal, controller.signal);
      assert.deepEqual(await collect(connector.fetchReply(handle)), [{ delta: "claude local" }]);
      return;
    }
    if (name === "kimi") {
      process.env.KIMI_CLI = executable(join(scratch, "kimi"), [
        "#!/bin/sh",
        "if [ \"$1\" = --help ]; then printf '%s\\n' '--print --input-format --output-format'; exit 0; fi",
        "cat >/dev/null",
        "printf '%s\\n' '{\"role\":\"assistant\",\"content\":[{\"type\":\"think\",\"text\":\"raison locale\"},{\"type\":\"text\",\"text\":\"kimi local\"}]}'",
        "",
      ].join("\n"));
      const { KimiCliConnector } = await import("../../src/server/connectors/kimi-cli.ts");
      const connector = new KimiCliConnector();
      const handle = await connector.sendMessage({ prompt: "test", history: [], signal: controller.signal });
      assert.equal((handle.internal as { signal?: AbortSignal }).signal, controller.signal);
      assert.deepEqual(await collect(connector.fetchReply(handle)), [{
        delta: "kimi local",
        thinking: "raison locale",
      }]);
      return;
    }
    if (name === "gemini") {
      process.env.GEMINI_CLI = executable(join(scratch, "agy"), [
        "#!/bin/sh",
        "case \"$1\" in",
        "  --version) echo 'agy 1.0.6' ;;",
        "  models) printf 'gemini-4-hydrogen-low\\tGemini local\\n' ;;",
        "  *) printf 'gemini local' ;;",
        "esac",
        "",
      ].join("\n"));
      const { GeminiCliConnector } = await import("../../src/server/connectors/gemini-cli.ts");
      const connector = new GeminiCliConnector();
      const handle = await connector.sendMessage({ prompt: "test", history: [], signal: controller.signal });
      assert.equal((handle.internal as { signal?: AbortSignal }).signal, controller.signal);
      assert.deepEqual(await collect(connector.fetchReply(handle)), [{ delta: "gemini local" }]);
      assert.equal((await connector.healthCheck()).ok, true);
      return;
    }
    throw new Error("scénario inconnu: " + name);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (scenario) {
  test("connecteur CLI factice: " + scenario, async () => {
    await runScenario(scenario);
  });
} else {
  test("les quatre connecteurs propagent le signal via des exécutables locaux", () => {
    const file = fileURLToPath(import.meta.url);
    for (const name of ["grok", "claude", "kimi", "gemini"]) {
      const home = mkdtempSync(join(tmpdir(), "boby-fake-connector-home-" + name + "-"));
      try {
        const child = spawnSync(process.execPath, ["--experimental-strip-types", file], {
          cwd: process.cwd(),
          encoding: "utf8",
          timeout: 15_000,
          env: {
            ...process.env,
            [SCENARIO_ENV]: name,
            HOME: home,
            NODE_ENV: "test",
          },
        });
        assert.equal(
          child.status,
          0,
          name + " a échoué\nstdout:\n" + child.stdout + "\nstderr:\n" + child.stderr,
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });
}
