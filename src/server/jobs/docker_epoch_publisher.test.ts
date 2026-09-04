import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const PUBLISHER = resolve(process.cwd(), "deploy/sandbox/publish-docker-epoch.mjs");

/** Racine jetable + faux client Docker scriptable, sans daemon ni réseau. */
function publisherFixture(dockerScript: string, dirMode = 0o700): {
  root: string;
  env: Record<string, string>;
  epochFile: string;
  dataRoot: string;
} {
  const root = mkdtempSync(join(tmpdir(), "boby-docker-publisher-"));
  const runtime = join(root, "boby-docker", "runtime");
  const dataRoot = join(root, "data");
  const docker = join(root, "fake-docker.sh");
  const epochFile = join(runtime, "epoch.ready");
  mkdirSync(runtime, { recursive: true, mode: dirMode });
  chmodSync(runtime, dirMode);
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  writeFileSync(docker, dockerScript);
  chmodSync(docker, 0o700);
  const socketPath = join(root, "boby-docker", "docker.sock");
  return {
    root,
    epochFile,
    dataRoot,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: root,
      INVOCATION_ID: "a".repeat(32),
      DOCKER_HOST: `unix://${socketPath}`,
      BOBY_DOCKER_SOCKET_PATH: socketPath,
      BOBY_DOCKER_DATA_ROOT: dataRoot,
      BOBY_DOCKER_EPOCH_FILE: epochFile,
      BOBY_DOCKER_BIN: docker,
    },
  };
}

const infoScript = (id: string, dataRoot: string, security = '["name=rootless"]') =>
  `#!/bin/sh\nprintf '%s|%s|%s\\n' '${id}' '"${dataRoot}"' '${security}'\n`;

test("le publisher lie atomiquement InvocationID, engine, data-root et endpoint dédié", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-docker-publisher-"));
  const runtime = join(root, "boby-docker", "runtime");
  const dataRoot = join(root, "data");
  const docker = join(root, "fake-docker.sh");
  const epochFile = join(runtime, "epoch.ready");
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  writeFileSync(docker, `#!/bin/sh\nprintf '%s|%s|%s\\n' '"daemon-test-1234"' '"${dataRoot}"' '["name=rootless"]'\n`);
  chmodSync(docker, 0o700);
  try {
    const socketPath = join(root, "boby-docker", "docker.sock");
    const result = spawnSync(process.execPath, [PUBLISHER], {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: root,
        INVOCATION_ID: "a".repeat(32),
        DOCKER_HOST: `unix://${socketPath}`,
        BOBY_DOCKER_SOCKET_PATH: socketPath,
        BOBY_DOCKER_DATA_ROOT: dataRoot,
        BOBY_DOCKER_EPOCH_FILE: epochFile,
        BOBY_DOCKER_BIN: docker,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const epoch = JSON.parse(readFileSync(epochFile, "utf8"));
    assert.equal(epoch.invocation_id, "a".repeat(32));
    assert.equal(epoch.engine_id, "daemon-test-1234");
    assert.equal(epoch.docker_root_dir, dataRoot);
    assert.match(epoch.endpoint_sha256, /^[a-f0-9]{64}$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le publisher refuse explicitement le socket rootless partagé", () => {
  const result = spawnSync(process.execPath, [PUBLISHER], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/tmp",
      INVOCATION_ID: "a".repeat(32),
      DOCKER_HOST: "unix:///run/user/1000/docker.sock",
      BOBY_DOCKER_SOCKET_PATH: "/run/user/1000/docker.sock",
      BOBY_DOCKER_DATA_ROOT: "/tmp/data",
      BOBY_DOCKER_EPOCH_FILE: "/tmp/epoch.ready",
      BOBY_DOCKER_BIN: "/bin/false",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /frontière daemon Docker dédié invalide/);
});

test("le publisher exige une preuve d'identité, de rootless et de data-root", () => {
  const cases: Array<[string, RegExp, (fixture: ReturnType<typeof publisherFixture>) => void]> = [
    ["#!/bin/sh\nprintf 'pas-du-json|x|y\\n'\n", /docker info non JSON/, () => {}],
    ["#!/bin/sh\nprintf 'un-seul-champ\\n'\n", /docker info incomplet/, () => {}],
    ["#!/bin/sh\nexit 0\n", /docker info incomplet/, () => {}],
    ["#!/bin/sh\nexit 3\n", /docker info epoch impossible \(3\)/, () => {}],
    // Client tué par signal : la cause reportée est le signal, pas un status.
    ["#!/bin/sh\nkill -TERM $$\n", /docker info epoch impossible \(SIGTERM\)/, () => {}],
  ];
  for (const [script, expected] of cases) {
    const fixture = publisherFixture(script);
    try {
      const result = spawnSync(process.execPath, [PUBLISHER], { encoding: "utf8", env: fixture.env });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, expected);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test("le publisher refuse un daemon non rootless, un data-root étranger et un dossier epoch ouvert", () => {
  const notRootless = publisherFixture("#!/bin/sh\nexit 0\n");
  writeFileSync(
    notRootless.env.BOBY_DOCKER_BIN,
    infoScript('"daemon-test-1234"', notRootless.dataRoot, '["name=seccomp"]'),
  );
  chmodSync(notRootless.env.BOBY_DOCKER_BIN, 0o700);
  const foreignRoot = publisherFixture("#!/bin/sh\nexit 0\n");
  writeFileSync(foreignRoot.env.BOBY_DOCKER_BIN, infoScript('"daemon-test-1234"', "/var/lib/docker"));
  chmodSync(foreignRoot.env.BOBY_DOCKER_BIN, 0o700);
  const openDir = publisherFixture("#!/bin/sh\nexit 0\n", 0o755);
  writeFileSync(openDir.env.BOBY_DOCKER_BIN, infoScript('"daemon-test-1234"', openDir.dataRoot));
  chmodSync(openDir.env.BOBY_DOCKER_BIN, 0o700);
  try {
    for (const [fixture, expected] of [
      [notRootless, /identité\/rootless du daemon non prouvée/],
      [foreignRoot, /data-root Docker inattendu/],
      [openDir, /répertoire epoch non privé/],
    ] as const) {
      const result = spawnSync(process.execPath, [PUBLISHER], { encoding: "utf8", env: fixture.env });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, expected);
    }
  } finally {
    for (const fixture of [notRootless, foreignRoot, openDir]) {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test("le publisher tolère un environnement minimal et un client Docker par défaut", () => {
  const fixture = publisherFixture("#!/bin/sh\nexit 0\n");
  try {
    // Sans BOBY_DOCKER_BIN ni HOME, le publisher retombe sur `docker`. Un PATH
    // vide mais explicite rend cette absence hermétique même sur un hôte CI qui
    // fournit par ailleurs un client Docker rootful.
    const emptyPath = join(fixture.root, "empty-path");
    mkdirSync(emptyPath, { mode: 0o700 });
    const { PATH: _path, HOME: _home, BOBY_DOCKER_BIN: _bin, ...minimal } = fixture.env;
    const result = spawnSync(process.execPath, [PUBLISHER], {
      encoding: "utf8",
      env: { ...minimal, PATH: emptyPath, XDG_RUNTIME_DIR: "/run/user/1000" },
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /docker info epoch impossible/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
