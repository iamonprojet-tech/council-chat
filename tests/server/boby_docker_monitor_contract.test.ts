// Contrat du chemin installé : dépendances enregistrées, aucun appel système réel.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCENARIO = process.env.BOBY_MONITOR_CONTRACT_SCENARIO;
const INVOCATION = "a".repeat(32);
const HELPER = fileURLToPath(new URL("../../deploy/libexec/boby-docker-monitor.mjs", import.meta.url));
const cases: Record<string, string | null> = {
  "production-watchdog": null,
  "notify-missing": "systemd_notify_environment_invalid",
  "not-root": "root_required",
  "readiness-failure": "full_readiness_verify_failed",
  "readiness-json": "full_readiness_output_invalid",
  "readiness-null": "full_readiness_output_invalid",
  "notify-failure": "systemd_notify_failed",
  "query-failure": "docker_monitor_query_failed",
  "query-malformed": "docker_monitor_output_invalid",
  "query-duplicate": "docker_monitor_output_invalid",
  "query-incomplete": "docker_monitor_output_invalid",
  "arguments": "arguments_invalid",
  "internal-error": "internal_error",
};

if (SCENARIO) {
  assert.ok(Object.hasOwn(cases, SCENARIO));
  const calls: Array<{ command: string; args: string[]; options: { env: Record<string, string>; timeout: number } }> = [];
  let stdout = "";
  let stderr = "";
  let waits = 0;
  mock.method(process, "getuid", () => SCENARIO === "not-root" ? 1000 : 0);
  mock.method(process.stdout, "write", (chunk: unknown) => { stdout += String(chunk); return true; });
  mock.method(process.stderr, "write", (chunk: unknown) => { stderr += String(chunk); return true; });
  mock.method(Atomics, "wait", () => {
    waits += 1;
    if (waits === 7) process.emit("SIGINT");
    return "timed-out";
  });
  mock.module("node:child_process", {
    namedExports: {
      spawnSync(command: string, args: string[], options: { env: Record<string, string>; timeout: number }) {
        calls.push({ command, args, options });
        const result = { status: 0, signal: null, error: undefined as Error | undefined, stdout: "", stderr: "" };
        if (command === "/usr/bin/node") {
          assert.deepEqual(args, ["--jitless", "/usr/local/libexec/boby/boby-docker-ready.mjs", "verify"]);
          if (SCENARIO === "internal-error") throw new Error("fixture failure");
          if (SCENARIO === "readiness-failure") result.error = new Error("fixture spawn failure");
          result.stdout = SCENARIO === "readiness-json" ? "invalid json"
            : SCENARIO === "readiness-null" ? "null"
            : JSON.stringify({ component: "boby-docker-ready", operation: "verify", result: INVOCATION });
        } else if (command === "/usr/bin/systemd-notify") {
          if (SCENARIO === "notify-failure") result.status = 1;
          assert.equal(options.timeout, 1000);
          assert.equal(options.env.NOTIFY_SOCKET, "/run/fixture-notify");
          assert.equal(options.env.WATCHDOG_USEC, "10000000");
          assert.equal(options.env.UNRELATED_FIXTURE, undefined);
        } else if (command === "/usr/bin/setpriv") {
          assert.deepEqual(args.slice(0, 4), ["--reuid=2001", "--regid=2001", "--init-groups", "/usr/bin/env"]);
          assert.ok(args.includes("HOME=/var/lib/boby-docker-home"));
          assert.ok(args.includes("XDG_RUNTIME_DIR=/run/user/2001"));
          assert.ok(args.includes("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus"));
          assert.ok(args.includes("/usr/bin/systemctl"));
          assert.ok(args.includes("--user"));
          assert.ok(args.includes("boby-docker.service"));
          if (SCENARIO === "query-failure") result.status = 3;
          result.stdout = `InvocationID=${INVOCATION}\nActiveState=active\nSubState=running\nMainPID=4242\n`;
          if (SCENARIO === "query-malformed") result.stdout = "invalid\n";
          if (SCENARIO === "query-duplicate") result.stdout += "MainPID=42\n";
          if (SCENARIO === "query-incomplete") result.stdout = `InvocationID=${INVOCATION}\n`;
        } else {
          assert.fail(`commande non simulée : ${command}`);
        }
        assert.equal(options.env.UNRELATED_FIXTURE, undefined);
        assert.equal(options.env.PATH, "/usr/sbin:/usr/bin:/sbin:/bin");
        return result;
      },
    },
  });
  process.argv = [process.execPath, HELPER, SCENARIO === "arguments" ? "unknown" : "run"];
  process.env.UNRELATED_FIXTURE = "must-not-propagate";
  process.env.WATCHDOG_USEC = "10000000";
  if (SCENARIO !== "notify-missing") process.env.NOTIFY_SOCKET = "/run/fixture-notify";
  await import("../../deploy/libexec/boby-docker-monitor.mjs");
  const exitCode = process.exitCode;
  process.exitCode = 0;
  mock.restoreAll();
  if (cases[SCENARIO] === null) {
    assert.equal(exitCode, undefined);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), { component: "boby-docker-monitor", result: INVOCATION });
    assert.equal(calls.filter((call) => call.command === "/usr/bin/setpriv").length, 7);
    assert.equal(calls.filter((call) => call.command === "/usr/bin/node").length, 2);
    const notifications = calls.filter((call) => call.command === "/usr/bin/systemd-notify");
    assert.equal(notifications.length, 5);
    assert.ok(notifications[0]!.args.includes("--ready"));
    assert.ok(notifications.slice(1).every((call) => call.args.includes("WATCHDOG=1")));
    assert.equal(waits, 7);
  } else {
    assert.equal(exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(JSON.parse(stderr).reason, cases[SCENARIO]);
    if (["not-root", "arguments"].includes(SCENARIO)) assert.equal(calls.length, 0);
    if (SCENARIO.startsWith("readiness-") || SCENARIO === "notify-missing") {
      assert.equal(calls.some((call) => call.command === "/usr/bin/systemd-notify"), false);
    }
  }
} else {
  for (const scenario of Object.keys(cases)) {
    test(`moniteur installé : ${scenario}`, () => {
      const result = spawnSync(process.execPath, [
        "--experimental-test-module-mocks", fileURLToPath(import.meta.url),
      ], {
        env: { PATH: "/usr/bin:/bin", BOBY_MONITOR_CONTRACT_SCENARIO: scenario, NODE_NO_WARNINGS: "1" },
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}
