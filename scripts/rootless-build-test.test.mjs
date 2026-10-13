import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { assertAllowedHost, buildChildEnv, buildDaemonPath, createIsolatedPaths, runRootlessBuildTest } from "./rootless-build-test.mjs";

function executable(path, source) {
  writeFileSync(path, source, { mode: 0o700 });
  return path;
}

async function waitUntil(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition de test non satisfaite avant le délai");
}

function fakeRuntime(scratch, { publishSocket = true, ignoreTerm = false, protectData = false, rootlessCleanup = true } = {}) {
  const bin = join(scratch, "bin");
  const mkdir = spawnSync("mkdir", ["-p", bin]);
  assert.equal(mkdir.status, 0);
  const passive = "#!/bin/sh\nexit 0\n";
  for (const name of ["slirp4netns", "fuse-overlayfs", "newuidmap", "newgidmap"]) {
    executable(join(bin, name), passive);
  }
  executable(join(bin, "docker"), [
    "#!/bin/sh",
    "set -eu",
    'if [ "${1-}" = "info" ]; then',
    '  socket="${DOCKER_HOST#unix://}"',
    '  runtime="${socket%/boby-docker/docker.sock}"',
    '  nonce="${runtime##*/}"',
    `  printf '"daemon-test-1234"|"/tmp/boby-rootless-build-%s-%s"|["name=rootless"]\\n' "$(id -u)" "$nonce"`,
    "fi",
    "exit 0",
  ].join("\n") + "\n");
  executable(join(bin, "rootlesskit"), rootlessCleanup
    ? '#!/bin/sh\nif [ "${1-}" = "--net=host" ]; then shift; exec "$@"; fi\nexit 0\n'
    : passive);
  const waitUntilKilled = ignoreTerm
    ? [
      `trap '' TERM INT`,
      `while :; do sleep 3600 || true; done`,
    ]
    : [
      "sleep 3600 & sleeper=$!",
      `trap 'kill "$sleeper" 2>/dev/null || true; exit 0' TERM INT`,
      `wait "$sleeper"`,
    ];
  const daemon = (publishSocket
    ? [
      "#!/bin/sh",
      "set -eu",
      'hosts=""',
      'data=""',
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--host" ]; then hosts="$hosts $2"; shift 2;',
      '  elif [ "$1" = "--data-root" ]; then data="$2"; shift 2;',
      '  else shift; fi',
      "done",
      'for host in $hosts; do',
      '  socket="${host#unix://}"',
      '  mkdir -p "${socket%/*}"',
      '  : >"$socket"',
      'done',
      ...(protectData ? [
        'if [ -n "$data" ]; then mkdir -p "$data/protected"; chmod 000 "$data/protected"; fi',
      ] : []),
      ...waitUntilKilled,
    ]
    : ["#!/bin/sh", ...waitUntilKilled]).join("\n") + "\n";
  return {
    bin,
    daemon: executable(join(bin, "dockerd-rootless.sh"), daemon),
    rootlesskit: join(bin, "rootlesskit"),
    docker: join(bin, "docker"),
  };
}

test("rootless build : valide les entrées avant tout lancement", async () => {
  assert.throws(() => createIsolatedPaths(0, "0123456789abcdef0123456789abcdef"), /uid utilisateur invalide/);
  assert.throws(() => createIsolatedPaths(1000, "bad"), /nonce invalide/);
  assert.throws(() => assertAllowedHost("tcp://127.0.0.1:2375", 1000), /non autorisé/);
  await assert.rejects(() => runRootlessBuildTest([]), /commande requise/);
});

test("rootless build : socket nonce-only et racines isolées", () => {
  const p = createIsolatedPaths(1000, "0123456789abcdef0123456789abcdef");
  assert.equal(p.socket, "/run/user/1000/boby-build-test/0123456789abcdef0123456789abcdef/docker.sock");
  assert.equal(p.data, "/tmp/boby-rootless-build-1000-0123456789abcdef0123456789abcdef");
  assert.equal(p.data.startsWith("/run/"), false);
  assert.notEqual(p.data, p.exec);
  assert.equal(p.pidfile, `${p.runtime}/docker.pid`);
  assert.ok(p.pidfile.startsWith(p.runtime));
  assert.equal(p.liveSocket, `${p.runtime}/boby-docker/docker.sock`);
  assert.equal(p.epochFile, `${p.runtime}/boby-docker/epoch.ready`);
  assertAllowedHost(`unix://${p.socket}`, 1000);
  assert.throws(() => assertAllowedHost("unix:///run/user/1000/docker.sock", 1000), /non autorisé/);
});

