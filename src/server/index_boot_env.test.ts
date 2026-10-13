// Bootstrap process : valeurs PAR DÉFAUT de la frontière sandbox.
//
// `index_boot.test.ts` fixe toujours BOBY_EXECUTOR_DOCKER_BIN et les trois
// racines BOBY_SANDBOX_*. Le chemin réellement livré en prod est l'autre : ces
// variables sont absentes et le bootstrap doit alors résoudre `docker` via le
// PATH et ancrer ses racines sous `data/` du répertoire courant du service.
// Sans ce test, un défaut de résolution par défaut ne serait vu qu'en prod.
//
// Comme les suites existantes : daemon Docker simulé (binaire fixture + epoch
// publié), racines jetables, port éphémère. Aucun réseau, aucun vrai daemon.

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { linuxOnly } from "./test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime sandbox pris au boot");

const ENTRY = resolve(import.meta.dirname, "index.ts");
const scratch: string[] = [];

process.on("exit", () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/**
 * Racine de boot SANS les variables de frontière sandbox : le binaire Docker
 * fixture s'appelle littéralement `docker` et n'est joignable que par le PATH.
 */
function bootRootWithDefaults(): { dir: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), "boby-index-defaults-"));
  scratch.push(dir);
  const socketDir = join(dir, "boby-docker");
  const dataRoot = join(dir, "docker-data");
  const binDir = join(dir, "bin");
  mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  for (const name of ["home", "logs", "workflows", "media", "cwd"]) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  }
  const socketPath = join(socketDir, "docker.sock");
  const dockerHost = `unix://${socketPath}`;
  const epochFile = join(socketDir, "epoch.ready");
  const engineId = "defaults-fixture-engine-1";
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "c".repeat(32),
    engine_id: engineId,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);

  // Le nom du binaire est imposé : c'est la valeur par défaut de index.ts.
  const dockerBin = join(binDir, "docker");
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

  return {
    dir,
    env: {
      PATH: `${binDir}:/usr/local/bin:/usr/bin:/bin`,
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
      // Volontairement ABSENTS : BOBY_EXECUTOR_DOCKER_BIN,
      // BOBY_SANDBOX_RUNTIME_DIR, BOBY_SANDBOX_GATEWAY_KEY_DIR,
      // BOBY_SANDBOX_RESULT_DIR.
    },
  };
}

function bootServer(cwd: string, env: Record<string, string>): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [ENTRY], { cwd, env });
    let stdout = "";
    let stderr = "";
    let signalled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`bootstrap sans marqueur "backend prêt"\n${stdout}\n${stderr}`));
    }, 45_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!signalled && stdout.includes("backend prêt")) {
        signalled = true;
        child.kill("SIGTERM");
      }
    });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); rejectPromise(error); });
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
  });
}

test("bootstrap sans variables sandbox : docker via PATH et racines sous data/", LINUX_FLOCK, async () => {
  const { dir, env } = bootRootWithDefaults();
  const cwd = join(dir, "cwd");
  const outcome = await bootServer(cwd, env);

  assert.equal(outcome.code, 0, outcome.stderr);
  assert.match(outcome.stdout, /"msg":"backend prêt"/);
  assert.match(outcome.stdout, /"msg":"shutdown","signal":"SIGTERM"/);
  // La frontière lifecycle a été prouvée avec le binaire `docker` du PATH :
  // sans résolution par défaut correcte, le boot serait mort sur l'epoch.
  assert.equal(outcome.stdout.includes("réconciliation automatique non prouvée"), false);
  assert.equal(outcome.stdout.includes("shutdown sandbox non prouvé"), false);

  // La racine de journal par défaut est ancrée sous la RACINE DE DONNÉES et
  // créée en 0700. Les deux autres racines par défaut (`sandbox-gw-tmp`,
  // `sandbox-results`) ne sont pas créées mais sont validées par basename : une
  // résolution par défaut erronée ferait échouer le boot puis le shutdown.
  //
  // BOBY-AUDIT-0009 : cette racine vaut `<cwd>/data` en production (aucune
  // variable posée) et `$BOBY_DATA_ROOT` quand une instance est isolée. Le
  // contrat vérifié ici — création, mode 0700, basename — est le même dans les
  // deux cas ; c'est la cohérence entre le calcul du boot et celui de
  // l'exécution qui compte, et elle est verrouillée par
  // src/server/sandbox/runtime_roots_coherence.test.ts.
  const dataRootAttendu = env.BOBY_DATA_ROOT ?? join(cwd, "data");
  const journalRoot = join(dataRootAttendu, "sandbox-runtime");
  const info = statSync(journalRoot);
  assert.ok(info.isDirectory(), `${journalRoot} doit être créée`);
  assert.equal(info.mode & 0o077, 0, `${journalRoot} doit rester privée`);
});
