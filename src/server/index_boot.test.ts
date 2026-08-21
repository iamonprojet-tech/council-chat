// Preuve de bootstrap process : `src/server/index.ts` n'est jamais importable
// (top-level await + listen + process.exit). On l'exécute donc réellement en
// sous-processus, avec un daemon Docker simulé hors-ligne et des racines
// jetables, puis on prouve l'arrêt coordonné par signal.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ENTRY = resolve(process.cwd(), "src/server/index.ts");
const scratch: string[] = [];

process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface DockerFixture {
  /** exit code de `docker version --format` : 0 = daemon joignable. */
  versionStatus: number;
  /** SecurityOptions renvoyées par `docker info` (rootless ou non). */
  rootless: boolean;
}

function bootRoot(docker: DockerFixture = { versionStatus: 0, rootless: true }): {
  dir: string;
  env: Record<string, string>;
} {
  const dir = mkdtempSync(join(tmpdir(), "boby-index-boot-"));
  scratch.push(dir);
  const socketDir = join(dir, "boby-docker");
  const dataRoot = join(dir, "docker-data");
  mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  for (const name of ["home", "logs", "workflows", "media"]) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  }
  const socketPath = join(socketDir, "docker.sock");
  const dockerHost = `unix://${socketPath}`;
  const epochFile = join(socketDir, "epoch.ready");
  const engineId = "boot-fixture-engine-1";
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "b".repeat(32),
    engine_id: engineId,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);

  const dockerBin = join(dir, "docker-fixture.sh");
  writeFileSync(dockerBin, [
    "#!/bin/sh",
    'if [ "$1" = version ]; then',
    `  printf '28.0.0\\n'; exit ${docker.versionStatus}`,
    "fi",
    'if [ "$1" = info ]; then',
    '  case "$3" in',
    `    *SecurityOptions*) printf '${docker.rootless ? '["name=rootless"]' : '["name=seccomp"]'}\\n' ;;`,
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
      BOBY_LOG_DIR: join(dir, "logs"),
      BOBY_AUDIT_JSONL_PATH: join(dir, "audit.jsonl"),
      BOBY_WORKFLOWS_DIR: join(dir, "workflows"),
      BOBY_MEDIA_DIR: join(dir, "media"),
      BOBY_MEMORY_V2_BOOT_INDEX: "0",
      BOBY_DOCKER_REQUIRE_DEDICATED: "1",
      DOCKER_HOST: dockerHost,
      BOBY_DOCKER_SOCKET_PATH: socketPath,
      BOBY_DOCKER_EPOCH_FILE: epochFile,
      BOBY_DOCKER_DATA_ROOT: dataRoot,
      BOBY_EXECUTOR_DOCKER_BIN: dockerBin,
      BOBY_SANDBOX_RUNTIME_DIR: join(dir, "sandbox-runtime"),
      BOBY_SANDBOX_GATEWAY_KEY_DIR: join(dir, "sandbox-gw-tmp"),
      BOBY_SANDBOX_RESULT_DIR: join(dir, "sandbox-results"),
    },
  };
}

interface BootOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * Démarre le bootstrap réel puis envoie `signal` dès que `readyMarker` est vu
 * (ou immédiatement si le process meurt seul).
 */
function bootServer(env: Record<string, string>, options: {
  signal?: NodeJS.Signals;
  readyMarker?: string;
  repeatSignal?: boolean;
} = {}): Promise<BootOutcome> {
  const readyMarker = options.readyMarker ?? "backend prêt";
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    let signalled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`bootstrap sans marqueur "${readyMarker}"\n${stdout}\n${stderr}`));
    }, 45_000);
    const maybeSignal = () => {
      if (signalled || !options.signal || !stdout.includes(readyMarker)) return;
      signalled = true;
      child.kill(options.signal);
      // Un second signal doit retomber sur la même promesse d'arrêt.
      if (options.repeatSignal) child.kill(options.signal);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; maybeSignal(); });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); rejectPromise(error); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

test("bootstrap nominal : listen, réconciliations, puis arrêt coordonné SIGTERM", async () => {
  const { dir, env } = bootRoot();
  const outcome = await bootServer(env, { signal: "SIGTERM" });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /Token d'authentification créé/);
  assert.match(outcome.stdout, /"msg":"allowlist executor amorcée[^"]*"/);
  assert.match(outcome.stdout, /"msg":"audit chain OK"/);
  assert.match(outcome.stdout, /"msg":"telegram bot inactif","reason":"no_token"/);
  assert.match(outcome.stdout, /"msg":"boby pipeline démarré","agent_mode":"stub","sandbox_active":false/);
  assert.match(outcome.stdout, /"msg":"backend prêt"/);
  assert.match(outcome.stdout, /"msg":"shutdown","signal":"SIGTERM"/);
  // Le shutdown prouve l'absence de résidu : aucun courier actif ne survit.
  assert.equal(outcome.stdout.includes("shutdown sandbox non prouvé"), false);
  const audit = readFileSync(join(dir, "audit.jsonl"), "utf8");
  assert.match(audit, /system\.shutdown/);
  assert.match(audit, /auth\.bootstrap/);
});

