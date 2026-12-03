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
//    ne sortait jamais (faux "hang"). force-exit termine après les tests ; le preload bloque le transport
//    des résultats avant toute émission (nodejs/node#64833).
//  - --test-timeout : un vrai test bloqué ÉCHOUE au lieu de figer la CI.
//  - BOBY_DB_PATH isolé par dossier : sinon les tests tournent contre la base
//    de PROD (data/council.sqlite) et la mutent. Base temp jetable par dossier.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxDockerDaemonBoundaryFromEnv } from "../src/server/jobs/sandbox_lifecycle.ts";
import { assertBuildTestDockerEndpoint, safeDockerTestEnv, safeLiveSandboxDockerEnv } from "./test-runner-env.mjs";
import { selectShard } from "./test-shards.mjs";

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
  "src/server/media", // media.test et chat_media.test partagent le budget média de la base du dossier
  "src/server/mission", // conducteur, routes et auth partagent la base du dossier (verrou par discussion, réveil au démarrage, déclencheur de test)
  "src/server/memory", // *_inject.test.ts montent l'app
  "src/server/projects", // pr3_inject / projects_inject
  "src/server/push", // triggers.test vide push_subscriptions pendant que triggers_hooks.test compte sur son abonné (échecs intermittents sur main, 29 nov. 2026)
  "src/server/safety", // auth_inject
  "src/server/skills", // spec 009 : store/inject/lifecycle partagent la DB du dossier ; le balayage de lifecycle.test archive les lignes des autres fichiers
  "src/server/telegram", // spawn de fake binaries
  "src/server/engine", // run_engine _resetForTest DELETE engine_runs vs plan_approval (PR#3)
  "src/server/autonomy", // BOBY-AUDIT-0008 : halt.test.ts « database is locked » en concurrence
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
//
// Portabilité macOS : `os.tmpdir()` y vaut `/var/folders/…`, un alias symlink de
// `/private/var/folders/…`. Les gardes du produit comparent les racines à leur
// realpath (`realpathSync(root) !== root` → refus) : une racine non canonique
// produirait des faux refus « non canonique » sans aucun vrai traversal. On
// canonise donc la racine de la campagne ET le TMPDIR transmis aux suites
// (leurs `mkdtempSync(join(tmpdir(), …))` deviennent canoniques). Sous Linux,
// `/tmp` est déjà canonique : aucun changement de comportement.
const CANONICAL_TMPDIR = realpathSync(tmpdir());
const RUN_ROOT = mkdtempSync(join(CANONICAL_TMPDIR, "boby-test-"));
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
  // Même racine temporaire canonique pour les suites (cf. CANONICAL_TMPDIR).
  if (safe.TMPDIR) safe.TMPDIR = CANONICAL_TMPDIR;
  return safe;
}

// Le daemon de build/test n'est branché qu'après preuve runtime que l'endpoint
// est bien le socket éphémère nommé par nonce sous boby-build-test. Un endpoint
// lexicalement acceptable mais redirigé arrête la campagne (fail-closed).
const DOCKER_TEST_ENV = safeDockerTestEnv(process.env);
if (typeof DOCKER_TEST_ENV.DOCKER_HOST === "string") {
  assertBuildTestDockerEndpoint(DOCKER_TEST_ENV.DOCKER_HOST, { lstatSync, realpathSync });
}

// Covenant utilise l'endpoint de build. Continuity reçoit aussi l'opt-in, mais
// son VERIFY exige la frontière LIVE et initialise le lifecycle dans sa fixture.
// Les suites historiques jobs/sandbox gardent un socket indisponible.
const DOCKER_TEST_DIRS = [
  "src/server/continuity",
  "src/server/covenant",
];

// Suites LIVE jobs/sandbox : elles reçoivent la frontière daemon dédiée
// (socket `<nonce>/boby-docker/docker.sock` du même daemon éphémère). Elles
// vivent dans un dossier distinct pour que les suites historiques du même
// domaine continuent de prouver le fail-closed « Docker indisponible ».
const LIVE_EXPECTED_TEST_COUNTS = new Map([
  ["src/server/jobs/live", 17],
  ["src/server/live", 4],
  ["src/server/projects/live", 2],
]);
const LIVE_SANDBOX_TEST_DIRS = [...LIVE_EXPECTED_TEST_COUNTS.keys()];
const LIVE_SANDBOX_ENV = safeLiveSandboxDockerEnv(process.env, { lstatSync, realpathSync });
if (typeof LIVE_SANDBOX_ENV.DOCKER_HOST === "string") {
  sandboxDockerDaemonBoundaryFromEnv(LIVE_SANDBOX_ENV).readEpoch();
}

