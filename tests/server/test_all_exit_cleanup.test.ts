// Exécution RÉELLE du runner scripts/test-all.mjs sur une arborescence jetable.
//
// Ce que la suite prouve, par des mutations externes observables :
//   * ligne 84 — le handler `exit` supprime bien la racine `boby-test-*` créée
//     ligne 82 : après la sortie du process, le TMPDIR jetable est vide ;
//   * lignes 211-217 — le routage des frontières Docker : le dossier
//     `src/server/continuity` reçoit le lifecycle du daemon de build/test, le dossier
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
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_RUN_USER = linuxOnly("/run/user/<uid>/boby-build-test (XDG_RUNTIME_DIR systemd-logind) — frontières Docker du runner");

const CHILD = fileURLToPath(new URL("./test_all_exit_child.mjs", import.meta.url));
const REPO = realpathSync.native(fileURLToPath(new URL("../..", import.meta.url)));

const FIXTURE = realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), "boby-testall-")));
after(() => rmSync(FIXTURE, { recursive: true, force: true }));

// Frontières Docker : le runner exige des sockets RÉELS, non redirigés, sous
// /run/user/<uid>/boby-build-test/<nonce>/ (scripts/test-runner-env.mjs).
// Aucun daemon n'est nécessaire ici — les suites jetables n'appellent pas
// Docker ; seule la preuve runtime realpath+lstat du runner est exercée.
const RUNTIME_ROOT = `/run/user/${process.getuid?.() ?? 1000}/boby-build-test`;
// Hors Linux, /run/user n'existe pas : la fixture reste sous FIXTURE et les tests
// ci-dessous sont sautés (LINUX_RUN_USER), jamais rendus verts par omission.
if (LINUX_RUN_USER.skip === false) mkdirSync(RUNTIME_ROOT, { recursive: true });
const NONCE_DIR = LINUX_RUN_USER.skip === false
  ? realpathSync.native(mkdtempSync(join(realpathSync.native(RUNTIME_ROOT), "bobytestall")))
  : join(FIXTURE, "no-runtime-root");
after(() => rmSync(NONCE_DIR, { recursive: true, force: true }));

const BUILD_SOCKET = join(NONCE_DIR, "docker.sock");
const LIVE_DIR = join(NONCE_DIR, "boby-docker");
const LIVE_SOCKET = join(LIVE_DIR, "docker.sock");
const EPOCH_FILE = join(LIVE_DIR, "epoch.ready");
const DATA_ROOT = join(FIXTURE, "docker-data");
const UNAVAILABLE_SOCKET = "docker-unavailable.sock";

