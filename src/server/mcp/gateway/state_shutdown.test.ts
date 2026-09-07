import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`le cleanup MCP laisse le coordinateur terminer : ${signal}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "boby-mcp-shutdown-owner-"));
    const moduleUrl = new URL("./state.ts", import.meta.url).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      await import(${JSON.stringify(moduleUrl)});
      process.on(${JSON.stringify(signal)}, () => {
        setTimeout(() => { process.stdout.write("DRAINED\\n"); process.exit(23); }, 100);
      });
      setInterval(() => {}, 1000);
      process.stdout.write("READY\\n");
    `], {
      env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", HOME: root,
        BOBY_DB_PATH: join(root, "test.sqlite"), BOBY_DATA_ROOT: root,
        BOBY_KEYCHAIN_FILE: join(root, "keychain.json"), BOBY_LOG_DIR: root },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    const closed = once(child, "close");
    const deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      while (!stdout.includes("READY") && child.exitCode === null && child.signalCode === null) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.match(stdout, /READY/, stderr);
      child.kill(signal);
      const [code, exitSignal] = await closed;
      assert.equal(exitSignal, null, stderr);
      assert.equal(code, 23, "seul le coordinateur doit choisir la sortie après son drain");
      assert.match(stdout, /DRAINED/);
    } finally {
      clearTimeout(deadline);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
      rmSync(root, { recursive: true, force: true });
    }
  });
}
