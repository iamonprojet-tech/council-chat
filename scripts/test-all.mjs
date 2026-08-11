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
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = "src";
const EXTRA_UNIT_ROOT = "tests/server";
const TEST_TIMEOUT_MS = "60000";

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

// Isolation des LOGS : sans ça, les tests (qui montent l'app via buildApp)
// écrivaient dans le data/logs de PROD → polluaient l'observabilité et
// faisaient détecter de faux "error burst" au daemon autonomie. Un dir temp
// jetable pour toute la run, repris frais à chaque invocation.
const LOG_DIR = join(tmpdir(), "boby-test-logs");
try { rmSync(LOG_DIR, { recursive: true, force: true }); } catch { /* ignore */ }

// Isolation des ARTEFACTS d'audit/workflow/media (HIGH-06) : sans ça, les tests
// (DB temporaires montées via buildApp) écrivaient dans les MIROIRS de PROD —
// data/audit.jsonl (chaîne d'audit HMAC), data/workflows/audit.log.jsonl +
// missing_tools.md, data/media/. `make test` corrompait donc des artefacts live.
// Un dir temp jetable par run couvre les trois overrides env.
const ARTIFACT_DIR = join(tmpdir(), "boby-test-artifacts");
try { rmSync(ARTIFACT_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
const WORKFLOWS_DIR = join(ARTIFACT_DIR, "workflows");
const MEDIA_DIR = join(ARTIFACT_DIR, "media");
mkdirSync(WORKFLOWS_DIR, { recursive: true });
mkdirSync(MEDIA_DIR, { recursive: true });
const AUDIT_JSONL_PATH = join(ARTIFACT_DIR, "audit.jsonl");

let totalPass = 0;
const failed = [];

for (const [dir, files] of dirs) {
  const serial = SERIAL_SUBSTRINGS.some((s) => dir.startsWith(s));
  const slug = dir.replaceAll("/", "_");
  const dbPath = join(tmpdir(), `boby-test-${slug}.sqlite`);
  for (const ext of ["", "-wal", "-shm"]) {
    try { rmSync(dbPath + ext, { force: true }); } catch { /* ignore */ }
  }

  const args = ["--test", "--test-force-exit", `--test-timeout=${TEST_TIMEOUT_MS}`];
  if (serial) args.push("--test-concurrency=1");
  args.push(...files);

  console.log(`\n=== ${dir}  (${files.length} fichier(s)${serial ? ", série" : ""}) ===`);
  const r = spawnSync("node", args, {
    stdio: "inherit",
    env: {
      ...process.env,
      // Les preuves Continuity et le test Covenant de verrouillage de chemin
      // exercent le vrai Docker rootless. Les autres suites historiques
      // testent explicitement le fail-closed "Docker indisponible".
      ...(dir.startsWith("src/server/continuity") || dir.startsWith("src/server/covenant")
        ? {}
        : { DOCKER_HOST: `unix://${join(ARTIFACT_DIR, "docker-unavailable.sock")}` }),
      NODE_ENV: "test",
      NODE_NO_WARNINGS: "1",
      BOBY_DB_PATH: dbPath,
      BOBY_LOG_DIR: LOG_DIR,
      BOBY_AUDIT_JSONL_PATH: AUDIT_JSONL_PATH,
      BOBY_WORKFLOWS_DIR: WORKFLOWS_DIR,
      BOBY_MEDIA_DIR: MEDIA_DIR,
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