test("bootstrap SIGTERM répété : un second signal ne relance pas un second arrêt", async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(env, { signal: "SIGTERM", repeatSignal: true });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.stdout.match(/"msg":"shutdown"/g)?.length, 1);
});

test("bootstrap SIGHUP : arrêt coordonné identique", async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(env, { signal: "SIGHUP" });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /"msg":"shutdown","signal":"SIGHUP"/);
});

test("sandbox demandée + daemon non rootless : agent dangereux forcé à stub", async () => {
  const { env } = bootRoot({ versionStatus: 0, rootless: false });
  const outcome = await bootServer(
    { ...env, BOBY_ENABLE_SANDBOX: "1", BOBY_AGENT: "claude" },
    { signal: "SIGTERM" },
  );
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /BOBY_AGENT forcé à 'stub' \(fail closed\)/);
  assert.match(outcome.stdout, /"previous_agent":"claude"/);
  assert.match(outcome.stdout, /"reason":"daemon Docker non rootless"/);
  assert.match(outcome.stdout, /"sandbox_active":false/);
});

test("sandbox demandée, Docker injoignable, agent déjà stub : aucun forçage bruyant", async () => {
  const { env } = bootRoot({ versionStatus: 1, rootless: true });
  const outcome = await bootServer(
    { ...env, BOBY_ENABLE_SANDBOX: "1", BOBY_AGENT: "stub" },
    { signal: "SIGTERM" },
  );
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /stub déjà actif, OK/);
  assert.equal(outcome.stdout.includes("fail closed"), false);
});

test("sandbox demandée et prouvée rootless : cage activée pour le runner", async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(
    { ...env, BOBY_ENABLE_SANDBOX: "1", BOBY_SANDBOX_PROFILE: "asset-render" },
    { signal: "SIGTERM" },
  );
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /cage Docker rootless activée pour l'agent runner/);
  assert.match(outcome.stdout, /"sandbox_active":true,"sandbox_profile":"asset-render"/);
});

test("agent hôte sans cage : BOBY_AGENT=codex refusé et audité", async () => {
  const { dir, env } = bootRoot();
  const outcome = await bootServer({ ...env, BOBY_AGENT: "codex" }, { signal: "SIGTERM" });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /agent hôte refusé/);
  assert.match(outcome.stdout, /"requested_agent":"codex"/);
  assert.match(
    readFileSync(join(dir, "audit.jsonl"), "utf8"),
    /security\.unsandboxed_agent_blocked/,
  );
});

test("résidu sandbox au boot : runtime dégradé audité, le service reste inspectable", async () => {
  const { dir, env } = bootRoot();
  const journalRoot = join(dir, "sandbox-runtime");
  mkdirSync(journalRoot, { recursive: true, mode: 0o700 });
  writeFileSync(join(journalRoot, "run-residuel.json"), "{}\n", { mode: 0o600 });
  const outcome = await bootServer(env, { signal: "SIGTERM" });
  // Le boot ne bloque pas : le service reste joignable pour investiguer, mais
  // la dégradation est bruyante (stderr) et attestée dans l'audit.
  assert.match(outcome.stderr, /réconciliation automatique non prouvée/);
  assert.match(outcome.stderr, /"reason":"sandbox lifecycle: entrée inconnue dans le journal"/);
  assert.match(
    readFileSync(join(dir, "audit.jsonl"), "utf8"),
    /security\.sandbox_runtime_degraded/,
  );
  assert.match(outcome.stdout, /"msg":"backend prêt"/);
});

test("frontière daemon dédié absente : crash fatal tracé puis arrêt code 1", async () => {
  const { dir, env } = bootRoot();
  const { BOBY_DOCKER_REQUIRE_DEDICATED: _omitted, ...withoutBoundary } = env;
  const outcome = await bootServer(withoutBoundary, { readyMarker: '"msg":"shutdown"' });
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /process\.uncaughtException/);
  assert.match(outcome.stderr, /daemon Docker dédié non exigé/);
  assert.match(outcome.stdout, /"signal":"fatal:uncaughtException"/);
  assert.match(readFileSync(join(dir, "audit.jsonl"), "utf8"), /process\.crash/);
});
