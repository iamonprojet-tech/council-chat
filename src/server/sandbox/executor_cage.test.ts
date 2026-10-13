import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  EXECUTOR_CAGE_LIFECYCLE_WIRED,
  EXECUTOR_CAGE_IMAGES,
  preflightExecutorCage,
  probeExecutorCage,
  runExecutorInCage,
} from "./executor_cage.ts";

const READY_DEPS = {
  dockerAvailability: () => ({ available: true, binary: "docker", useSudo: false }),
  dockerRootless: () => true,
  inspectImage: () => true,
  lifecycleState: () => "ready" as const,
  daemonBoundaryReady: () => ({ ok: true as const }),
  initializeLifecycle: async () => ({ clean: true }),
};

const READY_ENV: NodeJS.ProcessEnv = {
  OPENAI_API_KEY: "openai-placeholder",
  ANTHROPIC_API_KEY: "anthropic-placeholder",
  BOBY_SANDBOX_GATEWAY_KEY_DIR: "/srv/boby/sandbox-gw-tmp",
};

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

test("probeExecutorCage prouve frontière dédiée, lifecycle, rootless et deux images", () => {
  const inspected: string[] = [];
  const probe = probeExecutorCage("codex", {
    ...READY_DEPS,
    env: READY_ENV,
    inspectImage: (image) => { inspected.push(image); return true; },
  });
  assert.equal(probe.ok, true);
  assert.equal(probe.code, "ready");
  assert.deepEqual(inspected, [EXECUTOR_CAGE_IMAGES.codex, EXECUTOR_CAGE_IMAGES.gateway]);
  assert.equal(EXECUTOR_CAGE_LIFECYCLE_WIRED, true);
});

test("probeExecutorCage ferme avant consommation sur chaque prérequis absent", async () => {
  const cases = [
    {
      code: "provider_key_missing",
      deps: { ...READY_DEPS, env: { ...READY_ENV, OPENAI_API_KEY: "" } },
    },
    {
      code: "daemon_boundary_unavailable",
      deps: {
        ...READY_DEPS,
        env: READY_ENV,
        daemonBoundaryReady: () => ({ ok: false as const, reason: "epoch absent" }),
      },
    },
    {
      code: "lifecycle_unavailable",
      deps: { ...READY_DEPS, env: READY_ENV, lifecycleState: () => "degraded" as const },
    },
    {
      code: "docker_unavailable",
      deps: {
        ...READY_DEPS,
        env: READY_ENV,
        dockerAvailability: () => ({
          available: false, binary: null, useSudo: false, reason: "daemon absent",
        }),
      },
    },
    {
      code: "docker_not_rootless",
      deps: { ...READY_DEPS, env: READY_ENV, dockerRootless: () => false },
    },
    {
      code: "image_missing",
      deps: {
        ...READY_DEPS,
        env: READY_ENV,
        inspectImage: (image: string) => image !== EXECUTOR_CAGE_IMAGES.gateway,
      },
    },
  ] as const;
  for (const item of cases) {
    const result = await preflightExecutorCage("codex", item.deps);
    assert.equal(result.ok, false, item.code);
    assert.deepEqual(result.probes.map((probe) => probe.code), [item.code]);
    assert.match(result.error, /^codex : /);
    assert.doesNotMatch(result.error, /openai-placeholder|anthropic-placeholder/);
  }
});

