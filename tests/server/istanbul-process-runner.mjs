import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import coverageLib from "istanbul-lib-coverage";

import {
  CliNotFoundError,
  CliTimeoutError,
  runCliStream,
} from "../../src/server/connectors/process.ts";

function outputPath(argv) {
  const index = argv.indexOf("--out");
  if (index < 0 || !argv[index + 1]) throw new Error("--out requis");
  return resolve(argv[index + 1]);
}

async function collect(iterable) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks.join("");
}

assert.equal(
  await collect(runCliStream(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout)"],
    { input: "stream-input" },
  )),
  "stream-input",
);

let partial = "";
await assert.rejects(async () => {
  for await (const chunk of runCliStream(
    process.execPath,
    ["-e", "process.stdout.write('partial'); process.stderr.write('failure'); process.exit(7)"],
  )) partial += chunk;
}, /code 7.*failure/u);
assert.equal(partial, "partial");

await assert.rejects(
  collect(runCliStream("/definitely/missing/boby-cli", [])),
  CliNotFoundError,
);

await assert.rejects(
  collect(runCliStream(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 20 })),
  CliTimeoutError,
);

const controller = new AbortController();
setTimeout(() => controller.abort(), 20);
await assert.rejects(
  collect(runCliStream(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    signal: controller.signal,
  })),
);

const alreadyAborted = new AbortController();
alreadyAborted.abort();
await assert.rejects(
  collect(runCliStream(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    signal: alreadyAborted.signal,
  })),
);

const early = runCliStream(
  process.execPath,
  ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)"],
);
assert.equal((await early.next()).value, "ready");
await early.return();

const { startExecution } = await import("../../src/server/executor.ts");
assert.deepEqual(await startExecution("missing-for-default-deps", () => {}), {
  ok: false,
  error: "Work order introuvable.",
});

