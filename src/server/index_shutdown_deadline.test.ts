// Preuve de la DEADLINE d'arrêt du bootstrap (`src/server/index.ts`) : le bloc
// `catch` de `gracefulShutdown` (exitCode = 1 + log « shutdown incomplet »).
//
// `awaitShutdownQuiescence` n'arme sa deadline de 30 s que lorsque le runtime
// sandbox n'est PAS tainted (`securityTaint === false`). Le seul moyen honnête
// de la faire expirer est de tenir le drain executor ouvert :
// `awaitActiveRunsDrain` boucle tant que `activeRuns` n'est pas vide, et un run
// n'est retiré d'`activeRuns` qu'au `close` du process fils — c'est-à-dire
// quand TOUS ses pipes stdio sont fermés, pas seulement à son `exit`.
//
// Le fixture CLAUDE_CLI détache donc un petit-fils via `setsid` : il sort du
// groupe de processus, survit au SIGKILL de groupe de `killAllActiveRuns()`
// (`killTree` → `process.kill(-pid)`) et garde les pipes stdout/stderr ouverts.
// Le `close` n'arrive jamais, le drain ne se termine pas, la deadline gagne la
// course, le bootstrap journalise « shutdown incomplet » et sort en code 1.
//
// Ce scénario couvre SIGHUP. La propriété du coordinateur sur SIGTERM/SIGINT
// est également vérifiée dans mcp/gateway/state_shutdown.test.ts.
//
// Aucun daemon Docker réel : le fixture docker est bénin (mêmes réponses
// `version`/`info` que src/server/index_boot.test.ts).
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { linuxOnly } from "./test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime sandbox pris au boot");

const ENTRY = resolve(process.cwd(), "src/server/index.ts");
const DB_URL = pathToFileURL(resolve(process.cwd(), "src/server/db.ts")).href;

/** Deadline codée en dur dans src/server/index.ts (`30_000`). */
const SHUTDOWN_DEADLINE_MS = 30_000;