test("rootless build : l'absence d'UID système échoue fermé sur tous les appels par défaut", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "getuid");
  Object.defineProperty(process, "getuid", { configurable: true, value: undefined });
  try {
    assert.throws(() => createIsolatedPaths(), /uid utilisateur invalide/);
    const nonce = "99999999999999999999999999999999";
    assert.equal(
      assertAllowedHost(`unix:///run/user/0/boby-build-test/${nonce}/docker.sock`),
      `unix:///run/user/0/boby-build-test/${nonce}/docker.sock`,
    );
    await assert.rejects(() => runRootlessBuildTest(["/bin/true"]), /uid utilisateur invalide/);
  } finally {
    if (descriptor) Object.defineProperty(process, "getuid", descriptor);
    else delete process.getuid;
  }
});

test("rootless build : parent runtime absent est créé récursivement", () => {
  const source = readFileSync(new URL("./rootless-build-test.mjs", import.meta.url), "utf8");
  assert.match(source, /mkdirSync\(dirname\(paths\.runtime\), \{ recursive: true, mode: 0o700 \}\)/);
});

test("rootless build : enfant reçoit les deux frontières nonce-only sans secret hôte", () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const paths = createIsolatedPaths(undefined, nonce);
  const env = buildChildEnv({ PATH: "/bin", DOCKER_HOST: "unix:///run/user/1000/docker.sock", SECRET: "x" }, paths);
  assert.equal(env.BOBY_BUILD_DOCKER_HOST, `unix://${paths.socket}`);
  assert.equal(env.BOBY_SANDBOX_TEST_DOCKER_HOST, `unix://${paths.liveSocket}`);
  assert.equal(env.BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE, paths.epochFile);
  assert.equal(env.BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT, paths.data);
  assert.equal(env.DOCKER_HOST, undefined);
  assert.equal(env.SECRET, undefined);
  assert.throws(() => buildChildEnv({}, { ...paths, liveSocket: "/run/user/1000/docker.sock" }), /frontière live incohérente/);
});

