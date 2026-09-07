import { strict as assert } from "node:assert";
import { lstatSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  assertBuildTestDockerEndpoint,
  buildTestDockerSocket,
  liveSandboxDockerSocket,
  safeDockerTestEnv,
  safeLiveSandboxDockerEnv,
} from "../../scripts/test-runner-env.mjs";

const HOST = "unix:///run/user/1000/boby-build-test/boby-build-final-gate.Ab3-x/docker.sock";

test("le runner branche uniquement le daemon Docker de build/test non secret", () => {
  assert.deepEqual(safeDockerTestEnv({
    BOBY_BUILD_DOCKER_HOST: ` ${HOST} `,
    OPENAI_API_KEY: "interdit",
    BOBY_DOCKER_EPOCH_FILE: "/secret/runtime-epoch",
  }), {
    DOCKER_HOST: HOST,
    BOBY_BUILD_DOCKER_HOST: HOST,
    BOBY_TEST_WORKSPACE_SANDBOX: "1",
    // L'opt-in fait partie du câblage, pas d'un réglage séparé.
    // `workspaceSandboxUnreadyReason()` exige les DEUX : la porte de test lève le
    // verrou de version, puis `optIn` est vérifié juste après. Sans lui, la cage
    // se refusait elle-même — les 7 preuves E2E de `src/server/continuity`
    // échouaient sur « opt-in sandbox absent » à la première campagne où elles
    // ont réellement tourné. Ce deepEqual reste STRICT : il continue de prouver
    // qu'aucune autre clé (ni secret, ni epoch runtime) ne fuit dans cet env.
    BOBY_SANDBOX_ACTIVE: "true",
  });
  assert.equal(
    buildTestDockerSocket(HOST),
    "/run/user/1000/boby-build-test/boby-build-final-gate.Ab3-x/docker.sock",
  );
});

test("le runner refuse tout endpoint hors boby-build-test/<nonce>/docker.sock", () => {
  const refused = [
    // endpoint implicite
    undefined,
    "",
    "   ",
    42,
    // socket Docker partagé de l'hôte
    "unix:///run/user/1000/docker.sock",
    "unix:///var/run/docker.sock",
    // socket runtime Boby
    "unix:///run/user/1000/boby-docker/docker.sock",
    "unix:///run/user/1000/boby-build-test/boby-docker/docker.sock",
    // transports distants
    "tcp://127.0.0.1:2375",
    "ssh://ubuntu@127.0.0.1",
    "npipe:////./pipe/docker_engine",
    // hors boby-build-test, ou nonce/segment non conforme
    "unix:///run/user/1000/boby-build-test/docker.sock",
    "unix:///run/user/1000/boby-build-test/gate/nested/docker.sock",
    "unix:///run/user/1000/boby-build-test/gate/dockerXsock",
    "unix:///run/user/1000/boby-build-test/.hidden/docker.sock",
    "unix:///run/user/1000/other/gate/docker.sock",
    "unix:///run/user/abc/boby-build-test/gate/docker.sock",
    "unix:///tmp/boby-build-test/gate/docker.sock",
  ];
  for (const host of refused) {
    assert.equal(buildTestDockerSocket(host), null, `accepté à tort: ${String(host)}`);
    assert.deepEqual(safeDockerTestEnv({ BOBY_BUILD_DOCKER_HOST: host }), {});
  }
  assert.deepEqual(safeDockerTestEnv({}), {});
});

