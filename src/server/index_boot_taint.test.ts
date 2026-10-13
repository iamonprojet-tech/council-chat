// Preuve du handler de taint Docker du bootstrap (`setSandboxLifecycleTaintHandler`
// dans `src/server/index.ts`).
//
// C'est la frontière de sûreté la plus lourde du boot : quand une commande
// Docker d'un run en cage devient causalement INCONNUE (client tué par signal,
// timeout, spawn error), le runtime sandbox est marqué `tainted` et le
// bootstrap doit — sans exception — journaliser, auditer, fermer les admissions
// puis sortir en code 1. Elle n'était jusqu'ici couverte par aucun test : le
// handler n'était jamais invoqué.
//
// Aucun daemon Docker réel. `BOBY_EXECUTOR_DOCKER_BIN` pointe sur un script
// fixture hors-ligne : il répond normalement au boot, puis se tue lui-même par
// SIGTERM dès qu'il voit une commande portée par le label du run (`boby.sandbox.run=`),
// ce qui est exactement la signature d'un transport Docker inconnu.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { linuxOnly } from "./test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime sandbox pris au boot");

const ENTRY = resolve(process.cwd(), "src/server/index.ts");
const STORE_URL = pathToFileURL(resolve(process.cwd(), "src/server/jobs/store.ts")).href;
const scratch: string[] = [];

process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface TaintRoot {
  dir: string;
  env: Record<string, string>;
  worktreeRoot: string;
}

function bootRoot(): TaintRoot {
  const dir = mkdtempSync(join(tmpdir(), "boby-index-taint-"));
  scratch.push(dir);
  const socketDir = join(dir, "boby-docker");
  const dataRoot = join(dir, "docker-data");
  const worktreeRoot = join(dir, "worktrees");
  mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 });
  for (const name of ["home", "logs", "workflows", "media"]) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  }
  const socketPath = join(socketDir, "docker.sock");
  const dockerHost = `unix://${socketPath}`;
  const epochFile = join(socketDir, "epoch.ready");
  const engineId = "taint-fixture-engine-1";
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "d".repeat(32),
    engine_id: engineId,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);

  // Le daemon répond normalement tant que la commande n'est pas portée par le
  // label du run : la réconciliation de boot reste propre. Dès la première
  // commande du run, le client Docker meurt par signal → transport inconnu.
  const dockerBin = join(dir, "docker-fixture.sh");
  writeFileSync(dockerBin, [
    "#!/bin/sh",
    'case "$*" in',
    "  *boby.sandbox.run=*) kill -TERM $$ ;;",
    "esac",
    'if [ "$1" = version ]; then printf \'28.0.0\\n\'; exit 0; fi',
    'if [ "$1" = info ]; then',
    '  case "$3" in',
    "    *SecurityOptions*) printf '[\"name=rootless\"]\\n' ;;",
    `    *) printf '"${engineId}"\\n' ;;`,
    "  esac",
    "  exit 0",
    "fi",
    "exit 0",
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(dockerBin, 0o700);

  return {
    dir,
    worktreeRoot,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: join(dir, "home"),
      NODE_ENV: "test",
      NO_COLOR: "1",
      NODE_NO_WARNINGS: "1",
      COUNCIL_PORT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      XDG_CONFIG_HOME: join(dir, "home", ".config"),
      BOBY_KEYCHAIN_FILE: join(dir, "keychain.json"),
      BOBY_GATEWAY_MASTER_KEY: "boby-test-only-master-key-never-use-prod-0001",
      BOBY_DB_PATH: join(dir, "council.sqlite"),
      BOBY_DATA_ROOT: dir,
      BOBY_LOG_DIR: join(dir, "logs"),
      BOBY_AUDIT_JSONL_PATH: join(dir, "audit.jsonl"),
      BOBY_WORKFLOWS_DIR: join(dir, "workflows"),
      BOBY_MEDIA_DIR: join(dir, "media"),
      BOBY_MEMORY_V2_BOOT_INDEX: "0",
      BOBY_WORKTREE_DIR: worktreeRoot,
      BOBY_DOCKER_REQUIRE_DEDICATED: "1",
      DOCKER_HOST: dockerHost,
      BOBY_DOCKER_SOCKET_PATH: socketPath,
      BOBY_DOCKER_EPOCH_FILE: epochFile,
      BOBY_DOCKER_DATA_ROOT: dataRoot,
      BOBY_EXECUTOR_DOCKER_BIN: dockerBin,
      BOBY_SANDBOX_RUNTIME_DIR: join(dir, "sandbox-runtime"),
      BOBY_SANDBOX_GATEWAY_KEY_DIR: join(dir, "sandbox-gw-tmp"),
      BOBY_SANDBOX_RESULT_DIR: join(dir, "sandbox-results"),
      BOBY_ENABLE_SANDBOX: "1",
      BOBY_SANDBOX_PROFILE: "saas-test",
      // Le bootstrap est un process FILS : sans propagation explicite, sa
      // couverture V8 est perdue (motif identique à src/server/live/index_bootstrap_live.test.ts).
      ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
    },
  };
}

function seedWorktreeReadyJob(root: TaintRoot, env: Record<string, string>): string {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const store = await import(${JSON.stringify(STORE_URL)});
    const { job } = store.createJob({ intent: "preuve taint transport Docker" });
    for (const state of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED"]) {
      store.appendRunEvent(job.id, state);
    }
    store.appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: ${JSON.stringify(root.worktreeRoot)} + "/" + job.id,
      branch: "feat/job-" + job.id,
    });
    process.stdout.write(job.id);
  `], { cwd: process.cwd(), env, encoding: "utf8" });
  assert.equal(result.status, 0, `semis impossible: ${result.stderr}`);
  const jobId = result.stdout.trim();
  mkdirSync(join(root.worktreeRoot, jobId), { recursive: true, mode: 0o700 });
  return jobId;
}

interface BootOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Démarre le bootstrap réel et attend sa mort : ici c'est le taint qui l'arrête. */
function bootUntilExit(env: Record<string, string>): Promise<BootOutcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`arrêt par taint jamais atteint\n${stdout}\n${stderr}`));
    }, 90_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); rejectPromise(error); });
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
  });
}

test("transport Docker inconnu pendant un run : admissions fermées, audit, arrêt code 1", LINUX_FLOCK, async () => {
  const root = bootRoot();
  const jobId = seedWorktreeReadyJob(root, root.env);
  const outcome = await bootUntilExit(root.env);

  // 1. Le handler de taint du bootstrap a bien été invoqué, avec le détail
  //    causal du run fautif (et pas une erreur générique).
  assert.match(outcome.stderr, /transport Docker causalement inconnu/);
  assert.match(outcome.stderr, /"kind":"docker-client-signal"/);
  assert.match(outcome.stderr, new RegExp(`"run_id":"[a-f0-9]{32}"`));
  // 2. L'arrêt coordonné a été déclenché PAR le taint, pas par un signal.
  assert.match(outcome.stdout, /"msg":"shutdown","signal":"sandbox-taint:docker-client-signal"/);
  // 3. Le runtime tainted interdit de prouver l'extinction : sortie en code 1.
  assert.match(outcome.stderr, /"msg":"shutdown sandbox non prouvé","reason":"runtime tainted/);
  assert.equal(outcome.code, 1, outcome.stderr.slice(-3000));
  // 4. L'évènement de sécurité est attesté dans la chaîne d'audit.
  assert.match(
    readFileSync(join(root.dir, "audit.jsonl"), "utf8"),
    /security\.sandbox_transport_tainted/,
  );
  assert.ok(jobId.length > 0);
});
