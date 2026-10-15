import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { cageCreateSet, cageDirs, cageEnv, cageSocket, mountsMatch, parseCageVm, parseDockerRootDir } from "./cage.ts";

const DATA = "/Users/x/Library/Application Support/boby/data";
const PROJ = `${DATA}/projects`;

test("socket propre à boby (jamais celui de Docker Desktop) et empreinte comme le serveur", () => {
  assert.equal(cageSocket("/Users/x"), "/Users/x/.lima/boby-docker/sock/docker.sock");
  assert.ok(cageSocket("/Users/x").includes("/boby-docker/"));
  const set = cageCreateSet("/Users/x", DATA, PROJ);
  const sha = createHash("sha256").update("unix:///Users/x/.lima/boby-docker/sock/docker.sock").digest("hex");
  assert.ok(set.includes(`.param.endpointSha256="${sha}"`), set);
  assert.ok(set.includes(`.param.epochFile="${DATA}/boby-docker/epoch.ready"`), set);
});

test("la VM ne voit que les dossiers des cages : ni la base, ni les journaux, ni le reste du Mac", () => {
  const dirs = cageDirs(DATA, PROJ);
  assert.equal(dirs[0], PROJ);
  for (const d of dirs) assert.ok(d.startsWith(`${DATA}/`), d);
  for (const forbidden of [DATA, `${DATA}/logs`, `${DATA}/council.sqlite`, "/Users/x"]) assert.equal(dirs.includes(forbidden), false);
  const mounts = JSON.parse(cageCreateSet("/Users/x", DATA, PROJ).split(" | ")[0].slice(".mounts=".length));
  assert.deepEqual(mounts.map((m: { location: string }) => m.location), dirs);
  assert.ok(mounts.every((m: { writable: boolean }) => m.writable));
});

test("état de la VM lu dans limactl list --json, montages comparés exactement", () => {
  const line = (status: string, mounts: string[]) => JSON.stringify({ name: "boby-docker", status, config: { mounts: mounts.map((location) => ({ location })) } });
  const dirs = cageDirs(DATA, PROJ);
  assert.deepEqual(parseCageVm(line("Running", dirs)), { vm: "demarree", mounts: dirs });
  assert.equal(parseCageVm(line("Stopped", dirs)).vm, "arretee");
  assert.equal(parseCageVm(line("Broken", dirs)).vm, "autre");
  assert.equal(parseCageVm("").vm, "absente");
  assert.equal(parseCageVm(JSON.stringify({ name: "autre", status: "Running" })).vm, "absente");
  assert.equal(mountsMatch(dirs, DATA, PROJ), true);
  assert.equal(mountsMatch([...dirs, "/Users/x"], DATA, PROJ), false, "un montage en plus (le home) est refusé");
  assert.equal(mountsMatch(dirs.slice(1), DATA, PROJ), false);
});

test("dossier du daemon : seulement celui du daemon rootless dédié", () => {
  assert.equal(parseDockerRootDir('"/home/x.guest/.local/share/boby-docker"\n'), "/home/x.guest/.local/share/boby-docker");
  assert.equal(parseDockerRootDir('"/var/lib/docker"'), null, "daemon root (Docker Desktop) refusé");
  assert.equal(parseDockerRootDir("pas du json"), null);
});

test("environnement : cage du VPS quand elle est prête, poste sans cage sinon, sans héritage trompeur", () => {
  const ready = cageEnv({ ready: true, home: "/Users/x", dataRoot: DATA, dockerRootDir: "/home/x.guest/.local/share/boby-docker" });
  assert.deepEqual(ready, {
    BOBY_SANDBOX_ABSENT: undefined,
    BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    DOCKER_HOST: "unix:///Users/x/.lima/boby-docker/sock/docker.sock",
    BOBY_DOCKER_SOCKET_PATH: "/Users/x/.lima/boby-docker/sock/docker.sock",
    BOBY_DOCKER_EPOCH_FILE: `${DATA}/boby-docker/epoch.ready`,
    BOBY_DOCKER_DATA_ROOT: "/home/x.guest/.local/share/boby-docker",
    BOBY_SANDBOX_ACTIVE: "true",
  });
  const absent = cageEnv({ ready: false });
  assert.equal(absent.BOBY_SANDBOX_ABSENT, "1");
  for (const k of ["BOBY_DOCKER_REQUIRE_DEDICATED", "DOCKER_HOST", "BOBY_SANDBOX_ACTIVE", "BOBY_ENABLE_SANDBOX"]) {
    assert.ok(k in absent && absent[k] === undefined, `${k} retirée`);
  }
});