mkdirSync(LIVE_DIR, { recursive: true, mode: 0o700 });
writeFileSync(EPOCH_FILE, `${JSON.stringify({
  version: 1,
  invocation_id: "a".repeat(32),
  engine_id: "daemon-test-1234",
  docker_root_dir: DATA_ROOT,
  endpoint_sha256: createHash("sha256").update(`unix://${LIVE_SOCKET}`).digest("hex"),
})}\n`, { mode: 0o600 });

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
function fixtureSuite(slug: string, count = 1): string {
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
    "    BOBY_SANDBOX_ACTIVE: process.env.BOBY_SANDBOX_ACTIVE ?? null,",
    "    BOBY_BUILD_DOCKER_HOST: process.env.BOBY_BUILD_DOCKER_HOST ?? null,",
    "    BOBY_SANDBOX_TEST_DOCKER_HOST: process.env.BOBY_SANDBOX_TEST_DOCKER_HOST ?? null,",
    "    BOBY_DOCKER_REQUIRE_DEDICATED: process.env.BOBY_DOCKER_REQUIRE_DEDICATED ?? null,",
    "    BOBY_DOCKER_SOCKET_PATH: process.env.BOBY_DOCKER_SOCKET_PATH ?? null,",
    "    BOBY_DOCKER_EPOCH_FILE: process.env.BOBY_DOCKER_EPOCH_FILE ?? null,",
    "    BOBY_DOCKER_DATA_ROOT: process.env.BOBY_DOCKER_DATA_ROOT ?? null,",
    "  }));",
    '  assert.equal(process.env.NODE_ENV, "test");',
    "});",
    ...Array.from({ length: count - 1 }, (_value, index) =>
      `test("suite jetable ${slug} #${index + 2}", () => {});`),
    "",
  ].join("\n");
}

// Les dossiers couvrent build/test (covenant), LIVE avec opt-in (continuity),
// LIVE sans opt-in (jobs/live) et le socket indisponible.
const SUITES: Array<{ dir: string; slug: string }> = [
  { dir: "src/demo", slug: "demo" },
  { dir: "src/server/continuity", slug: "continuity" },
  { dir: "src/server/covenant", slug: "covenant" },
  { dir: "src/server/jobs/live", slug: "joblive" },
  { dir: "src/server/live", slug: "bootlive" },
  { dir: "src/server/projects/live", slug: "patchlive" },
  { dir: "tests/server", slug: "extra" },
];

for (const { dir, slug } of SUITES) {
  const path = join(FIXTURE, dir, `${slug}_fixture.test.ts`);
  mkdirSync(dirname(path), { recursive: true });
  const count = slug === "joblive" ? 17 : slug === "bootlive" ? 4 : slug === "patchlive" ? 2 : 1;
  writeFileSync(path, fixtureSuite(slug, count), { mode: 0o600 });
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
const SHARED_COVERAGE_PATH = process.env.BOBY_E2E_COVERAGE_FILE ?? join(OUT_DIR, "shared-coverage.json");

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

function assertCollectedCoverage(localPath: string): void {
  const filename = join(REPO, "scripts/test-all.mjs");
  const local = (JSON.parse(readFileSync(localPath, "utf8")) as Record<string, Item>)[filename];
  const shared = (JSON.parse(readFileSync(SHARED_COVERAGE_PATH, "utf8")) as Record<string, Item>)[filename];
  assert.ok(local);
  assert.ok(shared);
  for (const [id, hits] of Object.entries(local.s)) {
    if (hits > 0) {
      assert.ok(shared.s[id] > 0,
        `collecte perdue pour test-all.mjs:${local.statementMap[id].start.line}`);
    }
  }
}

test("le runner test:all nettoie sa racine jetable et route les frontières Docker", LINUX_RUN_USER, async () => {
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
  env.BOBY_E2E_COVERAGE_FILE = SHARED_COVERAGE_PATH;

  const result = spawnSync(process.execPath, [CHILD, RESULT_PATH, COVERAGE_PATH], {
    cwd: FIXTURE,
    encoding: "utf8",
    env,
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `runner en échec: ${result.stdout}\n${result.stderr}`);
  assertCollectedCoverage(COVERAGE_PATH);

  // La boucle réelle a tourné sur les sept dossiers découverts.
  assert.match(result.stdout, /dossiers ok\s+: 7\/7/);
  assert.match(result.stdout, /dossiers fail\s+: 0/);
  for (const { dir } of SUITES) {
    assert.ok(result.stdout.includes(`✓ ${dir} OK`), `dossier non exécuté: ${dir}`);
  }
  // `src/server/continuity`, `src/server/jobs/live` et `tests/server` sont
  // dans SERIAL_SUBSTRINGS ; `src/demo` non.
  assert.ok(result.stdout.includes("=== src/server/continuity  (1 fichier(s), série) ==="));
  assert.ok(result.stdout.includes("=== src/demo  (1 fichier(s)) ==="));

  // ── Ligne 84 : effet externe réel du handler `exit`. ────────────────────────
  // Le TMPDIR de l'enfant ne contient plus aucune racine `boby-test-*` : la
  // ligne 82 en a créé une, la ligne 84 l'a supprimée. Contre-épreuve connue :
  // sans ce handler, `mkdtempSync` laisse la racine derrière lui.
  const payload = JSON.parse(readFileSync(RESULT_PATH, "utf8")) as {
    exitCode: number;
    leftovers: string[];
    coveredFiles: number;
  };
  assert.equal(payload.exitCode, 0);
  assert.deepEqual(payload.leftovers, [], "la racine jetable du runner doit être supprimée à la sortie");

  // ── Lignes 211-217 : routage RÉEL des frontières Docker. ───────────────────
  const envOf = (slug: string) =>
    JSON.parse(readFileSync(join(OUT_DIR, `env-${slug}.json`), "utf8")) as Record<string, string | null>;
  // Continuity exige le lifecycle complet ; Covenant garde l'endpoint de build.
  const continuity = envOf("continuity");
  assert.equal(continuity.DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(continuity.BOBY_BUILD_DOCKER_HOST, `unix://${BUILD_SOCKET}`);
  assert.equal(continuity.BOBY_TEST_WORKSPACE_SANDBOX, "1");
  // Le câblage de la cage est indivisible : sans l'opt-in, `verify` refuse et les
  // preuves E2E continuity tombent (constaté sur la première campagne réellement
  // exécutée sous cage : 7 échecs, tous « opt-in sandbox absent »).
  assert.equal(continuity.BOBY_SANDBOX_ACTIVE, "true");
  assert.equal(continuity.BOBY_DOCKER_REQUIRE_DEDICATED, "1");
  assert.equal(continuity.BOBY_SANDBOX_TEST_DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(continuity.BOBY_DOCKER_SOCKET_PATH, LIVE_SOCKET);
  assert.equal(continuity.BOBY_DOCKER_EPOCH_FILE, EPOCH_FILE);
  assert.equal(continuity.BOBY_DOCKER_DATA_ROOT, DATA_ROOT);
  const covenant = envOf("covenant");
  assert.equal(covenant.DOCKER_HOST, `unix://${BUILD_SOCKET}`);
  assert.equal(covenant.BOBY_BUILD_DOCKER_HOST, `unix://${BUILD_SOCKET}`);
  assert.equal(covenant.BOBY_TEST_WORKSPACE_SANDBOX, "1");
  assert.equal(covenant.BOBY_SANDBOX_ACTIVE, "true");
  assert.equal(covenant.BOBY_DOCKER_REQUIRE_DEDICATED, null);

  // Ligne 212 fausse puis ligne 215 vraie : `src/server/jobs/live` est dans
  // LIVE_SANDBOX_TEST_DIRS et reçoit la frontière LIVE, pas celle de build.
  const live = envOf("joblive");
  const patchLive = envOf("patchlive");
  assert.equal(patchLive.DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(patchLive.BOBY_DOCKER_EPOCH_FILE, EPOCH_FILE);
  assert.equal(patchLive.BOBY_DOCKER_REQUIRE_DEDICATED, "1");
  assert.equal(live.DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(live.BOBY_DOCKER_REQUIRE_DEDICATED, "1");
  assert.equal(live.BOBY_DOCKER_SOCKET_PATH, LIVE_SOCKET);
  assert.equal(live.BOBY_DOCKER_EPOCH_FILE, EPOCH_FILE);
  assert.equal(live.BOBY_DOCKER_DATA_ROOT, DATA_ROOT);
  assert.equal(live.BOBY_TEST_WORKSPACE_SANDBOX, null);
  assert.equal(live.BOBY_SANDBOX_ACTIVE, null, "l'opt-in ne déborde pas sur la frontière LIVE");

  const bootLive = envOf("bootlive");
  assert.equal(bootLive.DOCKER_HOST, `unix://${LIVE_SOCKET}`);
  assert.equal(bootLive.BOBY_DOCKER_REQUIRE_DEDICATED, "1");

  // Les deux prédicats faux : socket explicitement indisponible (fail-closed).
  for (const slug of ["demo", "extra"]) {
    const other = envOf(slug);
    assert.ok(
      other.DOCKER_HOST?.endsWith(`/${UNAVAILABLE_SOCKET}`),
      `${slug} ne doit recevoir aucune frontière Docker: ${other.DOCKER_HOST}`,
    );
    assert.equal(other.BOBY_TEST_WORKSPACE_SANDBOX, null);
    assert.equal(other.BOBY_SANDBOX_ACTIVE, null, "l'opt-in reste confiné aux dossiers de cage");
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

  // Les lignes sont LOCALISÉES DANS LA SOURCE, jamais épinglées en dur : un
  // ajout anodin en tête du runner décalait tout et faisait échouer cette garde
  // pour une raison sans rapport avec ce qu'elle protège (constaté en
  // corrigeant BOBY-AUDIT-0009).
  const runnerLines = readFileSync(join(REPO, "scripts/test-all.mjs"), "utf8").split("\n");
  const ligneDe = (motif: string): number => {
    const index = runnerLines.findIndex((l) => l.includes(motif));
    assert.notEqual(index, -1, `motif introuvable dans le runner : ${motif}`);
    return index + 1;
  };

  const ligneNettoyage = ligneDe('process.on("exit"');
  const exitHandler = functionHitsAt(item, ligneNettoyage, ligneNettoyage + 2);
  assert.equal(exitHandler.length, 1, "une seule fonction couvre le handler de sortie");
  assert.ok(exitHandler[0] > 0, "le handler de nettoyage doit être crédité");

  // `.some()` court-circuite : le prédicat DOCKER_TEST_DIRS est appelé une fois
  // par entrée jusqu'au premier `true`. Sur les sept dossiers :
  // 2 (src/demo) + 1 (continuity) + 2 (covenant) + 2 (jobs/live)
  // + 2 (server/live) + 2 (projects/live) + 2 (tests/server) = 13 appels.
  const ligneDocker = ligneDe("DOCKER_TEST_DIRS.some(");
  const dockerPredicate = functionHitsAt(item, ligneDocker, ligneDocker);
  assert.equal(dockerPredicate.length, 1, "une seule fonction sur le prédicat DOCKER_TEST_DIRS");
  assert.equal(dockerPredicate[0], 13, "prédicat DOCKER_TEST_DIRS: 2+1+2+2+2+2+2 appels");

  // Prédicat LIVE : évalué seulement quand le précédent a rendu `false`, donc
  // jamais pour continuity ou covenant. 3 (src/demo) + 1 (jobs/live, vrai d'emblée)
  // + 2 (server/live) + 3 (projects/live) + 3 (tests/server) = 12 appels.
  const ligneLive = ligneDe("LIVE_SANDBOX_TEST_DIRS.some(");
  const livePredicate = functionHitsAt(item, ligneLive, ligneLive);
  assert.equal(livePredicate.length, 1, "une seule fonction sur le prédicat LIVE_SANDBOX_TEST_DIRS");
  assert.equal(livePredicate[0], 12, "prédicat LIVE_SANDBOX_TEST_DIRS: 3+1+2+3+3 appels");

  const missingLiveEnv = { ...env };
  delete missingLiveEnv.BOBY_SANDBOX_TEST_DOCKER_HOST;
  delete missingLiveEnv.BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE;
  delete missingLiveEnv.BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT;
  const missing = spawnSync(process.execPath, [
    CHILD,
    join(OUT_DIR, "missing-live-result.json"),
    join(OUT_DIR, "missing-live-coverage.json"),
  ], {
    cwd: FIXTURE,
    encoding: "utf8",
    env: missingLiveEnv,
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /test:all — frontière LIVE incomplète/);

  const skippedLivePath = join(FIXTURE, "src/server/jobs/live/joblive_fixture.test.ts");
  writeFileSync(skippedLivePath, [
    'import { test } from "node:test";',
    'test("skip interdit", { skip: true }, () => {});',
    "",
  ].join("\n"), { mode: 0o600 });
  const skipped = spawnSync(process.execPath, [
    CHILD,
    join(OUT_DIR, "skipped-live-result.json"),
    join(OUT_DIR, "skipped-live-coverage.json"),
  ], {
    cwd: FIXTURE,
    encoding: "utf8",
    env,
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(skipped.status, 1);
  assert.match(
    `${skipped.stdout}\n${skipped.stderr}`,
    /NO_SKIP_REPORTER_VIOLATION expected=17 completed=1 incomplete=skip interdit/,
  );
});

// BOBY-AUDIT-0008, second tour — la cage TOTALEMENT absente.
//
// Les cas déjà couverts plus haut supposent tous que le daemon de build/test
// est là : frontière LIVE incomplète, skip interdit dans une suite LIVE. Le cas
// qui manquait est celui du poste sans daemon du tout. Les dossiers LIVE
// s'exécutaient alors normalement, toutes leurs suites sortaient `# SKIP`,
// `node --test` rendait 0, et le runner les comptait « ok ». Une campagne
// réelle a ainsi affiché « dossiers ok : 38/39 » avec DEUX dossiers à zéro test.
//
// Contre-épreuve : sans la déclaration des dossiers LIVE dans
// DIRS_EXIGEANT_CAGE_DOCKER, les deux assertions `✓ … OK` ci-dessous passent et
// ce test échoue.
test("cage absente : les dossiers LIVE sont NON EXÉCUTÉS, jamais comptés verts", LINUX_RUN_USER, () => {
  // On remet la suite LIVE dans son état nominal : ce qui est jugé ici n'est pas
  // un skip écrit dans le test, mais l'absence de daemon.
  writeFileSync(
    join(FIXTURE, "src/server/jobs/live/joblive_fixture.test.ts"),
    fixtureSuite("joblive", 17),
    { mode: 0o600 },
  );

  const sansCage: NodeJS.ProcessEnv = {
    PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
    HOME: CHILD_HOME,
    TMPDIR: CHILD_TMP,
    NODE_V8_COVERAGE: DISCARDED_V8,
    BOBY_E2E_COVERAGE_FILE: SHARED_COVERAGE_PATH,
    NODE_NO_WARNINGS: "1",
    NO_COLOR: "1",
  };

  const lancer = (slug: string, extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [
    CHILD,
    join(OUT_DIR, `${slug}-result.json`),
    join(OUT_DIR, `${slug}-coverage.json`),
  ], {
    cwd: FIXTURE,
    encoding: "utf8",
    env: { ...sansCage, ...extra },
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  // (a) Profil de qualification obligatoire : la campagne ÉCHOUE.
  const strict = lancer("sans-cage-strict");
  const sortieStricte = `${strict.stdout}\n${strict.stderr}`;
  assert.equal(strict.status, 1, sortieStricte);
  assert.match(strict.stdout, /dossiers NON EXÉCUTÉS : 4/);
  assert.ok(!strict.stdout.includes("✓ src/server/projects/live OK"));
  assert.match(strict.stderr, /campagne INCOMPLÈTE/);
  assertCollectedCoverage(join(OUT_DIR, "sans-cage-strict-coverage.json"));
  assert.ok(
    !strict.stdout.includes("✓ src/server/jobs/live OK"),
    "un dossier LIVE sans daemon ne doit JAMAIS être coché vert",
  );
  assert.ok(
    !strict.stdout.includes("✓ src/server/live OK"),
    "un dossier LIVE sans daemon ne doit JAMAIS être coché vert",
  );

  // (b) Campagne partielle explicitement assumée : elle peut sortir 0, mais les
  //     dossiers LIVE restent NON EXÉCUTÉS — jamais convertis en réussite.
  const tolerant = lancer("sans-cage-tolerant", { BOBY_TEST_ALLOW_MISSING_DOCKER: "1" });
  const sortieTolerante = `${tolerant.stdout}\n${tolerant.stderr}`;
  assert.equal(tolerant.status, 0, sortieTolerante);
  assert.match(tolerant.stdout, /dossiers ok\s+: 3\/7/);
  assert.match(tolerant.stdout, /dossiers NON EXÉCUTÉS : 4/);
  assert.ok(!tolerant.stdout.includes("✓ src/server/projects/live OK"));
  assert.match(tolerant.stdout, /src\/server\/continuity, src\/server\/jobs\/live, src\/server\/live/);
  assert.match(tolerant.stderr, /campagne PARTIELLE assumée/);
  assertCollectedCoverage(join(OUT_DIR, "sans-cage-tolerant-coverage.json"));
  assert.ok(!tolerant.stdout.includes("✓ src/server/jobs/live OK"));
  assert.ok(!tolerant.stdout.includes("✓ src/server/live OK"));
});

// Une suite REQUISE qui disparaît de l'arborescence doit arrêter la campagne,
// que la cage soit là ou non : sinon la supprimer suffirait à la rendre verte.
test("suite LIVE requise absente : la campagne s'arrête, cage ou pas", LINUX_RUN_USER, () => {
  const ecarte = join(FIXTURE, "src/server/live");
  const refuge = join(FIXTURE, "live-mis-de-cote");
  renameSync(ecarte, refuge);
  try {
    const r = spawnSync(process.execPath, [
      CHILD,
      join(OUT_DIR, "live-absent-result.json"),
      join(OUT_DIR, "live-absent-coverage.json"),
    ], {
      cwd: FIXTURE,
      encoding: "utf8",
      env: {
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
        HOME: CHILD_HOME,
        TMPDIR: CHILD_TMP,
        NODE_V8_COVERAGE: DISCARDED_V8,
        BOBY_E2E_COVERAGE_FILE: SHARED_COVERAGE_PATH,
        NODE_NO_WARNINGS: "1",
        NO_COLOR: "1",
      },
      timeout: 240_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /suite REQUISE absente de l'arborescence : src\/server\/live/);
    assertCollectedCoverage(join(OUT_DIR, "live-absent-coverage.json"));
  } finally {
    renameSync(refuge, ecarte);
  }
});

// Revue indépendante, MEDIUM `unsafe-recursive-cleanup`.
//
// La garde d'attribution supprimait `<cwd>/data` dès lors qu'il n'existait pas au
// démarrage du runner. Se fonder là-dessus pour un `rm -rf` est trop faible :
// l'appartenance du contenu n'est pas prouvée. Le runner met désormais en
// QUARANTAINE sous un nom unique, par renommage atomique — il ne supprime ni
// n'écrase jamais.
test("pollution <cwd>/data : mise en quarantaine, jamais supprimée", LINUX_RUN_USER, () => {
  const pollueur = join(FIXTURE, "src/demo/demo_fixture.test.ts");
  const original = readFileSync(pollueur, "utf8");
  writeFileSync(pollueur, [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { test } from "node:test";',
    "",
    'test("suite qui pollue <cwd>/data", () => {',
    '  const data = join(process.cwd(), "data");',
    "  mkdirSync(data, { recursive: true });",
    '  writeFileSync(join(data, "SENTINELLE"), "contenu d\'appartenance incertaine\\n");',
    "});",
    "",
  ].join("\n"), { mode: 0o600 });

  try {
    const r = spawnSync(process.execPath, [
      CHILD,
      join(OUT_DIR, "quarantaine-result.json"),
      join(OUT_DIR, "quarantaine-coverage.json"),
    ], {
      cwd: FIXTURE,
      encoding: "utf8",
      env: {
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
        HOME: CHILD_HOME,
        TMPDIR: CHILD_TMP,
        NODE_V8_COVERAGE: DISCARDED_V8,
        BOBY_E2E_COVERAGE_FILE: SHARED_COVERAGE_PATH,
        NODE_NO_WARNINGS: "1",
        NO_COLOR: "1",
        BOBY_TEST_ALLOW_MISSING_DOCKER: "1",
      },
      timeout: 240_000,
      maxBuffer: 32 * 1024 * 1024,
    });

    const sortie = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 1, `la pollution doit faire échouer la campagne : ${sortie}`);
    assert.match(sortie, /src\/demo a créé .*data .*SENTINELLE.* → mis en quarantaine/);
    assert.match(sortie, /garde-hygiene|POLLUTION/);
    assertCollectedCoverage(join(OUT_DIR, "quarantaine-coverage.json"));

    // Le contenu n'est ni supprimé ni écrasé : il est déplacé, intact.
    assert.equal(existsSync(join(FIXTURE, "data")), false, "le répertoire pollué doit avoir été déplacé");
    const quarantaines = readdirSync(FIXTURE).filter((n) => n.startsWith("data.pollution-"));
    assert.equal(quarantaines.length, 1, `une quarantaine attendue, trouvé ${quarantaines.join(", ")}`);
    assert.equal(
      readFileSync(join(FIXTURE, quarantaines[0], "SENTINELLE"), "utf8"),
      "contenu d'appartenance incertaine\n",
      "le contenu mis en quarantaine doit être intact",
    );
    rmSync(join(FIXTURE, quarantaines[0]), { recursive: true, force: true });
  } finally {
    writeFileSync(pollueur, original, { mode: 0o600 });
  }
});

test("une quarantaine occupée ou refusée ne détruit jamais les données ni les preuves précédentes", LINUX_RUN_USER, () => {
  const pollueur = join(FIXTURE, "src/demo/demo_fixture.test.ts");
  const original = readFileSync(pollueur, "utf8");
  writeFileSync(pollueur, [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    'import { test } from "node:test";',
    'test("fixture pollution", () => { mkdirSync("data", {recursive:true}); writeFileSync("data/SENTINELLE", "fixture conservée\\n"); });',
  ].join("\n"));
  try {
    for (const fault of ["collision", "refused"]) {
      const before = new Set(readdirSync(FIXTURE));
      const result = spawnSync(process.execPath, [CHILD,
        join(OUT_DIR, `${fault}-result.json`), join(OUT_DIR, `${fault}-coverage.json`)], {
        cwd: FIXTURE, encoding: "utf8", timeout: 240_000,
        env: { PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          HOME: CHILD_HOME, TMPDIR: CHILD_TMP, NODE_V8_COVERAGE: DISCARDED_V8,
          BOBY_E2E_COVERAGE_FILE: SHARED_COVERAGE_PATH, NODE_NO_WARNINGS: "1", NO_COLOR: "1",
          BOBY_TEST_ALLOW_MISSING_DOCKER: "1", BOBY_TESTALL_QUARANTINE_FAULT: fault },
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /POLLUTION/);
      assertCollectedCoverage(join(OUT_DIR, `${fault}-coverage.json`));
      if (fault === "collision") {
        assert.equal(existsSync(join(FIXTURE, "data")), false);
        const quarantines = readdirSync(FIXTURE).filter((name) => !before.has(name) && name.startsWith("data.pollution-"));
        assert.equal(quarantines.length, 2);
        const previous = quarantines.find((name) => existsSync(join(FIXTURE, name, "OLDER")))!;
        const current = quarantines.find((name) => existsSync(join(FIXTURE, name, "SENTINELLE")))!;
        assert.notEqual(previous, current);
        assert.equal(readFileSync(join(FIXTURE, previous, "OLDER"), "utf8"), "ancienne preuve intacte\n");
        assert.equal(readFileSync(join(FIXTURE, current, "SENTINELLE"), "utf8"), "fixture conservée\n");
      } else {
        assert.match(result.stderr, /QUARANTAINE IMPOSSIBLE/);
        assert.match(result.stderr, /<hors dossier>/);
        assert.equal(readFileSync(join(FIXTURE, "data", "SENTINELLE"), "utf8"), "fixture conservée\n");
      }
    }
  } finally { writeFileSync(pollueur, original); }
});