// Une suite REQUISE qui a disparu de l'arborescence ne doit jamais passer
// inaperçue : sans cette garde, supprimer un dossier LIVE rendrait la campagne
// verte par absence. Le contrôle est donc INCONDITIONNEL — il ne dépend pas de
// la présence de la cage, contrairement à la frontière LIVE elle-même.
const missingLiveDirs = LIVE_SANDBOX_TEST_DIRS.filter(
  (required) => !dirs.some(([dir]) => dir === required),
);
if (missingLiveDirs.length > 0) {
  console.error(`test:all — suite REQUISE absente de l'arborescence : ${missingLiveDirs.join(", ")}`);
  process.exit(1);
}

// Toute campagne branchée sur le daemon rootless est la gate Linux complète :
// les deux dossiers LIVE doivent recevoir leur seconde frontière.
// Sans ces preuves, arrêter avant les tests plutôt que rendre vert par skip.
if (typeof DOCKER_TEST_ENV.DOCKER_HOST === "string") {
  if (typeof LIVE_SANDBOX_ENV.DOCKER_HOST !== "string") {
    console.error(`test:all — frontière LIVE incomplète (dossiers manquants: aucun)`);
    process.exit(1);
  }
}

// BOBY-AUDIT-0008 — reproductibilité de la campagne.
//
// Cinq suites `src/server/continuity` exigent une CAGE DOCKER RÉELLE (daemon
// rootless éphémère monté par `scripts/rootless-build-test.mjs`, cf. le job CI
// « npm test »). Sans elle, elles échouaient avec « sandbox indisponible » —
// un échec d'ENVIRONNEMENT indiscernable d'un échec de CODE. L'audit externe a
// relevé exactement ce point.
//
// Ce qu'on NE fait pas : les transformer en skips. Un test sauté n'est pas un
// test réussi, et rendre la gate verte par omission serait pire que le défaut.
//
// Ce qu'on fait : l'absence de cage est DÉTECTÉE, NOMMÉE et COMPTÉE. Par
// défaut, elle fait ÉCHOUER la campagne (la gate ne peut pas être verte sans
// avoir exercé l'isolation). `BOBY_TEST_ALLOW_MISSING_DOCKER=1` permet une
// campagne partielle assumée : ces dossiers sont alors reportés comme
// NON EXÉCUTÉS, jamais comme réussis, et le résumé le dit.
// Les dossiers LIVE exigent la cage AU MÊME TITRE que continuity. Sans cette
// déclaration, ils s'exécutaient quand même : toutes leurs suites sortaient
// `# SKIP`, node --test rendait 0, et le runner les comptait « ok ». La campagne
// affichait donc « dossiers ok : 38/39 » alors que DEUX dossiers n'avaient
// exécuté AUCUN test — un vert par omission, exactement ce que le finding 0008
// interdit. Déclarés ici, ils sont désormais comptés NON EXÉCUTÉS et font
// échouer la campagne, sauf campagne partielle explicitement assumée.
const DIRS_EXIGEANT_CAGE_DOCKER = ["src/server/continuity", ...LIVE_SANDBOX_TEST_DIRS];
const CAGE_DOCKER_DISPONIBLE = typeof DOCKER_TEST_ENV.DOCKER_HOST === "string";
const CAGE_MANQUANTE_TOLEREE = process.env.BOBY_TEST_ALLOW_MISSING_DOCKER === "1";
const nonExecutes = [];

// CI découpée (scripts/test-shards.mjs) : `npm test -- --shard=<morceau>`
// n'exécute que ce morceau. Les gardes ci-dessus restent évaluées sur
// l'arborescence COMPLÈTE ; sans option, la campagne entière tourne.
const SHARD = process.argv.find((arg) => arg.startsWith("--shard="))?.slice("--shard=".length);
const campaign = SHARD === undefined
  ? dirs
  : selectShard(dirs, SHARD, [...DIRS_EXIGEANT_CAGE_DOCKER, ...DOCKER_TEST_DIRS]);
