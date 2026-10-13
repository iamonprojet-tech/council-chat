// Spec 008 — la cage WorkOrder propage le pont hooks à runInSandbox (claude seulement), sans Docker.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { runExecutorInCage, type ExecutorCageRunOptions } from "./executor_cage.ts";
import type { SandboxRunOptions, SandboxRunResult } from "../jobs/docker-sandbox.ts";

const READY_ENV: NodeJS.ProcessEnv = {
  OPENAI_API_KEY: "openai-placeholder",
  ANTHROPIC_API_KEY: "anthropic-placeholder",
  BOBY_SANDBOX_GATEWAY_KEY_DIR: "/srv/boby/sandbox-gw-tmp",
};
const OK: SandboxRunResult = {
  exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false,
  transportUnknown: false, transportUnknownKind: null, stdout: "", stderr: "", invocation: "fixture",
};
const HOOKS: NonNullable<ExecutorCageRunOptions["hookBridge"]> = {
  args: ["--settings", "/run/boby/shim/settings.cage.json"],
  env: { BOBY_HOOK_SOCK: "/run/boby/hooks.sock", BOBY_HOOK_RUN: "run-1", BOBY_HOOK_TOKEN: "jeton-fixture" },
  settingsPath: "/run/boby/shim/settings.cage.json",
  mount: { socketPath: "/srv/boby/data/cli-hooks/bridge.sock", shimDir: "/srv/boby/data/cli-hooks/runs/run-1" },
};

async function capture(options: ExecutorCageRunOptions): Promise<SandboxRunOptions> {
  const calls: SandboxRunOptions[] = [];
  await runExecutorInCage(options, { env: READY_ENV, runSandbox: async (o) => { calls.push(o); return OK; } });
  assert.equal(calls.length, 1);
  return calls[0];
}

const base: ExecutorCageRunOptions = {
  executor: "claude-code", workOrderId: "wo-1", worktreePath: "/srv/boby/worktree", intent: "x", kind: "agent",
};

test("claude + hookBridge : `--settings` + stream-json en fin d'args (dans \"$@\"), env du pont fusionné, montages transmis", async () => {
  const withHooks = await capture({ ...base, hookBridge: HOOKS });
  const without = await capture(base);
  // Revue Codex PR #196 (P2) : l'agent cage tourne `--print` en texte ; sans format structuré le pont
  // ne verrait jamais le `result` (coût réel, session_id). Même flux que l'executor hôte, que
  // executor.ts (formatClaudeLine / observeOutputLine) lit déjà.
  assert.deepEqual(withHooks.args, [
    ...without.args, "--settings", "/run/boby/shim/settings.cage.json", "--output-format", "stream-json", "--verbose",
  ]);
  assert.equal(without.args.includes("--output-format"), false, "sans pont, le format reste celui du builder");
  assert.deepEqual(withHooks.env, { ...(without.env ?? {}), ...HOOKS.env });
  assert.deepEqual(withHooks.hookBridge, HOOKS.mount);
  assert.equal(without.hookBridge, undefined);
  assert.equal("hookBridge" in without, false, "sans pont, les options restent strictement identiques");
  // Le reviewer claude (plan, RO) reçoit les hooks ; son stdout est le verdict lu tel quel : pas de format imposé.
  const reviewer = await capture({ ...base, kind: "reviewer", hookBridge: HOOKS });
  assert.equal(reviewer.workspaceMode, "ro");
  assert.deepEqual(reviewer.args.slice(-2), ["--settings", "/run/boby/shim/settings.cage.json"]);
  assert.equal(reviewer.args.includes("--output-format"), false);
  assert.deepEqual(reviewer.hookBridge, HOOKS.mount);
});

test("codex + hookBridge : ignoré (phase 2 non câblée) — args, env et montages inchangés", async () => {
  const withHooks = await capture({ ...base, executor: "codex", hookBridge: HOOKS });
  const without = await capture({ ...base, executor: "codex" });
  assert.deepEqual(withHooks.args, without.args);
  assert.deepEqual(withHooks.env, without.env);
  assert.equal(withHooks.hookBridge, undefined);
});
