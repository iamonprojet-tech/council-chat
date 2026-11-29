// Preuve de bootstrap process : `src/server/index.ts` n'est jamais importable
// (top-level await + listen + process.exit). On l'exécute donc réellement en
// sous-processus, avec un daemon Docker simulé hors-ligne et des racines
// jetables, puis on prouve l'arrêt coordonné par signal.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { linuxOnly } from "./test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime sandbox pris au boot");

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
      BOBY_DATA_ROOT: dir,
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
  pid: number | undefined;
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
      resolvePromise({ pid: child.pid, code, signal, stdout, stderr });
    });
  });
}

test("bootstrap nominal : listen, réconciliations, puis arrêt coordonné SIGTERM", LINUX_FLOCK, async () => {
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
  if (process.env.NODE_V8_COVERAGE) {
    const reports = readdirSync(process.env.NODE_V8_COVERAGE)
      .filter((name) => name.startsWith(`coverage-${outcome.pid}-`));
    assert.ok(reports.length > 0, "le bootstrap fils doit remonter sa propre couverture V8");
    const scripts = reports.flatMap((name) => JSON.parse(readFileSync(join(process.env.NODE_V8_COVERAGE!, name), "utf8")).result);
    const entry = scripts.find((script) => script.url === pathToFileURL(ENTRY).href);
    assert.ok(entry?.functions.some((fn: { ranges: { count: number }[] }) => fn.ranges.some((range) => range.count > 0)),
      "la couverture remontée doit contenir l'entrée réellement exécutée");
  }
});

test("bootstrap SIGTERM répété : un second signal ne relance pas un second arrêt", LINUX_FLOCK, async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(env, { signal: "SIGTERM", repeatSignal: true });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.stdout.match(/"msg":"shutdown"/g)?.length, 1);
});

test("le bootstrap réémet un plan expiré sans approuver ni exécuter la mission", LINUX_FLOCK, async () => {
  const { dir, env } = bootRoot();
  const seeded = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createConversation, db } from './src/server/db.ts';
    import { createEngineRun } from './src/server/engine/store.ts';
    import { createPlanConfirm } from './src/server/engine/plan_approval.ts';
    const conversation = createConversation('boot approval fixture', 'projet', null);
    const run = createEngineRun({ conversation_id: conversation.id, goal: 'reprendre après arrêt' });
    const confirm = createPlanConfirm(run, 'PLAN: attendre une décision explicite', run.goal, 'bibi');
    db.prepare('UPDATE tools_pending_confirm SET expires_at=? WHERE id=?')
      .run(new Date(Date.now() - 60000).toISOString(), confirm);
    const previous = db.prepare('SELECT args_json FROM tools_pending_confirm WHERE id=?').get(confirm);
    writeFileSync(join(process.env.BOBY_DATA_ROOT, 'seeded.json'), JSON.stringify({ id: run.id, confirm, args: previous.args_json }));
    db.close();
  `], { cwd: process.cwd(), env, encoding: "utf8", timeout: 10_000 });
  assert.equal(seeded.status, 0, seeded.stderr);
  const before = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  const outcome = await bootServer(env, { signal: "SIGTERM" });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /missions en attente d'approbation : 1 reprise\(s\), 1 confirmation\(s\) réémise\(s\)/);
  const database = new DatabaseSync(env.BOBY_DB_PATH, { readOnly: true });
  try {
    const run = database.prepare("SELECT * FROM engine_runs WHERE id=?").get(before.id)!;
    assert.equal(run.status, "awaiting_plan_approval");
    assert.equal(run.finished_at, null);
    assert.equal(run.agentic_run_id, null);
    assert.equal(run.patch_proposal_id, null);
    assert.notEqual(run.confirm_id, before.confirm);
    const confirmation = database.prepare("SELECT * FROM tools_pending_confirm WHERE id=?").get(run.confirm_id)!;
    assert.equal(confirmation.status, "pending");
    assert.equal(confirmation.decided_at, null);
    assert.equal(confirmation.args_json, before.args);
    const kinds = database.prepare("SELECT kind FROM audit_events WHERE json_extract(payload_json, '$.run_id')=?")
      .all(before.id).map((row) => row.kind);
    assert.ok(kinds.includes("engine.awaiting_approval_preserved"));
    assert.ok(kinds.includes("engine.plan.confirm_reissued"));
  } finally { database.close(); }
});

test("bootstrap SIGHUP : arrêt coordonné identique", LINUX_FLOCK, async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(env, { signal: "SIGHUP" });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /"msg":"shutdown","signal":"SIGHUP"/);
});

test("sandbox demandée + daemon non rootless : agent dangereux forcé à stub", LINUX_FLOCK, async () => {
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

test("sandbox demandée, Docker injoignable, agent déjà stub : aucun forçage bruyant", LINUX_FLOCK, async () => {
  const { env } = bootRoot({ versionStatus: 1, rootless: true });
  const outcome = await bootServer(
    { ...env, BOBY_ENABLE_SANDBOX: "1", BOBY_AGENT: "stub" },
    { signal: "SIGTERM" },
  );
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /stub déjà actif, OK/);
  assert.equal(outcome.stdout.includes("fail closed"), false);
});

test("sandbox demandée et prouvée rootless : cage activée pour le runner", LINUX_FLOCK, async () => {
  const { env } = bootRoot();
  const outcome = await bootServer(
    { ...env, BOBY_ENABLE_SANDBOX: "1", BOBY_SANDBOX_PROFILE: "asset-render" },
    { signal: "SIGTERM" },
  );
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /cage Docker rootless activée pour l'agent runner/);
  assert.match(outcome.stdout, /"sandbox_active":true,"sandbox_profile":"asset-render"/);
});

test("agent hôte sans cage : BOBY_AGENT=codex refusé et audité", LINUX_FLOCK, async () => {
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

test("résidu sandbox au boot : runtime dégradé audité, le service reste inspectable", LINUX_FLOCK, async () => {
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

// Daemon dédié exigé mais frontière incomplète (VPS mal configuré) : toujours fatal. Sans
// l'exigence, le serveur démarre sans cage (index_boot_absent.test.ts).
test("frontière daemon dédié incomplète : crash fatal tracé puis arrêt code 1", async () => {
  const { dir, env } = bootRoot();
  const { DOCKER_HOST: _omitted, ...withoutBoundary } = env;
  const outcome = await bootServer(withoutBoundary, { readyMarker: '"msg":"shutdown"' });
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /process\.uncaughtException/);
  assert.match(outcome.stderr, /frontière daemon dédié incomplète/);
  assert.match(outcome.stdout, /"signal":"fatal:uncaughtException"/);
  assert.match(readFileSync(join(dir, "audit.jsonl"), "utf8"), /process\.crash/);
});