test("la garde runtime prouve que l'endpoint est un socket non redirigé", async () => {
  const root = mkdtempSync(join(tmpdir(), "boby-endpoint-guard-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const socketPath = join(root, "docker.sock");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  after(() => server.close());

  // Le socket réel vit dans un répertoire temporaire ; seules les sondes
  // runtime sont redirigées vers lui, la garde lexicale reste inchangée.
  assert.equal(
    assertBuildTestDockerEndpoint(HOST, {
      lstatSync: () => lstatSync(socketPath),
      realpathSync: (path: string) => path,
    }),
    "/run/user/1000/boby-build-test/boby-build-final-gate.Ab3-x/docker.sock",
  );

  assert.throws(
    () => assertBuildTestDockerEndpoint("unix:///run/user/1000/docker.sock", {
      lstatSync: () => lstatSync(socketPath),
      realpathSync: (path: string) => path,
    }),
    /endpoint Docker de test refusé/,
  );

  assert.throws(
    () => assertBuildTestDockerEndpoint(HOST, {
      lstatSync: () => lstatSync(socketPath),
      realpathSync: () => "/run/user/1000/docker.sock",
    }),
    /endpoint Docker de test redirigé/,
  );

  const plain = join(root, "plain");
  writeFileSync(plain, "");
  assert.throws(
    () => assertBuildTestDockerEndpoint(HOST, {
      lstatSync: () => lstatSync(plain),
      realpathSync: (path: string) => path,
    }),
    /endpoint Docker de test non socket/,
  );

  // Un alias symbolique vers le socket n'est jamais un socket pour lstat :
  // la redirection est donc bien détectable avant toute connexion.
  const alias = join(root, "alias.sock");
  symlinkSync(socketPath, alias);
  assert.equal(lstatSync(alias).isSocket(), false);
  assert.equal(realpathSync(alias), realpathSync(socketPath));
});

const LIVE_HOST =
  "unix:///run/user/1000/boby-build-test/boby-build-final-gate.Ab3-x/boby-docker/docker.sock";
const LIVE_SOCKET =
  "/run/user/1000/boby-build-test/boby-build-final-gate.Ab3-x/boby-docker/docker.sock";

test("la frontière live n'accepte que le segment boby-docker du nonce éphémère", () => {
  assert.equal(liveSandboxDockerSocket(` ${LIVE_HOST} `), LIVE_SOCKET);
  const refused = [
    undefined,
    "",
    "   ",
    42,
    // socket partagé de l'hôte et runtime Boby
    "unix:///run/user/1000/docker.sock",
    "unix:///run/user/1000/boby-docker/docker.sock",
    "unix:///run/user/1000/boby-docker/nonce/docker.sock",
    // socket de build/test SANS le segment boby-docker exigé par le lifecycle
    "unix:///run/user/1000/boby-build-test/gate/docker.sock",
    // segment supplémentaire, nonce caché, chemin hors runtime utilisateur
    "unix:///run/user/1000/boby-build-test/gate/boby-docker/sub/docker.sock",
    "unix:///run/user/1000/boby-build-test/.cache/boby-docker/docker.sock",
    "unix:///tmp/boby-build-test/gate/boby-docker/docker.sock",
    "unix:///run/user/abc/boby-build-test/gate/boby-docker/docker.sock",
    // transports distants
    "tcp://127.0.0.1:2375",
    "ssh://ubuntu@127.0.0.1",
  ];
  for (const host of refused) {
    assert.equal(liveSandboxDockerSocket(host), null, `accepté à tort: ${String(host)}`);
  }
});

test("l'env live exige socket, epoch et data-root prouvés, sinon fail-closed", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-live-env-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const epochFile = join(root, "epoch.ready");
  writeFileSync(epochFile, "{}\n", { mode: 0o600 });
  const deps = {
    lstatSync: (path: string) => (path === LIVE_SOCKET
      ? { isSocket: () => true, isFile: () => false }
      : lstatSync(path)),
    realpathSync: (path: string) => path,
  };
  const complete = {
    BOBY_SANDBOX_TEST_DOCKER_HOST: LIVE_HOST,
    BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE: epochFile,
    BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT: join(root, "data"),
    ANTHROPIC_API_KEY: "interdit",
  };
  assert.deepEqual(safeLiveSandboxDockerEnv(complete, deps), {
    DOCKER_HOST: `unix://${LIVE_SOCKET}`,
    BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    BOBY_DOCKER_SOCKET_PATH: LIVE_SOCKET,
    BOBY_DOCKER_EPOCH_FILE: epochFile,
    BOBY_DOCKER_DATA_ROOT: join(root, "data"),
  });

  // Chaque pièce manquante ou non absolue rend un env vide.
  assert.deepEqual(safeLiveSandboxDockerEnv({}, deps), {});
  assert.deepEqual(
    safeLiveSandboxDockerEnv({ ...complete, BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE: "relatif" }, deps),
    {},
  );
  assert.deepEqual(
    safeLiveSandboxDockerEnv({ ...complete, BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT: "relatif" }, deps),
    {},
  );
  assert.deepEqual(
    safeLiveSandboxDockerEnv(
      { ...complete, BOBY_SANDBOX_TEST_DOCKER_HOST: "unix:///run/user/1000/docker.sock" },
      deps,
    ),
    {},
  );

  // Socket redirigé, socket non-socket et epoch non régulier : refusés.
  assert.deepEqual(safeLiveSandboxDockerEnv(complete, {
    ...deps,
    realpathSync: (path: string) => (path === LIVE_SOCKET ? "/run/user/1000/docker.sock" : path),
  }), {});
  assert.deepEqual(safeLiveSandboxDockerEnv(complete, {
    ...deps,
    lstatSync: (path: string) => (path === LIVE_SOCKET
      ? { isSocket: () => false, isFile: () => true }
      : lstatSync(path)),
  }), {});
  assert.deepEqual(safeLiveSandboxDockerEnv({
    ...complete,
    BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE: join(root, "data"),
  }, {
    ...deps,
    lstatSync: (path: string) => (path === LIVE_SOCKET
      ? { isSocket: () => true, isFile: () => false }
      : { isSocket: () => false, isFile: () => false }),
  }), {});
});
