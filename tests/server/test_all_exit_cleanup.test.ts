// Exécution RÉELLE du runner scripts/test-all.mjs sur une arborescence jetable.
//
// Ce que la suite prouve, par des mutations externes observables :
//   * ligne 82 — le handler `exit` supprime bien la racine `boby-test-*` créée
//     ligne 80 : après la sortie du process, le TMPDIR jetable est vide ;
//   * lignes 186-192 — le routage des frontières Docker : le dossier
//     `src/server/continuity` reçoit l'env du daemon de build/test, le dossier
//     `src/server/jobs/live` reçoit l'env de la frontière LIVE, et tous les
//     autres reçoivent le socket explicitement indisponible. Chaque suite
//     jetable écrit l'env qu'elle a RÉELLEMENT reçu, et c'est ce fichier qui
//     est vérifié ici.
//
// Le runner tourne dans un process dédié (tests/server/test_all_exit_child.mjs)
// dont le chargement de scripts/test-all.mjs est ré-instrumenté par
// l'instrumenteur canonique du dépôt : la couverture ainsi produite est
// attribuée à la source d'origine et rejoint le rapport UI de la campagne,
// exactement comme le rendu SSR de tests/server/ui_ssr_render.mjs.
//
// La couverture V8 du process enfant est détournée vers un dossier jetable :
// il exécute une source TRANSFORMÉE sous le chemin RÉEL de test-all.mjs, sa
// carte V8 polluerait donc la fusion c8 (même piège que ui_ssr_render.mjs).

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./test_all_exit_child.mjs", import.meta.url));
const REPO = realpathSync.native(fileURLToPath(new URL("../..", import.meta.url)));

const FIXTURE = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), "boby-testall-")));
after(() => rmSync(FIXTURE, { recursive: true, force: true }));

// Frontières Docker : le runner exige des sockets RÉELS, non redirigés, sous
// /run/user/<uid>/boby-build-test/<nonce>/ (scripts/test-runner-env.mjs).
// Aucun daemon n'est nécessaire ici — les suites jetables n'appellent pas
// Docker ; seule la preuve runtime realpath+lstat du runner est exercée.
const RUNTIME_ROOT = `/run/user/${process.getuid?.() ?? 1000}/boby-build-test`;
mkdirSync(RUNTIME_ROOT, { recursive: true });
const NONCE_DIR = realpathSync.native(mkdtempSync(join(realpathSync.native(RUNTIME_ROOT), "bobytestall")));
after(() => rmSync(NONCE_DIR, { recursive: true, force: true }));

const BUILD_SOCKET = join(NONCE_DIR, "docker.sock");
const LIVE_DIR = join(NONCE_DIR, "boby-docker");
const LIVE_SOCKET = join(LIVE_DIR, "docker.sock");
const EPOCH_FILE = join(LIVE_DIR, "epoch.ready");
const DATA_ROOT = join(FIXTURE, "docker-data");
const UNAVAILABLE_SOCKET = "docker-unavailable.sock";

mkdirSync(LIVE_DIR, { recursive: true, mode: 0o700 });
writeFileSync(EPOCH_FILE, "{}\n", { mode: 0o600 });

const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
});

function listenUnix(path: string): Promise<void> {
  const server = createServer();
  server.unref();
  servers.push(server);
  return new Promise((resolve) => server.listen(path, resolve));
}

/** Suite jetable : elle enregistre l'env RÉELLEMENT reçu du runner. */
function fixtureSuite(slug: string): string {
  return [
    'import { strict as assert } from "node:assert";',
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { test } from "node:test";',
    "",
    `test("suite jetable ${slug}", () => {`,
    '  const out = join(process.cwd(), "out");',
    "  mkdirSync(out, { recursive: true });",
    `  writeFileSync(join(out, "env-${slug}.json"), JSON.stringify({`,
    "    DOCKER_HOST: process.env.DOCKER_HOST ?? null,",
    "    BOBY_TEST_WORKSPACE_SANDBOX: process.env.BOBY_TEST_WORKSPACE_SANDBOX ?? null,",
    "    BOBY_BUILD_DOCKER_HOST: process.env.BOBY_BUILD_DOCKER_HOST ?? null,",
    "    BOBY_DOCKER_REQUIRE_DEDICATED: process.env.BOBY_DOCKER_REQUIRE_DEDICATED ?? null,",
    "    BOBY_DOCKER_SOCKET_PATH: process.env.BOBY_DOCKER_SOCKET_PATH ?? null,",
    "    BOBY_DOCKER_EPOCH_FILE: process.env.BOBY_DOCKER_EPOCH_FILE ?? null,",
    "    BOBY_DOCKER_DATA_ROOT: process.env.BOBY_DOCKER_DATA_ROOT ?? null,",
    "  }));",
    '  assert.equal(process.env.NODE_ENV, "test");',
    "});",
    "",
  ].join("\n");
}