test("rootless build : daemon PATH conserve les chemins et ajoute les sbin", () => {
  const path = buildDaemonPath("/custom/bin:/usr/bin");
  assert.match(path, /\/custom\/bin/);
  for (const required of ["/usr/local/sbin", "/usr/sbin", "/sbin"]) assert.match(path, new RegExp(required.replaceAll("/", "\\/")));
  const source = readFileSync(new URL("./rootless-build-test.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /daemonArgs[^\n]*--rootlesskit/);
});

test("rootless build : pidfile nonce-local, jamais global", () => {
  const source = readFileSync(new URL("./rootless-build-test.mjs", import.meta.url), "utf8");
  assert.match(source, /--pidfile\", paths\.pidfile/);
  assert.doesNotMatch(source, /\/run\/user\/\$\{uid\}\/docker\.pid/);
});

test("rootless build : cleanup garanti et aucun fallback socket/runtime", () => {
  const source = readFileSync(new URL("./rootless-build-test.mjs", import.meta.url), "utf8");
  assert.match(source, /process\.once\("SIGINT"/);
  assert.match(source, /process\.once\("SIGTERM"/);
  assert.match(source, /rootlesskitBin, \["--net=host", "\/bin\/rm", "-rf", "--", \.\.\.existing\]/);
  assert.match(source, /rmSync\(root, \{ recursive: true, force: true \}\)/);
  assert.match(source, /await terminateTree\(child\)/);
  assert.match(source, /await terminateTree\(daemon\)/);
  assert.match(source, /signalTree\(child, "SIGKILL"\)/);
  assert.match(source, /chmodSync\(root, 0o700\)/);
  assert.doesNotMatch(source, /while \(Date\.now\(\) < until\)/);
  assert.match(source, /await pause\(100\)/);
  assert.doesNotMatch(source, /DOCKER_HOST\s*\|\|/);
  assert.doesNotMatch(source, /\/run\/user\/1000\/docker\.sock/);
});

test("rootless build : force l'arrêt d'un daemon récalcitrant et supprime les sous-répertoires protégés", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-stubborn-"));
  const previousPath = process.env.PATH;
  const nonce = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  try {
    const fake = fakeRuntime(scratch, { ignoreTerm: true, protectData: true });
    process.env.PATH = `${fake.bin}:${previousPath ?? "/usr/bin:/bin"}`;
    const code = await runRootlessBuildTest(["/bin/true"], {
      nonce,
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    });
    assert.equal(code, 0);
    const paths = createIsolatedPaths(process.getuid(), nonce);
    assert.equal(existsSync(paths.data), false);
  } finally {
    process.env.PATH = previousPath;
    const runtime = createIsolatedPaths(process.getuid(), nonce).runtime;
    try { chmodSync(runtime, 0o700); } catch {}
    rmSync(runtime, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : retombe sur le nettoyage hôte si le helper rootless ne supprime rien", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-fallback-"));
  const previousPath = process.env.PATH;
  const nonce = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  try {
    const fake = fakeRuntime(scratch, { protectData: true, rootlessCleanup: false });
    process.env.PATH = `${fake.bin}:${previousPath ?? "/usr/bin:/bin"}`;
    assert.equal(await runRootlessBuildTest(["/bin/true"], {
      nonce,
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    }), 0);
    assert.equal(existsSync(createIsolatedPaths(process.getuid(), nonce).data), false);
  } finally {
    process.env.PATH = previousPath;
    rmSync(createIsolatedPaths(process.getuid(), nonce).runtime, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : stdio utilise des descripteurs synchrones et conserve les logs", () => {
  const source = readFileSync(new URL("./rootless-build-test.mjs", import.meta.url), "utf8");
  assert.match(source, /openSync\(join\(paths\.logs/);
  assert.match(source, /closeSync\(fd\)/);
  assert.match(source, /stdio: \[\"ignore\", stdoutFd, stderrFd\]/);
  assert.doesNotMatch(source, /rmSync\(paths\.runtime/);
});

test("rootless build : exécute l'enfant dans un daemon jetable puis nettoie les racines sensibles", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-unit-"));
  const previousPath = process.env.PATH;
  try {
    const fake = fakeRuntime(scratch);
    process.env.PATH = `${fake.bin}:${previousPath ?? "/usr/bin:/bin"}`;
    const output = join(scratch, "child-env.txt");
    const nonce = "11111111111111111111111111111111";
    const code = await runRootlessBuildTest([
      "/bin/sh", "-c",
      'test -f "$BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE"; printf "%s|%s|%s|%s|%s" "$BOBY_BUILD_DOCKER_HOST" "${DOCKER_HOST-unset}" "$BOBY_SANDBOX_TEST_DOCKER_HOST" "$BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE" "$BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT" >"$1"',
      "sh", output,
    ], {
      nonce,
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    });
    assert.equal(code, 0);
    const paths = createIsolatedPaths(process.getuid(), nonce);
    assert.equal(
      readFileSync(output, "utf8"),
      `unix://${paths.socket}|unset|unix://${paths.liveSocket}|${paths.epochFile}|${paths.data}`,
    );
    for (const path of [paths.socket, paths.liveSocket, paths.epochFile, paths.liveRuntime, paths.data, paths.exec, paths.rootlesskit]) {
      assert.equal(existsSync(path), false, `${path} doit être nettoyé`);
    }
    assert.equal(existsSync(paths.logs), true);
    assert.equal(existsSync(paths.artifacts), true);
  } finally {
    process.env.PATH = previousPath;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : propage code non nul, signal et erreur de spawn sans perdre le nettoyage", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-errors-"));
  const previousPath = process.env.PATH;
  try {
    const fake = fakeRuntime(scratch);
    process.env.PATH = `${fake.bin}:${previousPath ?? "/usr/bin:/bin"}`;
    const options = (nonce) => ({
      nonce,
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    });
    assert.equal(await runRootlessBuildTest(["/bin/sh", "-c", "exit 9"], options("22222222222222222222222222222222")), 9);
    assert.equal(await runRootlessBuildTest(["/bin/sh", "-c", "kill -TERM $$"], options("33333333333333333333333333333333")), 128);
    await assert.rejects(
      () => runRootlessBuildTest([join(scratch, "absent")], options("44444444444444444444444444444444")),
      /ENOENT/,
    );
    for (const nonce of [
      "22222222222222222222222222222222",
      "33333333333333333333333333333333",
      "44444444444444444444444444444444",
    ]) {
      assert.equal(existsSync(createIsolatedPaths(process.getuid(), nonce).socket), false);
    }
  } finally {
    process.env.PATH = previousPath;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : refuse un daemon muet et un prérequis absent", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-timeout-"));
  const previousPath = process.env.PATH;
  try {
    const fake = fakeRuntime(scratch, { publishSocket: false });
    process.env.PATH = `${fake.bin}:${previousPath ?? "/usr/bin:/bin"}`;
    await assert.rejects(() => runRootlessBuildTest(["/bin/true"], {
      nonce: "55555555555555555555555555555555",
      timeoutMs: 5,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    }), /daemon non prêt/);

    executable(join(scratch, "which"), "#!/bin/sh\nexit 1\n");
    process.env.PATH = scratch;
    await assert.rejects(
      () => runRootlessBuildTest(["/bin/true"], { nonce: "66666666666666666666666666666666" }),
      /prérequis absent \(dockerd-rootless\.sh\)/,
    );
  } finally {
    process.env.PATH = previousPath;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : exerce les valeurs par défaut sans quitter le périmètre jetable", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-defaults-"));
  const previousPath = process.env.PATH;
  const previousHome = process.env.HOME;
  try {
    const generated = createIsolatedPaths();
    assert.match(generated.nonce, /^[a-f0-9]{32}$/);
    assertAllowedHost(`unix://${generated.socket}`);

    const fake = fakeRuntime(scratch);
    process.env.PATH = `${fake.bin}:/usr/bin:/bin`;
    assert.equal(await runRootlessBuildTest(["/bin/true"], {
      nonce: "77777777777777777777777777777777",
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
    }), 0);

    delete process.env.PATH;
    delete process.env.HOME;
    assert.equal(await runRootlessBuildTest(["/bin/true"], {
      nonce: "88888888888888888888888888888888",
      timeoutMs: 1_000,
      rootlessBin: fake.daemon,
      rootlesskitBin: fake.rootlesskit,
      dockerBin: fake.docker,
    }), 0);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : le point d'entrée CLI échoue fermé sur une invocation invalide", () => {
  const script = new URL("./rootless-build-test.mjs", import.meta.url);
  const usage = spawnSync(process.execPath, [script.pathname], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage: rootless-build-test/);
  const env = { ...process.env };
  if (process.env.BOBY_ISTANBUL_CLI_ERROR_REPORT) {
    env.NODE_OPTIONS = "--import ./tests/server/istanbul-process-loader.mjs";
    env.BOBY_ISTANBUL_CHILD_REPORT = process.env.BOBY_ISTANBUL_CLI_ERROR_REPORT;
  }
  const empty = spawnSync(process.execPath, [script.pathname, "--"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env,
  });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /commande requise/);
});

test("rootless build : le point d'entrée CLI propage un succès puis nettoie son runtime exact", () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-cli-success-"));
  const output = join(scratch, "docker-host.txt");
  let runtime;
  try {
    const fake = fakeRuntime(scratch);
    const env = {
      ...process.env,
      PATH: `${fake.bin}:/usr/bin:/bin`,
    };
    if (process.env.BOBY_ISTANBUL_CLI_REPORT) {
      env.NODE_OPTIONS = "--import ./tests/server/istanbul-process-loader.mjs";
      env.BOBY_ISTANBUL_CHILD_REPORT = process.env.BOBY_ISTANBUL_CLI_REPORT;
    }
    const script = new URL("./rootless-build-test.mjs", import.meta.url);
    const result = spawnSync(process.execPath, [
      script.pathname,
      "--",
      "/bin/sh",
      "-c",
      'printf "%s" "$BOBY_BUILD_DOCKER_HOST" >"$1"',
      "sh",
      output,
    ], { cwd: process.cwd(), encoding: "utf8", env, timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const host = readFileSync(output, "utf8");
    assertAllowedHost(host);
    runtime = dirname(host.slice("unix://".length));
  } finally {
    if (runtime) rmSync(runtime, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("rootless build : SIGINT attend le cleanup puis sort avec le code Unix exact", { timeout: 10_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "boby-rootless-cli-signal-"));
  const marker = join(scratch, "child-ready");
  const nonce = "cccccccccccccccccccccccccccccccc";
  const paths = createIsolatedPaths(process.getuid(), nonce);
  try {
    const fake = fakeRuntime(scratch);
    const env = { ...process.env, PATH: `${fake.bin}:/usr/bin:/bin` };
    if (process.env.BOBY_ISTANBUL_CLI_SIGNAL_REPORT) {
      env.NODE_OPTIONS = "--import ./tests/server/istanbul-process-loader.mjs";
      env.BOBY_ISTANBUL_CHILD_REPORT = process.env.BOBY_ISTANBUL_CLI_SIGNAL_REPORT;
    }
    const script = new URL("./rootless-build-test.mjs", import.meta.url);
    const child = spawn(process.execPath, [
      script.pathname,
      "--",
      "/bin/sh",
      "-c",
      ': >"$1"; sleep 3600',
      "sh",
      marker,
    ], { cwd: process.cwd(), env, stdio: "ignore" });
    await waitUntil(() => existsSync(marker));
    const exited = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    child.kill("SIGINT");
    const outcome = await exited;
    assert.deepEqual(outcome, { code: 130, signal: null });
    for (const path of [paths.socket, paths.data, paths.exec, paths.rootlesskit]) {
      assert.equal(existsSync(path), false, `${path} doit être nettoyé avant exit`);
    }
  } finally {
    rmSync(paths.runtime, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});
