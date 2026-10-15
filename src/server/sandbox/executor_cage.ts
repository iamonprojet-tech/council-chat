import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import {
  buildClaudeAgentSandboxed,
  buildClaudeReviewerSandboxed,
  buildCodexAgentSandboxed,
  buildCodexReviewerSandboxed,
} from "../jobs/agent-builder.ts";
import {
  dockerClientEnv,
  isDockerAvailable,
  isDockerRootless,
  runInSandbox,
  type DockerAvailability,
  type SandboxRunOptions,
  type SandboxRunResult,
} from "../jobs/docker-sandbox.ts";
import {
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  isSandboxLifecycleAbsent,
  SANDBOX_ABSENT_MESSAGE,
  sandboxDockerDaemonBoundaryFromEnv,
  type LifecycleState,
  type SandboxResidueProbeResult,
} from "../jobs/sandbox_lifecycle.ts";
import { AUTH_GATEWAY_IMAGE } from "../jobs/sandbox_gateway.ts";
import type { WorkOrder } from "../workorder.ts";
import { dataPath } from "../data_root.ts";
import type { CliRunHandle } from "../cli_hooks/server.ts";

export type CageExecutor = WorkOrder["executor"];

export const EXECUTOR_CAGE_LIFECYCLE_WIRED = true;

export const EXECUTOR_CAGE_IMAGES = {
  "claude-code": "boby/sandbox-agent-claude:v1",
  codex: "boby/sandbox-agent-codex:v1",
  gateway: AUTH_GATEWAY_IMAGE,
} as const;

type CageProvider = "anthropic" | "openai";

interface ExecutorCageConfig {
  provider: CageProvider;
  apiKey: string | undefined;
  keyEnv: "ANTHROPIC_API_KEY" | "OPENAI_API_KEY";
  image: string;
  gatewayImage: string;
  keyDir: string;
  resultDir: string;
  journalDir: string;
  dockerBin: string;
}

function executorCageConfig(
  executor: CageExecutor,
  env: NodeJS.ProcessEnv,
): ExecutorCageConfig {
  const codex = executor === "codex";
  return {
    provider: codex ? "openai" : "anthropic",
    apiKey: codex ? env.OPENAI_API_KEY : env.ANTHROPIC_API_KEY,
    keyEnv: codex ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY",
    image: codex
      ? env.BOBY_SANDBOX_AGENT_CODEX_IMAGE ?? EXECUTOR_CAGE_IMAGES.codex
      : env.BOBY_SANDBOX_AGENT_IMAGE ?? EXECUTOR_CAGE_IMAGES["claude-code"],
    gatewayImage: EXECUTOR_CAGE_IMAGES.gateway,
    keyDir: env.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() ||
      dataPath("sandbox-gw-tmp"),
    resultDir: env.BOBY_SANDBOX_RESULT_DIR?.trim() ||
      dataPath("sandbox-results"),
    journalDir: env.BOBY_SANDBOX_RUNTIME_DIR?.trim() ||
      dataPath("sandbox-runtime"),
    dockerBin: env.BOBY_EXECUTOR_DOCKER_BIN?.trim() || "docker",
  };
}

export type ExecutorCageProbeCode =
  | "ready"
  | "provider_key_missing"
  | "daemon_boundary_unavailable"
  | "lifecycle_unavailable"
  | "docker_unavailable"
  | "docker_not_rootless"
  | "image_missing";

export interface ExecutorCageProbe {
  ok: boolean;
  code: ExecutorCageProbeCode;
  reason: string;
  executor: CageExecutor;
}

interface BoundaryProbe {
  ok: boolean;
  reason?: string;
}

export interface ExecutorCageProbeDeps {
  autoReview?: boolean;
  env?: NodeJS.ProcessEnv;
  dockerAvailability?: (dockerBin: string, env: NodeJS.ProcessEnv) => DockerAvailability;
  dockerRootless?: (dockerBin: string, env: NodeJS.ProcessEnv) => boolean;
  inspectImage?: (image: string, dockerBin: string, env: NodeJS.ProcessEnv) => boolean;
  lifecycleState?: () => LifecycleState;
  daemonBoundaryReady?: (env: NodeJS.ProcessEnv) => BoundaryProbe;
  initializeLifecycle?: (options: {
    dockerBin: string;
    journalRoot: string;
    keyRoot: string;
    resultRoot: string;
  }) => Promise<SandboxResidueProbeResult>;
}

