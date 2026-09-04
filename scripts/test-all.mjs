#!/usr/bin/env node
// Runner test:all — découverte RÉCURSIVE de toutes les suites unitaires
// `*.test.ts` sous src/ ainsi que les tests unitaires directement sous
// tests/server/. Les sous-dossiers historiques tests/server/connectors et les
// tests `test/integration/*.live` restent hors de ce gate : ils appellent de
// vrais fournisseurs et doivent être lancés par un job d'intégration dédié.
// (process.env / DB / module cache) entre dossiers.
//
// Usage : npm run test:all  (alias `npm test`)
//
// Exit code = 1 dès qu'un dossier échoue. 0 = tout vert.
//
// Garde-fous (post-audit frontier 29-mai) :
//  - Découverte récursive : avant, seuls 5 dossiers sur 21 tournaient → 41
//    fichiers de tests (dont mcp/gateway/adapters, oauth, safety, projects)
//    ne s'exécutaient JAMAIS. Désormais TOUT est ramassé.
//  - --test-force-exit : les suites d'intégration montent l'app complète via
//    buildApp() qui laisse des handles ouverts (MCP/ws/keep-alive) → le process
//    ne sortait jamais (faux "hang"). force-exit termine après les tests.
//  - --test-timeout : un vrai test bloqué ÉCHOUE au lieu de figer la CI.
//  - BOBY_DB_PATH isolé par dossier : sinon les tests tournent contre la base
//    de PROD (data/council.sqlite) et la mutent. Base temp jetable par dossier.

import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxDockerDaemonBoundaryFromEnv } from "../src/server/jobs/sandbox_lifecycle.ts";
import { assertBuildTestDockerEndpoint, safeDockerTestEnv, safeLiveSandboxDockerEnv } from "./test-runner-env.mjs";

const ROOT = "src";
const EXTRA_UNIT_ROOT = "tests/server";
const TEST_TIMEOUT_MS = "120000";
const LIVE_NO_SKIP_REPORTER = new URL("./no-skip-test-reporter.mjs", import.meta.url).href;

// Dossiers dont les suites partagent un état global (tools_registry, tables
// workflows, app montée via buildApp) → doivent tourner en série (concurrency=1)
// pour éviter les entrelacements DELETE/INSERT non déterministes.
const SERIAL_SUBSTRINGS = [
  "src/server/workflows",
  "src/server/connectors", // prompt.test.ts DELETE/INSERT tools_registry (fallback + tools-dans-chat) → série sinon flake concurrent
  "src/server/continuity", // contrat/capsule/runtime partagent la DB et la chaîne d'audit du dossier
  "src/server/mcp",
  "src/server/memory", // *_inject.test.ts montent l'app
  "src/server/projects", // pr3_inject / projects_inject
  "src/server/safety", // auth_inject
  "src/server/telegram", // spawn de fake binaries
  "src/server/engine", // run_engine _resetForTest DELETE engine_runs vs plan_approval (PR#3)
  "src/server/jobs/live", // cages Docker réelles : un seul daemon éphémère partagé entre fichiers
  "src/server/live", // bootstrap process réel : un seul serveur à la fois
  "src/web/lib", // plusieurs tests chargent les mêmes modules : cartes V8 stables en série
  "tests/server", // ces tests montent l’app et partagent le registre SQLite du dossier
];

function discoverTestDirs() {
  const byDir = new Map();
  const entries = readdirSync(ROOT, { recursive: true, withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".test.ts")) continue;
    // e.parentPath (Node 20.12+) ou e.path (fallback) = dossier du fichier.
    const dir = (e.parentPath ?? e.path).replaceAll("\\", "/");
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(`${dir}/${e.name}`);
  }
  const extraFiles = readdirSync(EXTRA_UNIT_ROOT, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".test.ts"))
    .map((e) => `${EXTRA_UNIT_ROOT}/${e.name}`);
  if (extraFiles.length > 0) {
    byDir.set(EXTRA_UNIT_ROOT, extraFiles);
  }
  return [...byDir.entries()].sort(([a], [b]) => a.localeCompare(b));
}

const dirs = discoverTestDirs();
if (dirs.length === 0) {
  console.error(`test:all — aucun fichier *.test.ts trouvé sous ${ROOT} ou ${EXTRA_UNIT_ROOT}. Anormal.`);
  process.exit(1);
}

