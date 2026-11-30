// Chemins installés : dépendances enregistrées, aucune opération privilégiée réelle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mockModuleOptions } from "../../src/server/test_helpers/mock_module_exports.ts";

const SCENARIO = process.env.BOBY_LIBEXEC_CONTRACT;
const INVOCATION = "a".repeat(32);
const BOOT_ID = randomUUID();
const cases: Record<string, string | null> = {
  "ready-start-error": "docker_start_failed",
  "ready-start-signal": "docker_start_failed",
  "ready-root-invalid": "runtime_root_policy_invalid",
  "ready-timeout-internal": "docker_readiness_timeout",
  "ready-app-client-refused": "docker_readiness_timeout",
  "ready-app-uid": "app_uid_required",
  "ready-arguments": "arguments_invalid",
  "failure-user-manager": null,
  "failure-user-query-error": "systemd_query_failed",
  "failure-internal": "internal_error",
};

if (SCENARIO) {
  assert.ok(Object.hasOwn(cases, SCENARIO));
  const readiness = SCENARIO.startsWith("ready-");
  const appClient = SCENARIO === "ready-app-client-refused";
  const root = readiness ? "/run/boby-docker-ready" : "/var/lib/boby-docker-monitor-failures";
  const helper = fileURLToPath(new URL(readiness
    ? "../../deploy/libexec/boby-docker-ready.mjs"
    : "../../deploy/libexec/boby-docker-monitor-failure.mjs", import.meta.url));
  const calls: Array<{ command: string; args: string[] }> = [];
  const links: string[] = [];
  const removed: string[] = [];
  let receiptBytes: Buffer | undefined;
  let stdout = "";
  let stderr = "";
  let now = 0;
  const dockerPath = "/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  const socket = "/run/boby-docker/docker.sock";
  const group = "/boby-docker.slice/boby-docker.service";
  const fragment = "/etc/systemd/user/boby-docker.service";
  const rootlesskit = "/usr/local/libexec/boby-docker/rootlesskit";
  const textFiles: Record<string, string> = {
    "/run/boby-docker/epoch.ready": JSON.stringify({ version: 1, invocation_id: INVOCATION,
      engine_id: "installed-contract-engine", docker_root_dir: "/var/lib/boby-docker-data",
      endpoint_sha256: createHash("sha256").update(`unix://${socket}`).digest("hex") }) + "\n",
    [fragment]: "[Service]\n",
    "/proc/net/unix": `header\n0000000000000000: 00000002 00000000 00010000 0001 01 987654 ${socket}\n`,
    "/proc/4242/status": ["Name:\trootlesskit", "TracerPid:\t0", "Uid:\t2001\t2001\t2001\t2001",
      "Gid:\t2001\t2001\t2001\t2001", "CapInh:\t0", "CapPrm:\t0", "CapEff:\t0", "CapAmb:\t0",
      "NoNewPrivs:\t0", "Seccomp:\t0", "Seccomp_filters:\t0", ""].join("\n"),
    "/proc/4242/stat": `4242 (rootlesskit) ${["S", ...Array(18).fill("0"), "123456"].join(" ")}\n`,
    "/proc/4242/attr/current": `${rootlesskit} (unconfined)\n`,
    "/proc/4242/cgroup": `0::${group}\n`,
    [`/sys/fs/cgroup${group}/cgroup.procs`]: "4242\n",
    [`/sys/fs/cgroup${group}/cgroup.threads`]: "4242\n",
  };
  const opened = new Map<number, string>();
  let fdSequence = 20;
  const configuration = {
    InvocationID: INVOCATION, ActiveState: "active", SubState: "running", MainPID: "4242", ControlGroup: group,
    FragmentPath: fragment, DropInPaths: "", NeedDaemonReload: "no", User: "", Group: "",
    Slice: "boby-docker.slice", Type: "notify", NotifyAccess: "all",
    ExecStart: "{ path=/usr/local/libexec/boby-docker/dockerd-rootless.sh ; argv[]=/usr/local/libexec/boby-docker/dockerd-rootless.sh --config-file=/etc/boby/boby-docker-daemon.json ; ignore_errors=no ; }",
    ExecStartPost: "{ path=/usr/bin/node ; argv[]=/usr/bin/node /usr/local/libexec/boby/publish-docker-epoch.mjs ; ignore_errors=no ; }",
    Environment: ["HOME=/var/lib/boby-docker-home", "XDG_RUNTIME_DIR=/run/user/2001",
      "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus", `PATH=${dockerPath}`, `DOCKER_HOST=unix://${socket}`,
      `BOBY_DOCKER_SOCKET_PATH=${socket}`, "BOBY_DOCKER_DATA_ROOT=/var/lib/boby-docker-data",
      "BOBY_DOCKER_EPOCH_FILE=/run/boby-docker/epoch.ready", "BOBY_DOCKER_BIN=/usr/local/libexec/boby-docker/docker",
      "BOBY_DOCKER_PUBLISH_RETRY_MS=30000", "BOBY_DOCKER_ENFORCE_SOCKET=1",
      "DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR=/run/user/2001/boby-docker-private/rootlesskit"].join(" "),
    NoNewPrivileges: "no", PrivateUsers: "no", RestrictSUIDSGID: "no", ProtectSystem: "no", ProtectHome: "no",
    PrivateTmp: "no", Delegate: "yes", KillMode: "control-group", UMask: "0027", LimitCORE: "0",
    LimitNPROC: "infinity", TasksMax: "infinity", RuntimeDirectoryPreserve: "no", ReadWritePaths: "",
    InaccessiblePaths: "", LockPersonality: "no", SystemCallFilter: "~", SystemCallLog: "~",
    SystemCallArchitectures: "", RestrictNamespaces: "no", RestrictAddressFamilies: "~", RestrictRealtime: "no",
    MemoryDenyWriteExecute: "no", PrivateDevices: "no", ProtectClock: "no", ProtectHostname: "no",
    ProtectKernelTunables: "no", ProtectKernelModules: "no", ProtectKernelLogs: "no",
  };
  mock.method(process, "getuid", () => SCENARIO === "ready-app-uid" ? 1001 : 0);
  mock.method(process.stdout, "write", (chunk: unknown) => { stdout += String(chunk); return true; });
  mock.method(process.stderr, "write", (chunk: unknown) => { stderr += String(chunk); return true; });
  if (SCENARIO === "ready-timeout-internal" || appClient) mock.method(Date, "now", () => { now += 10_000; return now; });
  mock.module("node:fs", mockModuleOptions({
      ...fs,
      existsSync(path: string) {
        assert.ok([root, "/run/boby-docker/epoch.ready", "/run/boby-docker-ready/attestation.json"].includes(path));
        return path === root;
      },
      lstatSync(path: string) {
        if (appClient && path === socket) return {
          isSocket: () => true, isSymbolicLink: () => false, uid: 2001, gid: 2001, nlink: 1, mode: 0o660, dev: 1, ino: 2,
        };
        assert.equal(path, root);
        return { isDirectory: () => true, isSymbolicLink: () => false,
          uid: SCENARIO === "ready-root-invalid" ? 1 : 0, gid: 0, mode: readiness ? 0o755 : 0o700 };
      },
      readFileSync(path: string) {
        if (appClient && Object.hasOwn(textFiles, path)) return textFiles[path];
        assert.equal(path, "/proc/sys/kernel/random/boot_id");
        return `${BOOT_ID}\n`;
      },
      openSync(path: string, flags: number, mode?: number) {
        if (appClient) {
          assert.ok([fragment, "/run/boby-docker/epoch.ready"].includes(path));
          assert.ok(flags & fs.constants.O_NOFOLLOW);
          const fd = fdSequence++; opened.set(fd, path); return fd;
        }
        assert.equal(readiness, false, "une readiness en échec ne publie aucun fichier");
        if (path === root) return 12;
        assert.ok(path.startsWith(`${root}/.pending-`));
        assert.ok(flags & fs.constants.O_EXCL);
        assert.equal(mode, 0o600);
        return 11;
      },
      writeSync(fd: number, bytes: Buffer, offset: number, length: number) {
        assert.equal(fd, 11);
        assert.equal(offset, 0);
        assert.equal(length, bytes.length);
        receiptBytes = Buffer.from(bytes);
        return bytes.length;
      },
      fsyncSync(fd: number) { assert.ok([11, 12].includes(fd)); },
      closeSync(fd: number) { if (appClient) assert.ok(opened.delete(fd)); else assert.ok([11, 12].includes(fd)); },
      linkSync(source: string, destination: string) {
        assert.ok(source.startsWith(`${root}/.pending-`));
        assert.equal(destination, `${root}/${BOOT_ID}-${INVOCATION}.json`);
        links.push(destination);
      },
      unlinkSync(path: string) {
        if (readiness) {
          assert.equal(path, `${root}/attestation.json`);
          throw Object.assign(new Error("fixture absent"), { code: "ENOENT" });
        }
        assert.ok(path.startsWith(`${root}/.pending-`));
        removed.push(path);
      },
      mkdirSync() { assert.fail("aucune création réelle"); },
      renameSync() { assert.fail("aucun renommage réel"); },
      readSync(fd: number, buffer: Buffer, offset: number, length: number) {
        assert.ok(appClient && opened.has(fd));
        return Buffer.from(textFiles[opened.get(fd)!]).copy(buffer, offset, offset, offset + length);
      },
      fstatSync(fd: number) {
        assert.ok(appClient && opened.has(fd));
        const path = opened.get(fd)!;
        return { isFile: () => true, uid: path === fragment ? 0 : 2001, gid: path === fragment ? 0 : 2001,
          mode: path === fragment ? 0o644 : 0o640, nlink: 1, size: Buffer.byteLength(textFiles[path]) };
      },
      realpathSync(path: string) { assert.ok(appClient && path === fragment); return path; },
      readlinkSync(path: string) {
        assert.ok(appClient);
        if (path === "/proc/4242/exe") return rootlesskit;
        assert.equal(path, "/proc/4242/task/4242/fd/7"); return "socket:[987654]";
      },
      readdirSync(path: string, options?: { withFileTypes?: boolean }) {
        assert.ok(appClient);
        if (path === "/proc/4242/task/4242/fd") { assert.equal(options, undefined); return ["7"]; }
        assert.equal(options?.withFileTypes, true);
        const names = path === `/sys/fs/cgroup${group}` ? ["cgroup.procs", "cgroup.threads"] : ["4242"];
        assert.ok([`/sys/fs/cgroup${group}`, "/proc", "/proc/4242/task"].includes(path));
        return names.map((name) => ({ name, isFile: () => name.startsWith("cgroup."), isDirectory: () => name === "4242" }));
      },
    }));
  mock.module("node:child_process", {
    namedExports: {
      spawnSync(command: string, args: string[], options: { env: Record<string, string>; timeout: number }) {
        calls.push({ command, args });
        if (command === "/usr/bin/sleep") {
          assert.ok(SCENARIO === "ready-timeout-internal" || appClient);
          assert.deepEqual(args, ["0.1"]);
          return { status: 0 };
        }
        assert.equal(options.env.UNRELATED_FIXTURE, undefined);
        if (appClient && command === "/usr/bin/setpriv" && args[0] === "--reuid=1000") {
          assert.deepEqual(args, ["--reuid=1000", "--regid=1000", "--init-groups", "/usr/bin/env", "HOME=/home/ubuntu",
            `PATH=${dockerPath}`, `DOCKER_HOST=unix://${socket}`, "LANG=C.UTF-8", "LC_ALL=C.UTF-8",
            "/usr/local/libexec/boby-docker/docker", "info", "--format", "{{json .ID}}|{{json .DockerRootDir}}|{{json .SecurityOptions}}"]);
          assert.deepEqual(options.env, { PATH: dockerPath, HOME: "/home/ubuntu", DOCKER_HOST: `unix://${socket}`,
            LANG: "C.UTF-8", LC_ALL: "C.UTF-8" });
          return { status: 13, stderr: "fixture: application identity refused" };
        }
        assert.equal(options.env.PATH, "/usr/sbin:/usr/bin:/sbin:/bin");
        if (command === "/usr/bin/setpriv") {
          assert.deepEqual(args.slice(0, 4), ["--reuid=2001", "--regid=2001", "--init-groups", "/usr/bin/env"]);
          assert.ok(args.includes("HOME=/var/lib/boby-docker-home"));
          assert.ok(args.includes("XDG_RUNTIME_DIR=/run/user/2001"));
          assert.ok(args.includes("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus"));
          const offset = args.indexOf("/usr/bin/systemctl");
          assert.ok(offset > 4);
          assert.equal(args[offset + 1], "--user");
          assert.equal(args[offset + 3], "boby-docker.service");
          if (SCENARIO === "ready-start-error") return {
            status: null, error: { code: "EIO" }, stderr: `first\n\t${"x".repeat(600)}`,
          };
          if (SCENARIO === "ready-start-signal") return { status: null, signal: "SIGTERM" };
          if (SCENARIO === "failure-user-query-error") return { status: 4 };
          if (readiness) {
            if (appClient && args[offset + 2] === "show") return { status: 0,
              stdout: Object.entries(configuration).map(([key, value]) => `${key}=${value}`).join("\n") + "\n" };
            if (args[offset + 2] === "show") throw new Error("fixture query failure");
            assert.equal(args[offset + 2], "start");
            return { status: 0 };
          }
        } else assert.equal(command, "/usr/bin/systemctl");
        if (SCENARIO === "failure-internal") throw new Error("fixture query failure");
        const monitor = args.includes("boby-docker-monitor.service");
        return { status: 0, stdout: Object.entries({
          InvocationID: INVOCATION, ActiveState: monitor ? "failed" : "active",
          SubState: monitor ? "failed" : "running", Result: monitor ? "exit-code" : "success",
          ExecMainCode: "1", ExecMainStatus: "1", MainPID: "4242", NRestarts: "0",
        }).map(([key, value]) => `${key}=${value}`).join("\n") + "\n" };
      },
    },
  });
  process.env.UNRELATED_FIXTURE = "must-not-propagate";
  process.env.INVOCATION_ID = "b".repeat(32);
  process.env.MONITOR_UNIT = "boby-docker-monitor.service";
  process.env.MONITOR_INVOCATION_ID = INVOCATION;
  process.env.MONITOR_SERVICE_RESULT = "exit-code";
  process.env.MONITOR_EXIT_CODE = "exited";
  process.env.MONITOR_EXIT_STATUS = "1";
  process.argv = [process.execPath, helper];
  if (readiness) process.argv.push(SCENARIO === "ready-app-uid" ? "verify-local"
    : SCENARIO === "ready-arguments" ? "unknown" : "start");
  await import(pathToFileURL(helper).href);
  const exitCode = process.exitCode;
  process.exitCode = 0;
  mock.restoreAll();
  if (cases[SCENARIO] === null) {
    assert.equal(exitCode, undefined);
    assert.equal(stderr, "");
    assert.ok(receiptBytes);
    const receipt = JSON.parse(receiptBytes.toString());
    assert.equal(receipt.docker.active_state, "active");
    assert.equal(receipt.monitor.active_state, "failed");
    assert.deepEqual(receipt.epoch, { status: "absent" });
    assert.deepEqual(receipt.readiness_attestation, { status: "absent" });
    assert.equal(JSON.parse(stdout).result, createHash("sha256").update(receiptBytes).digest("hex"));
    assert.equal(calls.filter((call) => call.command === "/usr/bin/setpriv").length, 1);
    assert.equal(links.length, 1);
    assert.equal(removed.length, 1);
  } else {
    assert.equal(exitCode, 1);
    assert.equal(stdout, "");
    const failure = JSON.parse(stderr);
    assert.equal(failure.reason, cases[SCENARIO]);
    assert.equal(receiptBytes, undefined);
    assert.equal(links.length, 0);
    if (SCENARIO === "ready-start-error") {
      assert.deepEqual(failure.diagnostic, { status: null, signal: null, error_code: "EIO",
        stderr: `first ${"x".repeat(506)}` });
    }
    if (SCENARIO === "ready-start-signal") assert.deepEqual(failure.diagnostic,
      { status: null, signal: "SIGTERM", error_code: null, stderr: "" });
    if (SCENARIO === "ready-timeout-internal") {
      assert.equal(failure.diagnostic.last_reason, "internal_error");
      assert.equal(calls.filter((call) => call.command === "/usr/bin/sleep").length, 2);
    }
    if (appClient) {
      assert.equal(failure.diagnostic.last_reason, "docker_client_smoke_failed");
      assert.equal(calls.filter((call) => call.args[0] === "--reuid=1000").length, 2);
      assert.equal(opened.size, 0, "toutes les lectures sont refermées malgré le refus du client applicatif");
    }
    if (["ready-root-invalid", "ready-app-uid", "ready-arguments"].includes(SCENARIO)) assert.equal(calls.length, 0);
  }
} else {
  const { libexecCoverageEnv } = await import("./libexec-coverage.ts");
  for (const scenario of Object.keys(cases)) {
    test(`helper installé : ${scenario}`, () => {
      const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", fileURLToPath(import.meta.url)], {
        env: libexecCoverageEnv({ PATH: "/usr/bin:/bin", NODE_NO_WARNINGS: "1", BOBY_LIBEXEC_CONTRACT: scenario }),
        encoding: "utf8", timeout: 10_000,
      });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}
