import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  endpointSha256,
  publishDockerEpoch,
  validatePublisherEnvironment,
} from "../../deploy/sandbox/publish-docker-epoch.mjs";

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  scratchRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function publisherEnv(root: string, dockerBin: string): Record<string, string> {
  const epochDir = join(root, "epoch");
  mkdirSync(epochDir, { mode: 0o700, recursive: true });
  return {
    PATH: "/usr/bin:/bin",
    HOME: root,
    DOCKER_HOST: `unix://${root}/boby-docker/docker.sock`,
    BOBY_DOCKER_SOCKET_PATH: `${root}/boby-docker/docker.sock`,
    BOBY_DOCKER_DATA_ROOT: join(root, "data"),
    BOBY_DOCKER_EPOCH_FILE: join(epochDir, "epoch.json"),
    INVOCATION_ID: "0123456789abcdef0123456789abcdef",
    BOBY_DOCKER_BIN: dockerBin,
  };
}

test("validatePublisherEnvironment exige la frontière complète du daemon dédié", () => {
  const root = scratch("boby-epoch-env-");
  const env = publisherEnv(root, "/bin/false");
  const config = validatePublisherEnvironment(env);
  assert.equal(config.socketPath, `${root}/boby-docker/docker.sock`);
  assert.equal(config.invocationId, "0123456789abcdef0123456789abcdef");
  assert.equal(config.dataRoot, join(root, "data"));

  assert.throws(() => validatePublisherEnvironment({ ...env, DOCKER_HOST: "" }), /DOCKER_HOST manquant/);
  assert.throws(
    () => validatePublisherEnvironment({ ...env, DOCKER_HOST: `unix://${root}/autre.sock` }),
    /frontière daemon Docker dédié invalide/,
  );
  assert.throws(
    () => validatePublisherEnvironment({ ...env, INVOCATION_ID: "PAS-UN-HEX-32" }),
    /frontière daemon Docker dédié invalide/,
  );
  assert.equal(
    endpointSha256(config.dockerHost),
    endpointSha256(`unix://${root}/boby-docker/docker.sock`),
  );
  assert.match(endpointSha256(config.dockerHost), /^[a-f0-9]{64}$/);
});

test("publishDockerEpoch rapporte l'échec docker info par code, signal ou erreur de spawn", () => {
  const root = scratch("boby-epoch-fail-");

  // 1) Binaire absent : spawnSync ne rend ni status ni signal, seulement error.
  assert.throws(
    () => publishDockerEpoch(publisherEnv(root, join(root, "docker-absent"))),
    (error: unknown) => error instanceof Error &&
      /^docker info epoch impossible \(spawnSync .*docker-absent ENOENT\)$/.test(error.message),
  );

  // 2) Binaire présent qui refuse : seul le code de sortie est disponible.
  const refusing = join(root, "docker-refuse");
  writeFileSync(refusing, "#!/bin/sh\nexit 3\n", { mode: 0o700 });
  chmodSync(refusing, 0o700);
  assert.throws(
    () => publishDockerEpoch(publisherEnv(root, refusing)),
    (error: unknown) => error instanceof Error &&
      error.message === "docker info epoch impossible (3)",
  );

  // 3) Tué par signal : le signal prime sur le code absent.
  const killed = join(root, "docker-kill");
  writeFileSync(killed, "#!/bin/sh\nkill -KILL $$\n", { mode: 0o700 });
  chmodSync(killed, 0o700);
  assert.throws(
    () => publishDockerEpoch(publisherEnv(root, killed)),
    (error: unknown) => error instanceof Error &&
      error.message === "docker info epoch impossible (SIGKILL)",
  );
});