// Les quatre dossiers couvrent les TROIS issues du ternaire des lignes 186-192 :
// build/test (continuity), LIVE (jobs/live), et le socket indisponible.
const SUITES: Array<{ dir: string; slug: string }> = [
  { dir: "src/demo", slug: "demo" },
  { dir: "src/server/continuity", slug: "continuity" },
  { dir: "src/server/jobs/live", slug: "joblive" },
  { dir: "tests/server", slug: "extra" },
];

for (const { dir, slug } of SUITES) {
  const path = join(FIXTURE, dir, `${slug}_fixture.test.ts`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, fixtureSuite(slug), { mode: 0o600 });
}

const CHILD_TMP = join(FIXTURE, "tmp");
const CHILD_HOME = join(FIXTURE, "home");
const OUT_DIR = join(FIXTURE, "out");
const DISCARDED_V8 = join(FIXTURE, "v8-jetable");
for (const dir of [CHILD_TMP, CHILD_HOME, OUT_DIR, DISCARDED_V8, DATA_ROOT]) {
  mkdirSync(dir, { recursive: true });
}

const RESULT_PATH = join(OUT_DIR, "result.json");
const COVERAGE_PATH = join(OUT_DIR, "test-all-coverage.json");

interface Item {
  fnMap: Record<string, { name: string; loc: { start: { line: number; column: number }; end: { line: number; column: number } } }>;
  f: Record<string, number>;
  s: Record<string, number>;
  b: Record<string, number[]>;
  statementMap: Record<string, { start: { line: number }; end: { line: number } }>;
  branchMap: Record<string, { loc: { start: { line: number } }; locations: Array<{ start: { line: number; column: number }; end: { line: number; column: number } }> }>;
}

function functionHitsAt(item: Item, startLine: number, endLine: number): number[] {
  return Object.entries(item.fnMap)
    .filter(([, fn]) => fn.loc.start.line === startLine && fn.loc.end.line === endLine)
    .map(([id]) => Number(item.f[id] ?? 0));
}