const rootless = await import("../../scripts/rootless-build-test.mjs");
const isolatedPaths = rootless.createIsolatedPaths();
assert.match(isolatedPaths.runtime, /^\/run\/user\/[1-9][0-9]*\/boby-build-test\//u);
assert.match(isolatedPaths.nonce, /^[a-f0-9]{32}$/u);
rootless.assertAllowedHost(`unix://${isolatedPaths.socket}`);
assert.equal(rootless.buildDaemonPath(), "/usr/local/sbin:/usr/sbin:/sbin");

const childCoverage = [];
const scratch = mkdtempSync(join(tmpdir(), "boby-istanbul-executor-"));
try {
  for (const name of [
    "create-fails",
    "preflight-error",
    "preflight-string",
    "agent-fails-cleanup",
    "agent-fails-cleanup-default",
    "empty-cleanup",
    "empty-cleanup-default",
    "capture-fails",
    "capture-base",
    "capture-clean",
    "review-aborted",
    "review-fails",
    "review-throws-string",
    "review-base",
    "review-fails-claude",
  ]) {
    const scenarioRoot = join(scratch, name);
    mkdirSync(join(scenarioRoot, "logs"), { recursive: true, mode: 0o700 });
    const childReport = join(scenarioRoot, "coverage.json");
    const child = spawnSync(process.execPath, [
      "--experimental-test-module-mocks",
      "--experimental-strip-types",
      "--import",
      "./tests/server/istanbul-process-loader.mjs",
      "tests/server/executor_fault_boundaries.test.ts",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        BOBY_EXECUTOR_FAULT_SCENARIO: name,
        BOBY_ISTANBUL_CHILD_REPORT: childReport,
        NODE_ENV: "test",
        BOBY_DB_PATH: join(scenarioRoot, "executor.sqlite"),
        BOBY_LOG_DIR: join(scenarioRoot, "logs"),
        BOBY_AUDIT_JSONL_PATH: join(scenarioRoot, "audit.jsonl"),
        BOBY_KEYCHAIN_FILE: join(scenarioRoot, "keychain.json"),
        BOBY_GATEWAY_MASTER_KEY: "boby-istanbul-executor-test-never-production-0001",
      },
    });
    assert.equal(
      child.status,
      0,
      name + " a échoué\nstdout:\n" + child.stdout + "\nstderr:\n" + child.stderr,
    );
    childCoverage.push(JSON.parse(readFileSync(childReport, "utf8")));
  }

  for (const name of ["grok", "claude", "kimi", "gemini"]) {
    const scenarioRoot = join(scratch, "connector-" + name);
    mkdirSync(join(scenarioRoot, "home"), { recursive: true, mode: 0o700 });
    const childReport = join(scenarioRoot, "coverage.json");
    const child = spawnSync(process.execPath, [
      "--experimental-strip-types",
      "--import",
      "./tests/server/istanbul-process-loader.mjs",
      "tests/server/connector_fake_cli_coverage.test.ts",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        BOBY_FAKE_CONNECTOR_SCENARIO: name,
        BOBY_ISTANBUL_CHILD_REPORT: childReport,
        HOME: join(scenarioRoot, "home"),
        NODE_ENV: "test",
      },
    });
    assert.equal(
      child.status,
      0,
      name + " a échoué\nstdout:\n" + child.stdout + "\nstderr:\n" + child.stderr,
    );
    childCoverage.push(JSON.parse(readFileSync(childReport, "utf8")));
  }

  const testFiles = [
    "tests/server/test_reporters_probe.mjs",
    "src/server/agentic/identity.test.ts",
    "src/server/agentic/routes_inject.test.ts",
    "src/server/agentic/resume_confirm_required.test.ts",
    "src/server/editor/project_routes.test.ts",
    "src/server/editor/project_review_regressions.test.ts",
    "src/server/media/media.test.ts",
    "src/server/memory_v2/scope.test.ts",
    "src/server/memory_v2/scope_without_fts.test.ts",
    "tests/server/orchestrator_request_admission.test.ts",
    "tests/server/unified_ws.test.ts",
    "tests/server/boby_docker_monitor.test.ts",
    "tests/server/boby_docker_monitor_failure.test.ts",
    "tests/server/boby_docker_ready.test.ts",
    "tests/server/boby_reset_gate.test.ts",
    "tests/server/boby_reset_gate_receipts.test.ts",
    "tests/server/libexec_admission.test.ts",
    "tests/server/libexec_installed_contract.test.ts",
    "tests/server/runtime_drift.test.ts",
    "src/server/app_disabled_provider.test.ts",
    "src/server/agentic/cli_driver.test.ts",
    "src/server/agentic/loop_result_access.test.ts",
    "src/server/agentic/tool_result_store.test.ts",
    "src/server/billing/usage.test.ts",
    "src/server/connectors/cli-effort.test.ts",
    "src/server/connectors/gemini-cli.test.ts",
    "src/server/connectors/health_contract.test.ts",
    "src/server/connectors/kimi_exit_contract.test.ts",
    "src/server/connectors_marketplace/marketplace_ready_route.test.ts",
    "src/server/conversation_restore_inject.test.ts",
    "src/server/engine/plan_approval.test.ts",
    "src/server/engine/mission_resume.test.ts",
    "src/server/engine/routes_audit_self.test.ts",
    "src/server/engine/routes_plan_decision.test.ts",
    "src/server/engine/run_engine.test.ts",
    "src/server/engine/verify_abort.test.ts",
    "src/server/engine/verify_identity.test.ts",
    "src/server/engine/verify_step.test.ts",
    "src/server/engine/workspace_context.test.ts",
    "src/server/health/monitor_contract.test.ts",
    "src/server/health/degradation_routes.test.ts",
    "src/server/jobs/gateway_token_transport.test.ts",
    "src/server/jobs/sandbox_gateway.test.ts",
    "src/server/jobs/sandbox_lifecycle_readiness.test.ts",
    "src/server/mcp/external/routes_failures.test.ts",
    "src/server/mcp/external/routes_oauth_budget.test.ts",
    "src/server/mcp/external/routes_status.test.ts",
    "src/server/mcp/gateway/state_contract.test.ts",
    "src/server/memory_v2/memory_v2.test.ts",
    "src/server/projects/archive_restore.test.ts",
    "src/server/projects/archive_restore_routes.test.ts",
    "src/server/projects/lifecycle.test.ts",
    "src/server/projects/builds.test.ts",
    "tests/server/legacy_patch_protocol.test.ts",
    "src/server/projects/templates.test.ts",
    "src/server/projects/workspace.test.ts",
    "src/server/projects/launch_workspace.test.ts",
    "src/server/projects/projects_inject.test.ts",
    "src/server/projects/guards.test.ts",
    "src/server/projects/workspace_lifecycle_contract.test.ts",
    "src/server/projects/verification_input.test.ts",
    "src/server/routes/memory_v2.test.ts",
    "src/server/routes/terminal_ws_auth.test.ts",
    "src/server/safety/auth_inject.test.ts",
    "src/server/sandbox/executor_cage.test.ts",
    "src/web/lib/agentic_approval_receipt.test.ts",
    "src/web/lib/api_transport.test.ts",
    "src/web/lib/connector_selection.test.ts",
    "src/server/connectors/request_admission.test.ts",
    "src/web/lib/pricing.test.ts",
    "tests/server/orchestrator_consensus_gate.test.ts",
    "tests/server/orchestrator_conversation_mode.test.ts",
    "tests/server/orchestrator_thinking.test.ts",
    "scripts/rootless-build-test.test.mjs",
  ];
  for (const [index, file] of testFiles.entries()) {
    const scenarioRoot = join(scratch, "suite-" + index);
    mkdirSync(join(scenarioRoot, "logs"), { recursive: true, mode: 0o700 });
    mkdirSync(join(scenarioRoot, "workflows"), { recursive: true, mode: 0o700 });
    mkdirSync(join(scenarioRoot, "media"), { recursive: true, mode: 0o700 });
    mkdirSync(join(scenarioRoot, "home"), { recursive: true, mode: 0o700 });
    const childReport = join(scenarioRoot, "coverage.json");
    const rootlessCliReport = file === "scripts/rootless-build-test.test.mjs"
      ? join(scenarioRoot, "rootless-cli-coverage.json")
      : undefined;
    const rootlessCliErrorReport = file === "scripts/rootless-build-test.test.mjs"
      ? join(scenarioRoot, "rootless-cli-error-coverage.json")
      : undefined;
    const rootlessCliSignalReport = file === "scripts/rootless-build-test.test.mjs"
      ? join(scenarioRoot, "rootless-cli-signal-coverage.json")
      : undefined;
    const child = spawnSync(process.execPath, [
      "--experimental-test-module-mocks",
      "--experimental-strip-types",
      "--import",
      "./tests/server/istanbul-process-loader.mjs",
      file,
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        HOME: join(scenarioRoot, "home"),
        BOBY_ISTANBUL_CHILD_REPORT: childReport,
        ...(rootlessCliReport
          ? {
              BOBY_ISTANBUL_CLI_REPORT: rootlessCliReport,
              BOBY_ISTANBUL_CLI_ERROR_REPORT: rootlessCliErrorReport,
              BOBY_ISTANBUL_CLI_SIGNAL_REPORT: rootlessCliSignalReport,
            }
          : {}),
        NODE_ENV: "test",
        BOBY_DB_PATH: join(scenarioRoot, "test.sqlite"),
        BOBY_LOG_DIR: join(scenarioRoot, "logs"),
        BOBY_AUDIT_JSONL_PATH: join(scenarioRoot, "audit.jsonl"),
        BOBY_WORKFLOWS_DIR: join(scenarioRoot, "workflows"),
        BOBY_MEDIA_DIR: join(scenarioRoot, "media"),
        BOBY_KEYCHAIN_FILE: join(scenarioRoot, "keychain.json"),
        BOBY_GATEWAY_MASTER_KEY: "boby-istanbul-suite-test-never-production-0001",
      },
    });
    assert.equal(
      child.status,
      0,
      file + " a échoué\nstdout:\n" + child.stdout + "\nstderr:\n" + child.stderr,
    );
    childCoverage.push(JSON.parse(readFileSync(childReport, "utf8")));
    if (rootlessCliReport && rootlessCliErrorReport && rootlessCliSignalReport) {
      childCoverage.push(JSON.parse(readFileSync(rootlessCliReport, "utf8")));
      childCoverage.push(JSON.parse(readFileSync(rootlessCliErrorReport, "utf8")));
      childCoverage.push(JSON.parse(readFileSync(rootlessCliSignalReport, "utf8")));
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const reportPath = outputPath(process.argv.slice(2));
const coverageMap = coverageLib.createCoverageMap({});
coverageMap.merge(globalThis.__coverage__ ?? {});
for (const coverage of childCoverage) coverageMap.merge(coverage);
const processTarget = resolve(process.cwd(), "src/server/connectors/process.ts");
const executorTarget = resolve(process.cwd(), "src/server/executor.ts");
assert.ok(coverageMap.files().includes(processTarget), "couverture Istanbul process.ts absente");
assert.ok(coverageMap.files().includes(executorTarget), "couverture Istanbul executor.ts absente");
writeFileSync(reportPath, JSON.stringify(coverageMap.toJSON()) + "\n", { mode: 0o600 });
