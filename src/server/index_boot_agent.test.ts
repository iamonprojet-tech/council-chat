// Preuve du sélecteur d'agent du bootstrap (`agentBuilder` de `index.ts`).
//
// C'est la frontière qui décide si un job WORKTREE_READY est exécuté et, si
// oui, DANS QUELLE cage. Elle n'est observable qu'en exécutant le vrai process :
// on sème donc un job réel dans la base de boot, on laisse le pipeline tourner,
// puis on relit ce que le pipeline en a fait (état + événement RUNNING) et
// quelles commandes Docker la cage a réellement émises.
//
// Aucun daemon Docker réel : `BOBY_EXECUTOR_DOCKER_BIN` pointe sur un script
// fixture hors-ligne qui journalise son argv. Aucun binaire d'agent (claude /
// codex) n'est jamais exécuté : la commande construite est routée vers la cage,
// qui s'arrête sur le workspace scellé avant tout `docker run`.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

interface BootRoot {
  dir: string;
  env: Record<string, string>;
  dockerLog: string;
  worktreeRoot: string;
}

/**
 * Racine de boot jetable + daemon Docker simulé hors-ligne. Le script fixture
 * journalise chaque argv reçu : c'est la preuve de ce que la cage a demandé.
 */
function bootRoot(): BootRoot {
  const dir = mkdtempSync(join(tmpdir(), "boby-index-agent-"));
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
  const engineId = "agent-fixture-engine-1";
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "c".repeat(32),
    engine_id: engineId,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);

  const dockerLog = join(dir, "docker-argv.log");
  const dockerBin = join(dir, "docker-fixture.sh");
  writeFileSync(dockerBin, [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}`,
    "if [ \"$1\" = version ]; then printf '28.0.0\\n'; exit 0; fi",
    'if [ "$1" = info ]; then',
    "  case \"$3\" in",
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
    dockerLog,
    worktreeRoot,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      // Le coffre fichier vit sous ce HOME jetable : aucun secret réel n'est
      // touché, y compris quand l'override BOBY_KEYCHAIN_FILE est retiré.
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
      // Obligatoire dès NODE_ENV=production : sinon le résolveur de clé sort en 1.
      BOBY_GATEWAY_KEY: `${"0".repeat(63)}1`,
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
    },
  };
}

function runInBootDb(env: Record<string, string>, source: string): string {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `accès à la base de boot impossible: ${result.stderr}`);
  return result.stdout;
}

/** Sème un job réel jusqu'à WORKTREE_READY dans la base de boot. */
function seedWorktreeReadyJob(root: BootRoot, env: Record<string, string>): string {
  const jobId = runInBootDb(env, `
    const store = await import(${JSON.stringify(STORE_URL)});
    const { job } = store.createJob({ intent: "preuve agentBuilder bootstrap" });
    for (const state of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED"]) {
      store.appendRunEvent(job.id, state);
    }
    store.appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: ${JSON.stringify(root.worktreeRoot)} + "/" + job.id,
      branch: "feat/job-" + job.id,
    });
    process.stdout.write(job.id);
  `).trim();
  assert.match(jobId, /^[A-Za-z0-9-]{8,}$/);
  mkdirSync(join(root.worktreeRoot, jobId), { recursive: true, mode: 0o700 });
  return jobId;
}

interface JobTrace {
  state: string;
  /** Charge utile de l'événement RUNNING : la commande réellement lancée. */
  running: { command?: string; args?: string[] } | null;
}

/** Relit l'état final du job et la commande lancée, après l'arrêt du process. */
function readJobTrace(root: BootRoot, env: Record<string, string>, jobId: string): JobTrace {
  const raw = runInBootDb(env, `
    const store = await import(${JSON.stringify(STORE_URL)});
    const job = store.getJob(${JSON.stringify(jobId)});
    const events = store.listJobEvents(${JSON.stringify(jobId)});
    const running = events.find((event) => event.toState === "RUNNING");
    process.stdout.write(JSON.stringify({
      state: job ? job.currentState : "ABSENT",
      running: running ? running.payload : null,
    }));
  `);
  return JSON.parse(raw) as JobTrace;
}

interface BootOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Démarre le bootstrap réel, laisse le pipeline traiter le job semé
 * (`settleMs` couvre plusieurs ticks à pollMs = 100 ms), puis arrête.
 */
function bootThenStop(env: Record<string, string>, settleMs = 4_000): Promise<BootOutcome> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd: process.cwd(), env });
    let stdout = "";
    let stderr = "";
    let signalled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`bootstrap sans marqueur "backend prêt"\n${stdout}\n${stderr}`));
    }, 90_000);
    const maybeSignal = () => {
      if (signalled || !stdout.includes("backend prêt")) return;
      signalled = true;
      setTimeout(() => child.kill("SIGTERM"), settleMs).unref();
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; maybeSignal(); });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); rejectPromise(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

function dockerArgv(root: BootRoot): string {
  return existsSync(root.dockerLog) ? readFileSync(root.dockerLog, "utf8") : "";
}

test("en production sans cage, aucun agent n'est construit et le job reste en attente", LINUX_FLOCK, async () => {
  // Le coffre fichier est interdit en production : le backend Linux par défaut
  // écrit alors sous $HOME/.config/council-chat, ici la racine jetable.
  const guarded = bootRoot();
  const { BOBY_KEYCHAIN_FILE: _forbidden, ...prodEnv } = guarded.env;
  const productionEnv = {
    ...prodEnv,
    NODE_ENV: "production",
    // Obligatoire dès NODE_ENV=production, comme BOBY_GATEWAY_KEY ci-dessus :
    // l'enveloppe de confinement des racines de l'executor est un invariant
    // FAIL-CLOSED du bootstrap. On y met le dossier d'exécution du serveur,
    // c'est-à-dire exactement ce que `seedAllowedRootsAtBoot` amorce : le
    // comportement observé par ce test — qui porte sur la cage, pas sur le
    // confinement — reste donc identique à l'avant.
    BOBY_ALLOWED_ROOTS_CONFINEMENT: process.cwd(),
  };
  const guardedJob = seedWorktreeReadyJob(guarded, productionEnv);

  const guardedRun = await bootThenStop(productionEnv);
  assert.equal(guardedRun.code, 0, guardedRun.stderr.slice(-3000));
  assert.match(guardedRun.stdout, /"msg":"boby pipeline démarré"/);
  assert.match(guardedRun.stdout, /"sandbox_active":false/);

  const guardedTrace = readJobTrace(guarded, productionEnv, guardedJob);
  assert.equal(guardedTrace.state, "WORKTREE_READY", "le job doit rester en attente de la cage");
  assert.equal(guardedTrace.running, null, "aucune commande agent ne doit être lancée");
  assert.equal(dockerArgv(guarded).includes("\nrun "), false, "aucun container demandé");

  // Contre-épreuve indispensable : même semis, même pipeline, hors production.
  // Sans elle, l'immobilité ci-dessus pourrait venir d'un pipeline inerte.
  const moving = bootRoot();
  const movingJob = seedWorktreeReadyJob(moving, moving.env);
  const movingRun = await bootThenStop(moving.env);
  assert.equal(movingRun.code, 0, movingRun.stderr.slice(-3000));
  const movingTrace = readJobTrace(moving, moving.env, movingJob);
  assert.notEqual(movingTrace.state, "WORKTREE_READY", "hors production le job est pris en charge");
  assert.ok(movingTrace.running, "hors production une commande agent est bien construite");
});

test("cage active : l'agent stub est routé vers un container, jamais vers l'hôte", LINUX_FLOCK, async () => {
  const root = bootRoot();
  const env = {
    ...root.env,
    BOBY_ENABLE_SANDBOX: "1",
    BOBY_SANDBOX_PROFILE: "saas-test",
    // BOBY_SANDBOX_USER volontairement absent : le défaut "rootless" doit
    // s'appliquer, sinon /workspace est non-écrivable en Docker rootless.
  };
  const jobId = seedWorktreeReadyJob(root, env);
  const outcome = await bootThenStop(env);
  assert.equal(outcome.code, 0, outcome.stderr.slice(-3000));
  assert.match(outcome.stdout, /"sandbox_active":true,"sandbox_profile":"saas-test"/);

  const trace = readJobTrace(root, env, jobId);
  assert.notEqual(trace.state, "WORKTREE_READY", "le job a bien été pris en charge");
  assert.ok(trace.running, "une commande agent a été construite");

  // La cage a été montée avec NOTRE binaire docker : le lifecycle a ouvert une
  // lease étiquetée pour ce run, et le daemon a été prouvé rootless.
  const argv = dockerArgv(root);
  assert.match(argv, /info --format \{\{json \.SecurityOptions\}\}/, "preuve rootless exigée");
  assert.match(argv, /--filter label=boby\.sandbox\.run=[a-f0-9]{32}/, "lease sandbox étiquetée");
  // Le run s'arrête sur le workspace scellé AVANT tout container : la cage
  // refuse un worktree non prouvé plutôt que de retomber sur l'hôte.
  assert.match(outcome.stderr, /Git workspace scellé refusé/);
  assert.equal(argv.includes("\nrun "), false);
});

test("egress souverain claude : la commande claude est construite pour la cage", LINUX_FLOCK, async () => {
  const root = bootRoot();
  const apiKey = "clef-factice-de-test-jamais-reelle";
  const env = {
    ...root.env,
    BOBY_ENABLE_SANDBOX: "1",
    BOBY_SANDBOX_EGRESS_GATEWAY: "1",
    BOBY_AGENT: "claude",
    ANTHROPIC_API_KEY: apiKey,
  };
  const jobId = seedWorktreeReadyJob(root, env);
  const outcome = await bootThenStop(env);
  assert.equal(outcome.code, 0, outcome.stderr.slice(-3000));
  assert.match(outcome.stdout, /"sandbox_active":true/);

  const trace = readJobTrace(root, env, jobId);
  assert.ok(trace.running, "une commande agent a été construite");
  const rendered = JSON.stringify(trace.running);
  assert.match(rendered, /exec claude/, "la branche claude sandboxée doit être choisie");
  // La vraie clé reste hors de la commande : le gateway la détient seul.
  assert.equal(rendered.includes(apiKey), false, "la clé ne doit jamais entrer dans l'argv");
  assert.equal(dockerArgv(root).includes(apiKey), false);
});

test("egress souverain codex : la commande codex est construite pour la cage", LINUX_FLOCK, async () => {
  const root = bootRoot();
  const apiKey = "clef-factice-openai-jamais-reelle";
  const env = {
    ...root.env,
    BOBY_ENABLE_SANDBOX: "1",
    BOBY_SANDBOX_EGRESS_GATEWAY: "1",
    BOBY_AGENT: "codex",
    OPENAI_API_KEY: apiKey,
  };
  const jobId = seedWorktreeReadyJob(root, env);
  const outcome = await bootThenStop(env);
  assert.equal(outcome.code, 0, outcome.stderr.slice(-3000));
  assert.match(outcome.stdout, /"sandbox_active":true/);

  const trace = readJobTrace(root, env, jobId);
  assert.ok(trace.running, "une commande agent a été construite");
  const rendered = JSON.stringify(trace.running);
  assert.match(rendered, /exec codex/, "la branche codex sandboxée doit être choisie");
  assert.equal(rendered.includes(apiKey), false, "la clé ne doit jamais entrer dans l'argv");
  assert.equal(dockerArgv(root).includes(apiKey), false);
});