test("le runner test:all nettoie sa racine jetable et route les frontières Docker", async () => {
  await listenUnix(BUILD_SOCKET);
  await listenUnix(LIVE_SOCKET);

  const env: NodeJS.ProcessEnv = {
    PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
    HOME: CHILD_HOME,
    TMPDIR: CHILD_TMP,
    NODE_V8_COVERAGE: DISCARDED_V8,
    NODE_NO_WARNINGS: "1",
    NO_COLOR: "1",
    BOBY_BUILD_DOCKER_HOST: `unix://${BUILD_SOCKET}`,
    BOBY_SANDBOX_TEST_DOCKER_HOST: `unix://${LIVE_SOCKET}`,
    BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE: EPOCH_FILE,
    BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT: DATA_ROOT,
  };
  // Rapport UI de la campagne : la couverture instrumentée du runner y est
  // versée par l'enfant, comme le fait le rendu SSR du laboratoire.
  if (process.env.BOBY_E2E_COVERAGE_FILE) {
    env.BOBY_E2E_COVERAGE_FILE = process.env.BOBY_E2E_COVERAGE_FILE;
  }

  const result = spawnSync(process.execPath, [CHILD, RESULT_PATH, COVERAGE_PATH], {
    cwd: FIXTURE,
    encoding: "utf8",
    env,
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `runner en échec: ${result.stdout}\n${result.stderr}`);

  // La boucle réelle a tourné sur les quatre dossiers découverts.
  assert.match(result.stdout, /dossiers ok\s+: 4\/4/);
  assert.match(result.stdout, /dossiers fail : 0/);
  for (const { dir } of SUITES) {
    assert.ok(result.stdout.includes(`✓ ${dir} OK`), `dossier non exécuté: ${dir}`);
  }
  // `src/server/continuity`, `src/server/jobs/live` et `tests/server` sont
  // dans SERIAL_SUBSTRINGS ; `src/demo` non.
  assert.ok(result.stdout.includes("=== src/server/continuity  (1 fichier(s), série) ==="));
  assert.ok(result.stdout.includes("=== src/demo  (1 fichier(s)) ==="));

  // ── Ligne 82 : effet externe réel du handler `exit`. ────────────────────────
  // Le TMPDIR de l'enfant ne contient plus aucune racine `boby-test-*` : la
  // ligne 80 en a créé une, la ligne 82 l'a supprimée. Contre-épreuve connue :
  // sans ce handler, `mkdtempSync` laisse la racine derrière lui.
  const payload = JSON.parse(readFileSync(RESULT_PATH, "utf8")) as {
    exitCode: number;
    leftovers: string[];
    coveredFiles: number;
  };
  assert.equal(payload.exitCode, 0);
  assert.deepEqual(payload.leftovers, [], "la racine jetable du runner doit être supprimée à la sortie");

  // ── Lignes 186-192 : routage RÉEL des frontières Docker. ───────────────────
  const envOf = (slug: string) =>
    JSON.parse(readFileSync(join(OUT_DIR, `env-${slug}.json`), "utf8")) as Record<string, string | null>;

  // Ligne 187 vraie : `src/server/continuity` est dans DOCKER_TEST_DIRS.
  const continuity = envOf("continuity");
  assert.equal(continuity.DOCKER_HOST, `unix://${BUILD_SOCKET}`);
  assert.equal(continuity.BOBY_BUILD_DOCKER_HOST, `unix://${BUILD_SOCKET}`);
  assert.equal(continuity.BOBY_TEST_WORKSPACE_SANDBOX, "1");
  assert.equal(continuity.BOBY_DOCKER_REQUIRE_DEDICATED, null);

  // Ligne 187 fausse puis ligne 190 vraie : `src/server/jobs/live` est dans
  // LIVE_SANDBOX_TEST_DIRS et reçoit la frontière LIVE, pas celle de build.
  const live = envOf("joblive");
  assert.equal(live.DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(live.BOBY_DOCKER_REQUIRE_DEDICATED, "1");
  assert.equal(live.BOBY_DOCKER_SOCKET_PATH, LIVE_SOCKET);
  assert.equal(live.BOBY_DOCKER_EPOCH_FILE, EPOCH_FILE);
  assert.equal(live.BOBY_DOCKER_DATA_ROOT, DATA_ROOT);
  assert.equal(live.BOBY_TEST_WORKSPACE_SANDBOX, null);

  // Lignes 187 ET 190 fausses : socket explicitement indisponible (fail-closed).
  for (const slug of ["demo", "extra"]) {
    const other = envOf(slug);
    assert.ok(
      other.DOCKER_HOST?.endsWith(`/${UNAVAILABLE_SOCKET}`),
      `${slug} ne doit recevoir aucune frontière Docker: ${other.DOCKER_HOST}`,
    );
    assert.equal(other.BOBY_TEST_WORKSPACE_SANDBOX, null);
    assert.equal(other.BOBY_DOCKER_REQUIRE_DEDICATED, null);
  }

  // ── Attribution : les callbacks anonymes doivent être crédités. ────────────
  // Garde anti-régression du montage lui-même (même esprit que
  // tests/server/coverage_99_ui_module_load.test.ts) : si le hook
  // d'instrumentation cassait, la couverture attribuée disparaîtrait
  // silencieusement et la gate reperdrait ces lignes.
  const coverage = JSON.parse(readFileSync(COVERAGE_PATH, "utf8")) as Record<string, Item>;
  const item = coverage[join(REPO, "scripts/test-all.mjs")];
  assert.ok(item, "la couverture instrumentée du runner doit être attribuée à sa source d'origine");
  assert.ok(payload.coveredFiles > 0);

  const exitHandler = functionHitsAt(item, 81, 83);
  assert.equal(exitHandler.length, 1, "une seule fonction couvre les lignes 81-83");
  assert.ok(exitHandler[0] > 0, "le handler de nettoyage (ligne 82) doit être crédité");

  // `.some()` court-circuite : le prédicat de la ligne 187 est appelé une fois
  // par entrée de DOCKER_TEST_DIRS jusqu'au premier `true`. Sur les quatre
  // dossiers : 2 (src/demo) + 1 (continuity, vrai d'emblée) + 2 (jobs/live)
  // + 2 (tests/server) = 7 appels.
  const dockerPredicate = functionHitsAt(item, 187, 187);
  assert.equal(dockerPredicate.length, 1, "une seule fonction sur la ligne 187");
  assert.equal(dockerPredicate[0], 7, "prédicat DOCKER_TEST_DIRS: 2+1+2+2 appels");

  // Ligne 190 : évaluée seulement quand la ligne 187 a rendu `false`, donc
  // jamais pour continuity. 2 (src/demo) + 1 (jobs/live, vrai d'emblée)
  // + 2 (tests/server) = 5 appels.
  const livePredicate = functionHitsAt(item, 190, 190);
  assert.equal(livePredicate.length, 1, "une seule fonction sur la ligne 190");
  assert.equal(livePredicate[0], 5, "prédicat LIVE_SANDBOX_TEST_DIRS: 2+1+2 appels");
});