test("preflightExecutorCage initialise le lifecycle autoritaire et préflight le reviewer", async () => {
  const initialized: string[] = [];
  const inspected: string[] = [];
  const result = await preflightExecutorCage("codex", {
    ...READY_DEPS,
    autoReview: true,
    env: READY_ENV,
    initializeLifecycle: async (options) => {
      initialized.push(options.journalRoot, options.keyRoot, options.resultRoot);
      return { clean: true };
    },
    inspectImage: (image) => { inspected.push(image); return true; },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.probes.map((probe) => probe.executor), ["codex", "claude-code"]);
  assert.equal(initialized.length, 3);
  assert.deepEqual(inspected, [
    EXECUTOR_CAGE_IMAGES.codex,
    EXECUTOR_CAGE_IMAGES.gateway,
    EXECUTOR_CAGE_IMAGES["claude-code"],
    EXECUTOR_CAGE_IMAGES.gateway,
  ]);
});

test("preflightExecutorCage refuse une réconciliation lifecycle non prouvée", async () => {
  const result = await preflightExecutorCage("codex", {
    ...READY_DEPS,
    env: READY_ENV,
    initializeLifecycle: async () => ({ clean: false, reason: "epoch runtime modifié" }),
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.probes.map((probe) => probe.code), ["ready", "lifecycle_unavailable"]);
  assert.match(result.error, /epoch runtime modifié/);
});

test("preflightExecutorCage refuse le reviewer absent avant toute initialisation", async () => {
  let initialized = false;
  const result = await preflightExecutorCage("codex", {
    ...READY_DEPS,
    autoReview: true,
    env: { ...READY_ENV, ANTHROPIC_API_KEY: "" },
    initializeLifecycle: async () => { initialized = true; return { clean: true }; },
  });

  assert.equal(result.ok, false);
  assert.deepEqual(result.probes.map((probe) => probe.code), ["ready", "provider_key_missing"]);
  assert.equal(initialized, false);
});

test("runExecutorInCage route Codex RW par l'unique lifecycle et le gateway OpenAI", async () => {
  const calls: unknown[] = [];
  const expected = {
    exitCode: 0,
    signal: null,
    error: null,
    timedOut: false,
    cancelled: false,
    transportUnknown: false,
    transportUnknownKind: null,
    stdout: "ok\n",
    stderr: "",
    invocation: "fixture",
    workspaceChanged: true,
  };
  const result = await runExecutorInCage({
    executor: "codex",
    workOrderId: "wo-codex",
    worktreePath: "/srv/boby/worktree",
    intent: "Créer result.txt",
    kind: "agent",
  }, {
    env: READY_ENV,
    runSandbox: async (options) => { calls.push(options); return expected; },
  });
  assert.equal(result, expected);
  assert.equal(calls.length, 1);
  const options = calls[0] as Record<string, unknown>;
  assert.equal(options.workspaceMode, "rw");
  assert.equal(options.imageTag, EXECUTOR_CAGE_IMAGES.codex);
  assert.equal(options.noSudo, true);
  assert.equal(options.requireRootless, true);
  assert.equal(options.user, "rootless");
  assert.equal(options.worktreePath, "/srv/boby/worktree");
  assert.equal(options.command, "bash");
  assert.match(String((options.args as string[]).join(" ")), /codex exec/);
  assert.deepEqual(options.egressGateway, {
    apiKey: "openai-placeholder",
    keyDir: "/srv/boby/sandbox-gw-tmp",
    maxRequests: 200,
    provider: "openai",
  });
});

test("runExecutorInCage route la contre-revue Claude en mount RO", async () => {
  const calls: Record<string, unknown>[] = [];
  await runExecutorInCage({
    executor: "claude-code",
    workOrderId: "review-codex",
    worktreePath: "/srv/boby/worktree",
    intent: "Relire le résultat",
    kind: "reviewer",
  }, {
    env: READY_ENV,
    runSandbox: async (value) => {
      calls.push(value as unknown as Record<string, unknown>);
      return {
        exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false,
        transportUnknown: false, transportUnknownKind: null, stdout: "VERDICT: PASS\n",
        stderr: "", invocation: "fixture",
      };
    },
  });
  const options = calls[0]!;
  assert.equal(options.workspaceMode, "ro");
  assert.equal(options.imageTag, EXECUTOR_CAGE_IMAGES["claude-code"]);
  assert.match(String((options.args as string[]).join(" ")), /permission-mode plan/);
  assert.deepEqual(options.egressGateway, {
    apiKey: "anthropic-placeholder",
    keyDir: "/srv/boby/sandbox-gw-tmp",
    maxRequests: 200,
    provider: "anthropic",
  });
});

test("runExecutorInCage refuse une clé absente et borne les requêtes du gateway", async () => {
  await assert.rejects(
    () => runExecutorInCage({ executor: "codex", workOrderId: "missing-key", worktreePath: "/tmp/w", intent: "x", kind: "agent" }, {
      env: { ...READY_ENV, OPENAI_API_KEY: "" },
    }),
    /OPENAI_API_KEY.*absente/,
  );
  const calls: Record<string, unknown>[] = [];
  await runExecutorInCage({ executor: "codex", workOrderId: "bounded", worktreePath: "/tmp/w", intent: "x", kind: "agent", timeoutMs: 1234 }, {
    env: { ...READY_ENV, BOBY_SANDBOX_GW_MAX_REQUESTS: "-1" },
    runSandbox: async (options) => {
      calls.push(options as unknown as Record<string, unknown>);
      return { exitCode: 1, signal: "SIGTERM", error: new Error("fixture"), timedOut: true, cancelled: true, transportUnknown: true, transportUnknownKind: "docker-client-timeout", stdout: "", stderr: "", invocation: "fixture" };
    },
  });
  assert.equal(calls[0]?.timeoutMs, 1234);
  assert.equal((calls[0]?.egressGateway as { maxRequests: number }).maxRequests, 200);
});

test("la cage n'exécute aucun agent hôte et ne mute Docker que via runInSandbox", () => {
  const cage = source("src/server/sandbox/executor_cage.ts");
  assert.match(cage, /deps\.runSandbox \?\? runInSandbox/);
  assert.doesNotMatch(cage, /runCli\(|execFile|\bspawn\(/);
  assert.doesNotMatch(cage, /\[\s*["'](?:run|create|rm|kill|start|stop|restart|connect|disconnect|build|pull|push)["']/);
});

test("le chemin produit préflight lifecycle+Git+cage avant consume puis appelle la cage", () => {
  const executor = source("src/server/executor.ts");
  const isolationGate = executor.indexOf('if (isolation === "sandbox")');
  const cagePreflight = executor.indexOf("const cage = internalDeps.preflightCage", isolationGate);
  const gitPreflight = executor.indexOf("preflightSandboxProject(", cagePreflight);
  const consume = executor.indexOf("consumeAndCreateRun(", cagePreflight);
  const cageRun = executor.indexOf("internalDeps.runCage ?? runExecutorInCage", consume);
  assert.ok(isolationGate >= 0);
  assert.ok(cagePreflight > isolationGate && gitPreflight > cagePreflight);
  assert.ok(consume > gitPreflight);
  assert.ok(cageRun > consume);
  assert.match(executor, /preflightExecutorCage\(wo\.executor, \{ autoReview \}\)/);
  assert.match(executor, /new AbortController\(\)[\s\S]*?activeRuns\.set[\s\S]*?try \{[\s\S]*?finally \{[\s\S]*?activeRuns\.delete/);
});

test("probeExecutorCage exerce les fallbacks réels de frontière et d'inspection sans Docker", () => {
  const boundary = probeExecutorCage("codex", { env: { OPENAI_API_KEY: "fixture" } });
  assert.equal(boundary.ok, false);
  assert.equal(boundary.code, "daemon_boundary_unavailable");
  assert.ok(boundary.reason.length > 0);

  const scratch = mkdtempSync(join(tmpdir(), "boby-cage-inspect-"));
  const docker = join(scratch, "docker");
  const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: "fixture", BOBY_EXECUTOR_DOCKER_BIN: docker };
  const deps = {
    env,
    daemonBoundaryReady: () => ({ ok: true as const }),
    lifecycleState: () => "ready" as const,
    dockerAvailability: () => ({ available: true, binary: docker, useSudo: false }),
    dockerRootless: () => true,
  };
  try {
    writeFileSync(docker, "#!/bin/sh\necho sha256:fixture\n", { mode: 0o700 });
    const ready = probeExecutorCage("codex", deps);
    assert.equal(ready.code, "ready");

    writeFileSync(docker, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const missing = probeExecutorCage("codex", deps);
    assert.equal(missing.code, "image_missing");
    assert.match(missing.reason, /image agent absente/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("probeExecutorCage fournit des raisons fermées quand les dépendances n'en donnent pas", () => {
  const boundary = probeExecutorCage("codex", {
    ...READY_DEPS,
    env: READY_ENV,
    daemonBoundaryReady: () => ({ ok: false as const }),
  });
  assert.match(boundary.reason, /frontière daemon dédiée non prouvée/);

  const docker = probeExecutorCage("codex", {
    ...READY_DEPS,
    env: READY_ENV,
    dockerAvailability: () => ({ available: true, binary: "docker", useSudo: true }),
  });
  assert.equal(docker.code, "docker_unavailable");
  assert.match(docker.reason, /sudo interdit/);
});

test("preflightExecutorCage convertit les échecs lifecycle sans inventer de succès", async () => {
  const withoutReason = await preflightExecutorCage("codex", {
    ...READY_DEPS,
    env: READY_ENV,
    initializeLifecycle: async () => ({ clean: false }),
  });
  assert.equal(withoutReason.ok, false);
  assert.match(withoutReason.error, /réconciliation lifecycle non prouvée/);

  for (const thrown of [new Error("lifecycle cassé"), "lifecycle opaque"]) {
    const result = await preflightExecutorCage("codex", {
      ...READY_DEPS,
      env: READY_ENV,
      initializeLifecycle: async () => { throw thrown; },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /lifecycle (cassé|opaque)/);
    assert.deepEqual(result.probes.map((probe) => probe.code), ["ready", "lifecycle_unavailable"]);
  }
});

test("runExecutorInCage couvre Codex reviewer et Claude agent avec les limites explicites", async () => {
  const calls: Record<string, unknown>[] = [];
  const runSandbox = async (options: unknown) => {
    calls.push(options as Record<string, unknown>);
    return {
      exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false,
      transportUnknown: false, transportUnknownKind: null, stdout: "ok", stderr: "", invocation: "fixture",
    };
  };
  const controller = new AbortController();
  const onStdout = () => {};
  const onStderr = () => {};
  await runExecutorInCage({
    executor: "codex", workOrderId: "codex-review", worktreePath: "/tmp/worktree",
    intent: "review", kind: "reviewer", signal: controller.signal, onStdout, onStderr,
  }, { env: { ...READY_ENV, BOBY_SANDBOX_GW_MAX_REQUESTS: "7" }, runSandbox });
  await runExecutorInCage({
    executor: "claude-code", workOrderId: "claude-agent", worktreePath: "/tmp/worktree",
    intent: "write", kind: "agent",
  }, { env: READY_ENV, runSandbox });

  assert.equal(calls[0]?.workspaceMode, "ro");
  assert.match(String((calls[0]?.args as string[]).join(" ")), /codex exec/);
  assert.equal((calls[0]?.egressGateway as { maxRequests: number }).maxRequests, 7);
  assert.equal(calls[0]?.signal, controller.signal);
  assert.equal(calls[0]?.onStdout, onStdout);
  assert.equal(calls[0]?.onStderr, onStderr);
  assert.equal(calls[1]?.workspaceMode, "rw");
  assert.match(String((calls[1]?.args as string[]).join(" ")), /permission-mode acceptEdits/);

  await assert.rejects(() => runExecutorInCage({
    executor: "claude-code", workOrderId: "missing-anthropic", worktreePath: "/tmp/worktree",
    intent: "x", kind: "agent",
  }, { env: { ...READY_ENV, ANTHROPIC_API_KEY: " " }, runSandbox }), /ANTHROPIC_API_KEY.*absente/);
});

test("les API de cage sans dépendances restent fail-closed sans clé fournisseur", async () => {
  const previous = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const probe = probeExecutorCage("codex");
    assert.equal(probe.code, "provider_key_missing");

    const preflight = await preflightExecutorCage("codex");
    assert.equal(preflight.ok, false);
    assert.deepEqual(preflight.probes.map((item) => item.code), ["provider_key_missing"]);

    await assert.rejects(() => runExecutorInCage({
      executor: "codex",
      workOrderId: "default-deps",
      worktreePath: "/tmp/worktree",
      intent: "x",
      kind: "agent",
    }), /OPENAI_API_KEY.*absente/);
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});

test("preflightExecutorCage couvre l'environnement processus et le reviewer Codex", async () => {
  const names = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "BOBY_SANDBOX_GATEWAY_KEY_DIR",
    "BOBY_SANDBOX_RESULT_DIR",
    "BOBY_SANDBOX_RUNTIME_DIR",
  ] as const;
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const initialized: unknown[] = [];
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: "anthropic-process-placeholder",
    OPENAI_API_KEY: "openai-process-placeholder",
    BOBY_SANDBOX_GATEWAY_KEY_DIR: "/tmp/cage-key-explicit",
    BOBY_SANDBOX_RESULT_DIR: "/tmp/cage-results-explicit",
    BOBY_SANDBOX_RUNTIME_DIR: "/tmp/cage-runtime-explicit",
  });
  try {
    const result = await preflightExecutorCage("claude-code", {
      ...READY_DEPS,
      autoReview: true,
      initializeLifecycle: async (options) => {
        initialized.push(options);
        return { clean: true };
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.probes.map((item) => item.executor), ["claude-code", "codex"]);
    assert.deepEqual(initialized, [{
      dockerBin: "docker",
      journalRoot: "/tmp/cage-runtime-explicit",
      keyRoot: "/tmp/cage-key-explicit",
      resultRoot: "/tmp/cage-results-explicit",
    }]);
  } finally {
    for (const name of names) {
      const value = previous[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("probeExecutorCage exerce les sondes Docker et rootless par défaut avec un faux binaire", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-cage-default-docker-"));
  const docker = join(scratch, "docker");
  writeFileSync(docker, [
    "#!/bin/sh",
    "case \"$1\" in",
    "  version) exit 0 ;;",
    "  info) echo '[\"name=rootless\"]'; exit 0 ;;",
    "  image) echo sha256:fixture; exit 0 ;;",
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n"), { mode: 0o700 });
  try {
    const result = probeExecutorCage("codex", {
      env: { ...READY_ENV, BOBY_EXECUTOR_DOCKER_BIN: docker },
      daemonBoundaryReady: () => ({ ok: true }),
      lifecycleState: () => "ready",
    });
    assert.equal(result.code, "ready");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("probeExecutorCage consulte le lifecycle réel sans override", () => {
  const result = probeExecutorCage("codex", {
    env: READY_ENV,
    daemonBoundaryReady: () => ({ ok: true }),
    dockerAvailability: READY_DEPS.dockerAvailability,
    dockerRootless: READY_DEPS.dockerRootless,
    inspectImage: () => true,
  });
  assert.ok(["lifecycle_unavailable", "ready"].includes(result.code));
});
