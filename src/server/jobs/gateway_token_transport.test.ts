import { strict as assert } from "node:assert";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";

import { buildCageEnv, buildDockerArgs, runInSandbox } from "./docker-sandbox.ts";
import { setupSandboxGateway, type CmdRunner } from "./sandbox_gateway.ts";

const marker = "qualification-only-disposable-marker";

for (const noSudo of [undefined, false]) {
  test(`un relais refuse le repli sudo avant tout fichier runtime (noSudo=${noSudo})`, async () => {
    const root = mkdtempSync(join(tmpdir(), "boby-gateway-direct-client-"));
    const worktree = join(root, "worktree");
    mkdirSync(worktree);
    const variables = {
      BOBY_SANDBOX_RESULT_DIR: join(root, "sandbox-results"),
      BOBY_SANDBOX_GATEWAY_KEY_DIR: join(root, "sandbox-gw-tmp"),
      BOBY_SANDBOX_RUNTIME_DIR: join(root, "sandbox-runtime"),
    };
    const before = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
    Object.assign(process.env, variables);
    const calls: string[] = [];
    // Aucun Docker ni sudo réel : le repli simulé réussirait si on l'appelait.
    const runner = mock.method(childProcess, "spawnSync", (command: string) => {
      calls.push(command);
      return { status: command === "sudo" ? 0 : 1, signal: null, stdout: "", stderr: "fixture daemon inaccessible", pid: 0, output: [] };
    });
    syncBuiltinESMExports();
    try {
      let failure: unknown;
      try {
        await runInSandbox({
          dockerBin: "/fixture/docker", noSudo, worktreePath: worktree,
          workspaceMode: "ro", command: "true", args: [],
          egressGateway: { apiKey: "qualification-only-provider-fixture", keyDir: variables.BOBY_SANDBOX_GATEWAY_KEY_DIR, maxRequests: 1 },
        });
      } catch (error) { failure = error; }
      assert.deepEqual(calls, ["/fixture/docker"]);
      assert.ok(failure instanceof Error);
      assert.match(failure.message, /Docker indisponible/);
      for (const path of Object.values(variables)) assert.equal(existsSync(path), false);
    } finally {
      runner.mock.restore();
      syncBuiltinESMExports();
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("le token du relais passe au seul lancement par environnement, sans argv ni mutation globale", () => {
  const before = process.env.BOBY_AUTH_GATEWAY_TOKEN;
  const calls: Array<{ args: string[]; token?: string }> = [];
  const run: CmdRunner = (_bin, args, _timeout, token) => {
    calls.push({ args, token });
    return {
      status: 0,
      stdout: args[0] === "inspect" && args.includes("{{.State.Running}}") ? "true\n" : "",
      stderr: "",
    };
  };
  let cleaned = false;
  const handle = setupSandboxGateway({
    apiKey: "qualification-only-provider-fixture",
    runId: "qualification-token",
    runToken: marker,
    maxRequests: 1,
    deps: {
      run,
      sleep: () => {},
      writeKey: () => ({ path: "/run/qualification/key", cleanup: () => { cleaned = true; } }),
    },
  });
  handle.teardown();
  assert.equal(cleaned, true);
  assert.equal(handle.runToken, marker);
  assert.equal(process.env.BOBY_AUTH_GATEWAY_TOKEN, before);
  assert.equal(calls.some(({ args }) => args.some((arg) => arg.includes(marker))), false);
  const launch = calls.find(({ args }) => args[0] === "run");
  assert.ok(launch);
  assert.equal(launch.token, marker);
  assert.ok(launch.args.includes("BOBY_AUTH_GATEWAY_TOKEN"));
  assert.equal(calls.filter(({ token }) => token !== undefined).length, 1);
});

for (const provider of ["anthropic", "openai"] as const) {
  test(`le token de cage ${provider} ne paraît pas dans les arguments`, () => {
    const env = buildCageEnv(provider, { BOBY_JOB_ID: "qualification" }, "http://gateway:8791", marker);
    const args = buildDockerArgs({
      worktreePath: "/tmp/boby-token-transport-fixture",
      workspaceMode: "ro",
      user: "rootless",
      command: "/bin/true",
      args: [],
      env,
    });
    assert.equal(args.some((arg) => arg.includes(marker)), false);
    assert.ok(args.includes(provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"));
    assert.ok(args.includes("BOBY_JOB_ID=qualification"));
  });
}