// Racine unique par invocation : deux agents peuvent lancer `npm test` en
// parallèle sans supprimer les bases, logs ou coffres jetables de l'autre.
const RUN_ROOT = mkdtempSync(join(tmpdir(), "boby-test-"));
process.on("exit", () => {
  try { rmSync(RUN_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
});

// Isolation des LOGS : sans ça, les tests (qui montent l'app via buildApp)
// écrivaient dans le data/logs de PROD → polluaient l'observabilité et
// faisaient détecter de faux "error burst" au daemon autonomie. Un dir temp
// jetable pour toute la run, repris frais à chaque invocation.
const LOG_DIR = join(RUN_ROOT, "logs");
mkdirSync(LOG_DIR, { recursive: true });

// Isolation des ARTEFACTS d'audit/workflow/media (HIGH-06) : sans ça, les tests
// (DB temporaires montées via buildApp) écrivaient dans les MIROIRS de PROD —
// data/audit.jsonl (chaîne d'audit HMAC), data/workflows/audit.log.jsonl +
// missing_tools.md, data/media/. `make test` corrompait donc des artefacts live.
// Un dir temp jetable par run couvre les trois overrides env.
const ARTIFACT_DIR = join(RUN_ROOT, "artifacts");
const WORKFLOWS_DIR = join(ARTIFACT_DIR, "workflows");
const MEDIA_DIR = join(ARTIFACT_DIR, "media");
const TEST_HOME_DIR = join(ARTIFACT_DIR, "home");
mkdirSync(WORKFLOWS_DIR, { recursive: true });
mkdirSync(MEDIA_DIR, { recursive: true });
mkdirSync(TEST_HOME_DIR, { recursive: true });
const AUDIT_JSONL_PATH = join(ARTIFACT_DIR, "audit.jsonl");
const KEYCHAIN_PATH = join(ARTIFACT_DIR, "keychain.json");

// Ne jamais propager aveuglément process.env aux tests : il peut contenir les
// clés de fournisseurs, tokens SSH/CI et chemins du coffre utilisateur. Le
// runner reconstruit un environnement minimal ; seules des variables hôte
// non secrètes nécessaires au runtime sont allowlistées.
const SAFE_HOST_ENV_KEYS = [
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "TERM",
  "SHELL",
  "USER",
  "LOGNAME",
  "XDG_RUNTIME_DIR",
  "NODE_V8_COVERAGE",
  "NO_COLOR",
  // Rapport UI de la campagne : le rendu SSR du laboratoire y verse la
  // couverture instrumentée des composants qu'il exécute réellement.
  "BOBY_E2E_COVERAGE_FILE",
];

function safeHostEnv() {
  const safe = {};
  for (const key of SAFE_HOST_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string" && value.length > 0) safe[key] = value;
  }
  if (!safe.PATH) safe.PATH = "/usr/local/bin:/usr/bin:/bin";
  return safe;
}

// Le daemon de build/test n'est branché qu'après preuve runtime que l'endpoint
// est bien le socket éphémère nommé par nonce sous boby-build-test. Un endpoint
// lexicalement acceptable mais redirigé arrête la campagne (fail-closed).
const DOCKER_TEST_ENV = safeDockerTestEnv(process.env);
if (typeof DOCKER_TEST_ENV.DOCKER_HOST === "string") {
  assertBuildTestDockerEndpoint(DOCKER_TEST_ENV.DOCKER_HOST, { lstatSync, realpathSync });
}

// Seules les preuves Continuity et le verrouillage de chemin Covenant exercent
// ce daemon. Les suites jobs/sandbox ne peuvent pas l'utiliser : le lifecycle
// sandbox exige un socket sous /boby-docker/ (daemon runtime Boby, gelé P0).
// Elles restent donc sur un socket explicitement indisponible.
const DOCKER_TEST_DIRS = [
  "src/server/continuity",
  "src/server/covenant",
];

// Suites LIVE jobs/sandbox : elles seules reçoivent la frontière daemon dédiée
// (socket `<nonce>/boby-docker/docker.sock` du même daemon éphémère). Elles
// vivent dans un dossier distinct pour que les suites historiques du même
// domaine continuent de prouver le fail-closed « Docker indisponible ».
const LIVE_EXPECTED_TEST_COUNTS = new Map([
  ["src/server/jobs/live", 10],
  ["src/server/live", 4],
]);
const LIVE_SANDBOX_TEST_DIRS = [...LIVE_EXPECTED_TEST_COUNTS.keys()];
const LIVE_SANDBOX_ENV = safeLiveSandboxDockerEnv(process.env, { lstatSync, realpathSync });
if (typeof LIVE_SANDBOX_ENV.DOCKER_HOST === "string") {
  sandboxDockerDaemonBoundaryFromEnv(LIVE_SANDBOX_ENV).readEpoch();
}

// Toute campagne branchée sur le daemon rootless est la gate Linux complète :
// les deux dossiers LIVE doivent exister et recevoir leur seconde frontière.
// Sans ces preuves, arrêter avant les tests plutôt que rendre vert par skip.
if (typeof DOCKER_TEST_ENV.DOCKER_HOST === "string") {
  const missingLiveDirs = LIVE_SANDBOX_TEST_DIRS.filter(
    (required) => !dirs.some(([dir]) => dir === required),
  );
  if (missingLiveDirs.length > 0 || typeof LIVE_SANDBOX_ENV.DOCKER_HOST !== "string") {
    console.error(`test:all — frontière LIVE incomplète (dossiers manquants: ${missingLiveDirs.join(", ") || "aucun"})`);
    process.exit(1);
  }
}

let totalPass = 0;
const failed = [];

for (const [dir, files] of dirs) {
  const serial = SERIAL_SUBSTRINGS.some((s) => dir.startsWith(s));
  const slug = dir.replaceAll("/", "_");
  const dbPath = join(RUN_ROOT, `${slug}.sqlite`);
  for (const ext of ["", "-wal", "-shm"]) {
    try { rmSync(dbPath + ext, { force: true }); } catch { /* ignore */ }
  }

  const args = ["--test", "--test-force-exit", `--test-timeout=${TEST_TIMEOUT_MS}`];
  if (serial) args.push("--test-concurrency=1");
  const requireCompleteLiveRun = typeof DOCKER_TEST_ENV.DOCKER_HOST === "string" &&
    LIVE_SANDBOX_TEST_DIRS.includes(dir);
  if (requireCompleteLiveRun) args.push(`--test-reporter=${LIVE_NO_SKIP_REPORTER}`);
  args.push(...files);

  console.log(`\n=== ${dir}  (${files.length} fichier(s)${serial ? ", série" : ""}) ===`);
  const r = spawnSync("node", args, {
    stdio: "inherit",
    env: {
      ...safeHostEnv(),
      // Les suites autorisées exercent un daemon de build/test rootless
      // distinct du runtime Boby. Les autres suites historiques testent
      // explicitement le fail-closed "Docker indisponible".
      ...(typeof DOCKER_TEST_ENV.DOCKER_HOST === "string" &&
        DOCKER_TEST_DIRS.some((allowed) => dir.startsWith(allowed))
        ? DOCKER_TEST_ENV
        : typeof LIVE_SANDBOX_ENV.DOCKER_HOST === "string" &&
          LIVE_SANDBOX_TEST_DIRS.some((allowed) => dir.startsWith(allowed))
          ? LIVE_SANDBOX_ENV
          : { DOCKER_HOST: `unix://${join(ARTIFACT_DIR, "docker-unavailable.sock")}` }),
      NODE_ENV: "test",
      NODE_NO_WARNINGS: "1",
      HOME: TEST_HOME_DIR,
      XDG_CONFIG_HOME: join(TEST_HOME_DIR, ".config"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      BOBY_KEYCHAIN_FILE: KEYCHAIN_PATH,
      BOBY_GATEWAY_MASTER_KEY: "boby-test-only-master-key-never-use-prod-0001",
      BOBY_DB_PATH: dbPath,
      BOBY_LOG_DIR: LOG_DIR,
      BOBY_AUDIT_JSONL_PATH: AUDIT_JSONL_PATH,
      BOBY_WORKFLOWS_DIR: WORKFLOWS_DIR,
      BOBY_MEDIA_DIR: MEDIA_DIR,
      ...(requireCompleteLiveRun
        ? { BOBY_NO_SKIP_EXPECTED_TESTS: String(LIVE_EXPECTED_TEST_COUNTS.get(dir)) }
        : {}),
    },
  });
  if (r.status === 0) {
    totalPass++;
    console.log(`✓ ${dir} OK`);
  } else {
    failed.push(dir);
    console.log(`✗ ${dir} FAILED (exit=${r.status ?? "signal " + r.signal})`);
  }
}

console.log(`\n=== test:all summary ===`);
console.log(`dossiers ok   : ${totalPass}/${dirs.length}`);
console.log(`dossiers fail : ${failed.length}`);
if (failed.length > 0) console.log(`failed        : ${failed.join(", ")}`);
process.exit(failed.length > 0 ? 1 : 0);
