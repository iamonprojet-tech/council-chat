// La fixture remplace le daemon : son lifecycle doit vivre dans un processus de test distinct.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { runInSandbox } from "./docker-sandbox.ts";
import {
  getSandboxLifecycleState,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
} from "./sandbox_lifecycle.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const TEST_RUNTIME_ROOT = mkdtempSync(join(tmpdir(), "boby-docker-runtime-"));
const PRIOR_RUNTIME_ENV = {
  result: process.env.BOBY_SANDBOX_RESULT_DIR,
  key: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR,
  journal: process.env.BOBY_SANDBOX_RUNTIME_DIR,
};
process.env.BOBY_SANDBOX_RESULT_DIR = join(TEST_RUNTIME_ROOT, "sandbox-results");
process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR = join(TEST_RUNTIME_ROOT, "sandbox-gw-tmp");
process.env.BOBY_SANDBOX_RUNTIME_DIR = join(TEST_RUNTIME_ROOT, "sandbox-runtime");
after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  if (PRIOR_RUNTIME_ENV.result === undefined) delete process.env.BOBY_SANDBOX_RESULT_DIR;
  else process.env.BOBY_SANDBOX_RESULT_DIR = PRIOR_RUNTIME_ENV.result;
  if (PRIOR_RUNTIME_ENV.key === undefined) delete process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR;
  else process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR = PRIOR_RUNTIME_ENV.key;
  if (PRIOR_RUNTIME_ENV.journal === undefined) delete process.env.BOBY_SANDBOX_RUNTIME_DIR;
  else process.env.BOBY_SANDBOX_RUNTIME_DIR = PRIOR_RUNTIME_ENV.journal;
  rmSync(TEST_RUNTIME_ROOT, { recursive: true, force: true });
});

test("une fixture SIGKILL du client Docker taint le runtime et conserve son journal", LINUX_FLOCK, async () => {
  const fixture = mkdtempSync(join(tmpdir(), "boby-docker-sigkill-"));
  const fakeDocker = join(fixture, "docker-fixture.sh");
  const worktree = join(fixture, "worktree");
  const daemonRoot = join(fixture, "boby-docker");
  const dataRoot = join(fixture, "data");
  const socketPath = join(daemonRoot, "docker.sock");
  const epochFile = join(daemonRoot, "epoch.ready");
  mkdirSync(worktree);
  mkdirSync(daemonRoot, { mode: 0o700 });
  mkdirSync(dataRoot, { mode: 0o700 });
  writeFileSync(fakeDocker, [
    "#!/bin/sh",
    "if [ \"$1\" = version ]; then printf '27.0.0\\n'; exit 0; fi",
    "if [ \"$1\" = info ]; then",
    "  case \"$3\" in",
    "    *SecurityOptions*) printf '[\"name=rootless\"]\\n' ;;",
    "    *ID*) printf '\"daemon-fixture-1234\"\\n' ;;",
    "  esac",
    "  exit 0",
    "fi",
    "if [ \"$1\" = ps ]; then exit 0; fi",
    "if [ \"$1\" = network ] && [ \"$2\" = ls ]; then exit 0; fi",
    "if [ \"$1\" = run ]; then kill -KILL $$; fi",
    "exit 0",
    "",
  ].join("\n"));
  chmodSync(fakeDocker, 0o700);
  const priorBoundaryEnv = Object.fromEntries([
    "DOCKER_HOST", "BOBY_DOCKER_REQUIRE_DEDICATED", "BOBY_DOCKER_SOCKET_PATH",
    "BOBY_DOCKER_DATA_ROOT", "BOBY_DOCKER_EPOCH_FILE",
  ].map((key) => [key, process.env[key]]));
  process.env.DOCKER_HOST = `unix://${socketPath}`;
  process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "1";
  process.env.BOBY_DOCKER_SOCKET_PATH = socketPath;
  process.env.BOBY_DOCKER_DATA_ROOT = dataRoot;
  process.env.BOBY_DOCKER_EPOCH_FILE = epochFile;
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "a".repeat(32),
    engine_id: "daemon-fixture-1234",
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(process.env.DOCKER_HOST).digest("hex"),
  })}\n`, { mode: 0o600 });
  try {
    await assert.rejects(
      runInSandbox({
        profile: "saas-test",
        worktreePath: worktree,
        workspaceMode: "ro",
        command: "true",
        args: [],
        dockerBin: fakeDocker,
        noSudo: true,
        requireRootless: true,
        timeoutMs: 10_000,
      }),
      /sans preuve causale/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
    const journals = readdirSync(process.env.BOBY_SANDBOX_RUNTIME_DIR!)
      .filter((name) => /^[a-f0-9]{32}\.json$/.test(name));
    assert.equal(journals.length, 1);
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();
    for (const [key, value] of Object.entries(priorBoundaryEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(fixture, { recursive: true, force: true });
  }
});