function defaultDaemonBoundaryReady(env: NodeJS.ProcessEnv): BoundaryProbe {
  try {
    sandboxDockerDaemonBoundaryFromEnv(env).readEpoch();
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function defaultInspectImage(
  image: string,
  dockerBin: string,
  env: NodeJS.ProcessEnv,
): boolean {
  const result = spawnSync(
    dockerBin,
    ["image", "inspect", "--format", "{{.Id}}", image],
    {
      encoding: "utf8",
      timeout: 8_000,
      env: dockerClientEnv(env),
    },
  );
  return result.status === 0 && result.stdout.trim().length > 0;
}

function failed(
  executor: CageExecutor,
  code: Exclude<ExecutorCageProbeCode, "ready">,
  reason: string,
): ExecutorCageProbe {
  return { ok: false, code, reason, executor };
}

/**
 * Préflight sans mutation : aucune lease, aucun container et aucun réseau ne
 * sont créés ici. Les images sont seulement inspectées. La consommation de
 * l'approbation vient après ce probe dans executor.ts.
 */
export function probeExecutorCage(
  executor: CageExecutor,
  deps?: ExecutorCageProbeDeps,
): ExecutorCageProbe {
  if (deps === undefined) deps = {};
  const env = deps.env ?? process.env;
  const config = executorCageConfig(executor, env);
  if (isSandboxLifecycleAbsent()) return failed(executor, "lifecycle_unavailable", SANDBOX_ABSENT_MESSAGE);
  if (!config.apiKey?.trim()) {
    return failed(executor, "provider_key_missing", `variable ${config.keyEnv} absente`);
  }

  const boundary = (deps.daemonBoundaryReady ?? defaultDaemonBoundaryReady)(env);
  if (!boundary.ok) {
    return failed(
      executor,
      "daemon_boundary_unavailable",
      boundary.reason ?? "frontière daemon dédiée non prouvée",
    );
  }

  const lifecycleState = (deps.lifecycleState ?? getSandboxLifecycleState)();
  if (lifecycleState !== "ready") {
    return failed(executor, "lifecycle_unavailable", `sandbox lifecycle ${lifecycleState}`);
  }

  const availability = (deps.dockerAvailability ?? ((dockerBin, sourceEnv) =>
    isDockerAvailable({ dockerBin, noSudo: true, sourceEnv })))(config.dockerBin, env);
  if (!availability.available || availability.useSudo) {
    return failed(
      executor,
      "docker_unavailable",
      availability.reason ?? "daemon Docker direct indisponible (sudo interdit)",
    );
  }

  const rootless = (deps.dockerRootless ?? ((dockerBin, sourceEnv) =>
    isDockerRootless({ dockerBin, sourceEnv })))(config.dockerBin, env);
  if (!rootless) {
    return failed(executor, "docker_not_rootless", "daemon Docker rootless non prouvé");
  }

  const inspectImage = deps.inspectImage ?? defaultInspectImage;
  for (const [kind, image] of [
    ["agent", config.image],
    ["gateway", config.gatewayImage],
  ] as const) {
    if (!inspectImage(image, config.dockerBin, env)) {
      return failed(executor, "image_missing", `image ${kind} absente`);
    }
  }

  return { ok: true, code: "ready", reason: "cage prête", executor };
}

export type ExecutorCagePreflight =
  | { ok: true; probes: ExecutorCageProbe[] }
  | { ok: false; probes: ExecutorCageProbe[]; error: string };

export async function preflightExecutorCage(
  executor: CageExecutor,
  deps?: ExecutorCageProbeDeps,
): Promise<ExecutorCagePreflight> {
  if (deps === undefined) deps = {};
  const reviewer: CageExecutor = executor === "codex" ? "claude-code" : "codex";
  const executors = deps.autoReview ? [executor, reviewer] : [executor];
  const probes: ExecutorCageProbe[] = [];
  for (const candidate of executors) {
    const probe = probeExecutorCage(candidate, deps);
    probes.push(probe);
    if (!probe.ok) {
      return { ok: false, probes, error: `${probe.executor} : ${probe.reason}` };
    }
  }

  const env = deps.env ?? process.env;
  const config = executorCageConfig(executor, env);
  try {
    const initialized = await (deps.initializeLifecycle ?? initializeSandboxLifecycleRuntime)({
      dockerBin: config.dockerBin,
      journalRoot: config.journalDir,
      keyRoot: config.keyDir,
      resultRoot: config.resultDir,
    });
    if (!initialized.clean) {
      const reason = initialized.reason ?? "réconciliation lifecycle non prouvée";
      const failure = failed(executor, "lifecycle_unavailable", reason);
      return { ok: false, probes: [...probes, failure], error: `${executor} : ${reason}` };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failure = failed(executor, "lifecycle_unavailable", reason);
    return { ok: false, probes: [...probes, failure], error: `${executor} : ${reason}` };
  }

  return { ok: true, probes };
}

export interface ExecutorCageRunOptions {
  executor: CageExecutor;
  workOrderId: string;
  worktreePath: string;
  intent: string;
  kind: "agent" | "reviewer";
  timeoutMs?: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /**
   * Spec 008 — pont hooks CLI (variante cage : `--settings` et env vus depuis la
   * cage, socket + shim bind-montés). Ignoré pour codex (phase 2, non câblé).
   */
  hookBridge?: CliRunHandle["cage"];
}

export interface ExecutorCageRunDeps {
  env?: NodeJS.ProcessEnv;
  runSandbox?: (options: SandboxRunOptions) => Promise<SandboxRunResult>;
}

function sandboxRequestLimit(env: NodeJS.ProcessEnv): number {
  const value = Number(env.BOBY_SANDBOX_GW_MAX_REQUESTS || 200);
  return Number.isSafeInteger(value) && value > 0 ? value : 200;
}

/**
 * Unique chemin d'exécution de la cage WorkOrder. `runInSandbox` porte la
 * lease, le journal causal, le courier scellé RW et le teardown prouvé.
 */
export async function runExecutorInCage(
  options: ExecutorCageRunOptions,
  deps?: ExecutorCageRunDeps,
): Promise<SandboxRunResult> {
  if (deps === undefined) deps = {};
  const env = deps.env ?? process.env;
  const config = executorCageConfig(options.executor, env);
  if (!config.apiKey?.trim()) {
    throw new Error(`cage WorkOrder : variable ${config.keyEnv} absente`);
  }
  const job = { id: options.workOrderId, intent: options.intent };
  const built = options.executor === "codex"
    ? options.kind === "agent" ? buildCodexAgentSandboxed(job) : buildCodexReviewerSandboxed(job)
    : options.kind === "agent" ? buildClaudeAgentSandboxed(job) : buildClaudeReviewerSandboxed(job);
  const runSandbox = deps.runSandbox ?? runInSandbox;
  // Spec 008 — les hooks ne concernent que claude ; `claude "$@"` reçoit `--settings`
  // en fin d'args, l'env du pont rejoint celui de la cage (buildCageEnv ne le strippe pas).
  // L'agent tourne `--print` en texte : avec le pont, on impose `stream-json` (même flux que
  // l'executor hôte, lu par formatClaudeLine/observeOutputLine) pour que le `result` — coût
  // réel, session_id — atteigne le pont. Le reviewer garde son texte brut : c'est le verdict.
  const hooks = options.executor === "codex" ? undefined : options.hookBridge;
  const hookArgs = hooks
    ? (options.kind === "agent" ? [...hooks.args, "--output-format", "stream-json", "--verbose"] : hooks.args)
    : [];
  return runSandbox({
    worktreePath: options.worktreePath,
    workspaceMode: options.kind === "agent" ? "rw" : "ro",
    command: built.command,
    args: hooks ? [...built.args, ...hookArgs] : built.args,
    stdin: built.stdin,
    env: hooks ? { ...built.env, ...hooks.env } : built.env,
    ...(hooks ? { hookBridge: hooks.mount } : {}),
    timeoutMs: options.timeoutMs ?? built.timeoutMs,
    imageTag: config.image,
    dockerBin: config.dockerBin,
    noSudo: true,
    requireRootless: true,
    user: "rootless",
    signal: options.signal,
    onStdout: options.onStdout,
    onStderr: options.onStderr,
    egressGateway: {
      apiKey: config.apiKey,
      keyDir: config.keyDir,
      maxRequests: sandboxRequestLimit(env),
      provider: config.provider,
    },
  });
}