if (campaign.length === 0) {
  console.error(`test:all — morceau ${SHARD} vide : aucun test à exécuter. Anormal.`);
  process.exit(1);
}
if (SHARD !== undefined) console.log(`test:all — morceau ${SHARD} : ${campaign.length}/${dirs.length} dossier(s)`);

// Garde d'hygiène (BOBY-AUDIT-0009) : on relève l'état de `<cwd>/data` AVANT
// la campagne. Si la suite le crée alors qu'il n'existait pas, la campagne
// échoue : c'est le signe qu'un module a de nouveau résolu un chemin depuis
// process.cwd() au lieu de la racine de données configurable.
const CWD_DATA_DIR = join(process.cwd(), "data");
const CWD_DATA_EXISTED_BEFORE = existsSync(CWD_DATA_DIR);

let totalPass = 0;
const failed = [];
// Attribution de la pollution (BOBY-AUDIT-0009) : quel DOSSIER a créé `<cwd>/data`.
const pollueurs = [];
// Horodatage unique de la campagne : rend les noms de quarantaine non colliants.
const RUN_STAMP = new Date().toISOString().replace(/[:.]/g, "-");

for (const [dir, files] of campaign) {
  if (!CAGE_DOCKER_DISPONIBLE && DIRS_EXIGEANT_CAGE_DOCKER.some((d) => dir.startsWith(d))) {
    console.log(
      `\n=== ${dir} — NON EXÉCUTÉ : cage Docker réelle absente ===\n` +
      `    Ces suites exigent le daemon rootless éphémère. Campagne reproductible :\n` +
      `    node scripts/rootless-build-test.mjs -- bash -c '…docker build… && npm test'\n` +
      `    (cf. .github/workflows/ci.yml, job « npm test »).`,
    );
    nonExecutes.push(dir);
    continue;
  }
  const serial = SERIAL_SUBSTRINGS.some((s) => dir.startsWith(s));
  const slug = dir.replaceAll("/", "_");
  const dbPath = join(RUN_ROOT, `${slug}.sqlite`);
  // BOBY-AUDIT-0009 : racine de données jetable par dossier. Sans elle, les
  // modules sandbox/media/logs résolvaient `<cwd>/data` — le répertoire de
  // données de PRODUCTION quand la campagne tourne depuis le checkout live.
  const dataRootDir = join(RUN_ROOT, `${slug}.data`);
  mkdirSync(dataRootDir, { recursive: true });
  for (const ext of ["", "-wal", "-shm"]) {
    try { rmSync(dbPath + ext, { force: true }); } catch { /* ignore */ }
  }

  const args = ["--test", "--test-force-exit",
    `--import=${new URL("./test-result-transport.mjs", import.meta.url).href}`,
    `--test-timeout=${TEST_TIMEOUT_MS}`];
  if (serial) args.push("--test-concurrency=1");
  const requireCompleteLiveRun = typeof DOCKER_TEST_ENV.DOCKER_HOST === "string" &&
    LIVE_SANDBOX_TEST_DIRS.includes(dir);
  if (requireCompleteLiveRun) args.push(`--test-reporter=${LIVE_NO_SKIP_REPORTER}`);
  else args.push(`--test-reporter=${new URL("./test-tap-reporter.mjs", import.meta.url).href}`);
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
        ? dir === "src/server/continuity"
          ? { ...DOCKER_TEST_ENV, ...LIVE_SANDBOX_ENV,
              BOBY_SANDBOX_TEST_DOCKER_HOST: LIVE_SANDBOX_ENV.DOCKER_HOST }
          : DOCKER_TEST_ENV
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
      BOBY_DATA_ROOT: dataRootDir,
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

  // BOBY-AUDIT-0009 — attribution. La garde de fin de campagne prouvait QU'UN
  // module avait résolu `<cwd>/data`, sans jamais dire LEQUEL : le diagnostic
  // repartait de zéro à chaque fois. On relève donc après CHAQUE dossier, et on
  // nomme le coupable avec ce qu'il a écrit.
  //
  // Revue indépendante (MEDIUM `unsafe-recursive-cleanup`) : la première version
  // SUPPRIMAIT le répertoire. Se fonder sur « il n'existait pas au démarrage »
  // pour décider d'un `rm -rf` est trop faible — l'appartenance du contenu n'est
  // pas prouvée, et une campagne lancée depuis un répertoire inattendu
  // détruirait des données qui ne lui appartiennent pas. On ne supprime plus
  // rien : on MET EN QUARANTAINE sous un nom unique, par un renommage atomique
  // dans le même parent. Si le renommage échoue, on garde le contenu INTACT et
  // la campagne échoue en le disant.
  if (!CWD_DATA_EXISTED_BEFORE && existsSync(CWD_DATA_DIR)) {
    const contenu = readdirSync(CWD_DATA_DIR).join(", ");
    let quarantaine = null;
    for (let n = 0; n < 50 && quarantaine === null; n += 1) {
      const cible = `${CWD_DATA_DIR}.pollution-${dir.replaceAll("/", "_")}-${RUN_STAMP}${n === 0 ? "" : `-${n}`}`;
      if (existsSync(cible)) continue;
      try {
        renameSync(CWD_DATA_DIR, cible);
        quarantaine = cible;
      } catch (e) {
        // Renommage impossible (autre système de fichiers, permission) : on
        // n'insiste pas et surtout on ne supprime pas.
        pollueurs.push(`${dir} → ${contenu} [QUARANTAINE IMPOSSIBLE : ${e.message}]`);
        console.error(
          `  ⚠ ${dir} a créé ${CWD_DATA_DIR} (${contenu}) — mise en quarantaine IMPOSSIBLE, ` +
          `contenu laissé INTACT. Les dossiers suivants ne pourront plus être attribués.`,
        );
        break;
      }
    }
    if (quarantaine !== null) {
      pollueurs.push(`${dir} → ${contenu} [quarantaine : ${quarantaine}]`);
      console.error(`  ⚠ ${dir} a créé ${CWD_DATA_DIR} (${contenu}) → mis en quarantaine : ${quarantaine}`);
    }
  }
}