const scratch: string[] = [];
process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  return await new Promise<number>((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

interface DeadlineRoot {
  dir: string;
  projectDir: string;
  holderPidFile: string;
  port: number;
  env: Record<string, string>;
}

async function bootRoot(): Promise<DeadlineRoot> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-shutdown-deadline-")));
  scratch.push(dir);
  const socketDir = join(dir, "boby-docker");
  const dataRoot = join(dir, "docker-data");
  const projectDir = join(dir, "project");
  mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  mkdirSync(projectDir, { recursive: true, mode: 0o700 });
  for (const name of ["home", "logs", "workflows", "media"]) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  }

  const socketPath = join(socketDir, "docker.sock");
  const dockerHost = `unix://${socketPath}`;
  const epochFile = join(socketDir, "epoch.ready");
  const engineId = "deadline-fixture-engine-1";
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "e".repeat(32),
    engine_id: engineId,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);

  // Fixture docker BÉNIN : la réconciliation de boot reste propre, rien n'est
  // tainted — c'est la condition pour que la deadline soit armée du tout.
  const dockerBin = join(dir, "docker-fixture.sh");
  writeFileSync(dockerBin, [
    "#!/bin/sh",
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

  // Fixture CLAUDE_CLI : consomme le prompt sur stdin puis sort, MAIS laisse
  // derrière lui un petit-fils détaché (`setsid`) qui hérite des pipes
  // stdout/stderr. Le `close` du fils ne peut donc pas arriver.
  // Le petit-fils écrit son propre PID (via `$$` avant `exec`, donc exact même
  // si `setsid` a dû forker) pour un nettoyage déterministe en fin de test.
  // `--version` est court-circuité : le moniteur de santé (`cliAvailable`)
  // interroge le même binaire au boot et n'a pas à créer de petit-fils. Le
  // fichier de PID reste ainsi le compte EXACT des lancements executor.
  const holderPidFile = join(dir, "holder.pid");
  const claudeBin = join(dir, "claude-fixture.sh");
  writeFileSync(claudeBin, [
    "#!/bin/sh",
    "PATH=/usr/local/bin:/usr/bin:/bin",
    "export PATH",
    'case "$1" in --version) printf \'claude-fixture 1.0.0\\n\'; exit 0 ;; esac',
    'setsid /bin/sh -c \'echo $$ >> "$CLAUDE_TEST_HOLDER_PIDFILE"; exec /bin/sleep 120\' &',
    "cat > /dev/null",
    "exit 0",
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(claudeBin, 0o700);

  const port = await freePort();

  return {
    dir,
    projectDir,
    holderPidFile,
    port,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: join(dir, "home"),
      NODE_ENV: "test",
      NO_COLOR: "1",
      NODE_NO_WARNINGS: "1",
      COUNCIL_PORT: String(port),
      COUNCIL_COOKIE_SECURE: "false",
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
      EXECUTOR_ALLOWED_ROOTS: projectDir,
      CLAUDE_CLI: claudeBin,
      CLAUDE_TEST_HOLDER_PIDFILE: holderPidFile,
      // Sans propagation explicite, la couverture V8 du sous-processus (donc de
      // index.ts, qui n'est JAMAIS importable) serait perdue.
      ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
    },
  };
}

/** Sème un work order approuvé, exécutable sur l'hôte, dans la base du test. */
function seedApprovedWorkOrder(root: DeadlineRoot): string {
  const payload = {
    project_name: "deadline",
    project_path: root.projectDir,
    goal: "tenir le drain executor ouvert",
    executor: "claude-code",
    tasks: ["t"],
    constraints: [],
    files_to_create: [],
    files_to_modify: [],
    acceptance_criteria: ["a"],
    risk_level: "low",
    requires_human_approval: true,
    isolation: "host",
  };
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const db = await import(${JSON.stringify(DB_URL)});
    const row = db.insertWorkOrder(null, ${JSON.stringify(payload)});
    if (!db.decideWorkOrder(row.id, "approved")) throw new Error("approbation refusée");
    process.stdout.write(row.id);
  `], { cwd: process.cwd(), env: root.env, encoding: "utf8" });
  assert.equal(result.status, 0, `semis impossible: ${result.stderr}`);
  const id = result.stdout.trim();
  assert.ok(id.length > 0, "work order sans id");
  return id;
}

interface Server {
  readonly stdout: () => string;
  readonly stderr: () => string;
  waitForStdout: (needle: string, timeoutMs: number) => Promise<void>;
  signal: (sig: NodeJS.Signals) => void;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  kill: () => void;
}

function startServer(env: Record<string, string>): Server {
  const child = spawn(process.execPath, [ENTRY], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => { out += chunk; });
  child.stderr.on("data", (chunk: string) => { err += chunk; });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.once("close", (code, sig) => done({ code, signal: sig }));
  });
  return {
    stdout: () => out,
    stderr: () => err,
    async waitForStdout(needle, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (out.includes(needle)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`marqueur « ${needle} » jamais vu\n--- stdout ---\n${out.slice(-4000)}\n--- stderr ---\n${err.slice(-4000)}`);
    },
    signal: (sig) => { child.kill(sig); },
    exited,
    kill: () => { try { child.kill("SIGKILL"); } catch { /* déjà mort */ } },
  };
}

async function waitFile(path: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const raw = readFileSync(path, "utf8").trim();
      if (raw.length > 0) return raw;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`fichier ${path} jamais écrit`);
}

test(
  "run executor non drainable : la deadline de 30 s expire, « shutdown incomplet » et sortie code 1",
  { ...LINUX_FLOCK, timeout: 90_000 },
  async () => {
    const root = await bootRoot();
    const workOrderId = seedApprovedWorkOrder(root);
    const server = startServer(root.env);
    const base = `http://127.0.0.1:${root.port}`;
    const holderPids: number[] = [];

    try {
      await server.waitForStdout('"msg":"backend prêt"', 60_000);

      // 1. Session réelle : token du coffre jetable → cookie de session.
      const secrets = JSON.parse(readFileSync(root.env.BOBY_KEYCHAIN_FILE, "utf8")) as
        Record<string, string>;
      const token = secrets["council-chat:auth-token"];
      assert.equal(typeof token, "string", "token d'auth absent du coffre de test");
      const login = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      assert.equal(login.status, 200, await login.text());
      const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      assert.match(cookie, /hermes_session=/);

      // 2. Démarrage RÉEL du run hôte (le fixture CLAUDE_CLI détache le petit-fils).
      const runResponse = await fetch(`${base}/api/executor/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ workOrderId }),
      });
      const runBody = await runResponse.json() as { ok?: boolean; error?: string };
      assert.equal(runResponse.status, 200, JSON.stringify(runBody));
      assert.equal(runBody.ok, true, JSON.stringify(runBody));
      await server.waitForStdout('"line":"Exécution via claude-code', 20_000);

      // 3. Le petit-fils orphelin est bien vivant AVANT le signal : c'est lui
      //    qui rend le drain executor impossible à terminer.
      const pidLines = (await waitFile(root.holderPidFile, 20_000)).split("\n").filter(Boolean);
      // Injection unique : un seul lancement du CLI, donc un seul petit-fils.
      assert.equal(pidLines.length, 1, `lancements CLI inattendus: ${pidLines.join(",")}`);
      const holderPid = Number(pidLines[0]);
      assert.ok(Number.isInteger(holderPid) && holderPid > 1, `pid détaché invalide: ${holderPid}`);
      holderPids.push(holderPid);
      process.kill(holderPid, 0); // lève si le processus n'existe pas

      // 4. SIGHUP — le coordinateur attend son drain jusqu'à la deadline.
      const t0 = Date.now();
      server.signal("SIGHUP");
      const outcome = await server.exited;
      const elapsed = Date.now() - t0;

      const stdout = server.stdout();
      const stderr = server.stderr();

      // Le shutdown a bien vu UN run executif encore actif, sur un runtime non
      // tainted (cancelActive) — donc deadline armée.
      assert.match(
        stdout,
        /"msg":"shutdown","signal":"SIGHUP","activeRuns":1,"activeSandboxRuns":0,"cancelActive":true/,
        stdout.slice(-3000),
      );
      // Ligne 184 : le catch a journalisé l'échec de quiescence, avec la cause.
      assert.match(
        stderr,
        /"msg":"shutdown incomplet","error":"Error: deadline shutdown dépassée"/,
        stderr.slice(-3000),
      );
      // Ligne 183 : exitCode forcé à 1 — l'arrêt n'est PAS déclaré propre.
      assert.equal(outcome.code, 1, `code=${outcome.code} signal=${outcome.signal}\n${stderr.slice(-3000)}`);
      assert.equal(outcome.signal, null);
      // La sortie a réellement attendu la deadline (pas un exit concurrent).
      assert.ok(
        elapsed >= SHUTDOWN_DEADLINE_MS,
        `sortie en ${elapsed} ms, deadline de ${SHUTDOWN_DEADLINE_MS} ms non atteinte`,
      );
      // Et la preuve d'extinction sandbox n'a jamais été tentée : le catch a
      // court-circuité `probeSandboxLifecycleResidues`.
      assert.equal(stderr.includes('"msg":"shutdown sandbox non prouvé"'), false);
    } finally {
      server.kill();
      await server.exited.catch(() => {});
      // Nettoyage explicite du petit-fils détaché : il a survécu au SIGKILL de
      // groupe par construction, c'est au test de le refermer (jamais de pkill
      // aveugle — on ne tue que les PID que ce test a lui-même créés).
      const recorded = existsSync(root.holderPidFile)
        ? readFileSync(root.holderPidFile, "utf8").split("\n").filter(Boolean).map(Number)
        : holderPids;
      for (const pid of new Set([...holderPids, ...recorded])) {
        if (!Number.isInteger(pid) || pid <= 1) continue;
        try { process.kill(pid, "SIGKILL"); } catch { /* déjà mort */ }
      }
      rmSync(root.dir, { recursive: true, force: true });
    }
  },
);