if (!CWD_DATA_EXISTED_BEFORE && existsSync(CWD_DATA_DIR)) {
  // Écriture survenue hors du temps d'un dossier (processus survivant).
  pollueurs.push(`<hors dossier> → ${readdirSync(CWD_DATA_DIR).join(", ")}`);
}
if (pollueurs.length > 0) {
  console.error(
    `\ntest:all — POLLUTION : ${CWD_DATA_DIR} a été créé par la campagne. ` +
    `Un module ignore BOBY_DATA_ROOT / BOBY_SANDBOXES_ROOT — voir src/server/data_root.ts.\n` +
    `Dossier(s) responsable(s) :\n` +
    pollueurs.map((p) => `    - ${p}`).join("\n"),
  );
  failed.push("garde-hygiene:<cwd>/data");
}

console.log(`\n=== test:all summary ===`);
console.log(`dossiers ok           : ${totalPass}/${campaign.length}`);
console.log(`dossiers fail         : ${failed.length}`);
console.log(`dossiers NON EXÉCUTÉS : ${nonExecutes.length}${
  nonExecutes.length > 0 ? ` (cage Docker absente : ${nonExecutes.join(", ")})` : ""
}`);
if (failed.length > 0) console.log(`failed                : ${failed.join(", ")}`);

if (nonExecutes.length > 0) {
  if (!CAGE_MANQUANTE_TOLEREE) {
    console.error(
      `\ntest:all — campagne INCOMPLÈTE : ${nonExecutes.length} dossier(s) exigeant une cage ` +
      `Docker réelle n'ont pas été exercés. Monte le daemon éphémère, ou assume la campagne ` +
      `partielle avec BOBY_TEST_ALLOW_MISSING_DOCKER=1 (ces dossiers seront comptés NON EXÉCUTÉS, ` +
      `jamais réussis).`,
    );
    process.exit(1);
  }
  console.warn(
    `\ntest:all — campagne PARTIELLE assumée (BOBY_TEST_ALLOW_MISSING_DOCKER=1) : ` +
    `l'isolation conteneur n'a PAS été exercée. Ce résultat ne vaut pas gate de déploiement.`,
  );
}
process.exit(failed.length > 0 ? 1 : 0);
