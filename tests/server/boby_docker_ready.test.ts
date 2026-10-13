// Contrats des helpers installés : fixtures temporaires, aucune commande systemd/Docker réelle.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { libexecCoverageEnv } from "./libexec-coverage.ts";

const HELPER = resolve(process.cwd(), "deploy/libexec/boby-docker-ready.mjs");
const DOCKER_ID = "d".repeat(32);
const ENGINE_ID = "boby-docker-engine-fixture-0001";
const BOOT_ID = randomUUID();
const scratch: string[] = [];

after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "boby-docker-ready-"));
  scratch.push(root);
  chmodSync(root, 0o755);
  const epoch = join(root, "epoch.ready");
  const socket = join(root, "docker.sock");
  const dataRoot = join(root, "data");
  const boot = join(root, "boot-id");
  const log = join(root, "systemctl.log");
  const systemctl = join(root, "systemctl.mjs");
  const propertiesFile = join(root, "systemd-properties.json");
  const fragment = join(root, "fixture-docker.service");
  const fragmentAlias = join(root, "fixture-docker-alias.service");
  const docker = join(root, "docker.mjs");
  const procNetUnix = join(root, "proc-net-unix");
  const procRoot = join(root, "proc");
  const rootlesskit = join(root, "rootlesskit");
  const cgroupRoot = join(root, "cgroup");
  const controlGroup = "/boby-docker.slice/fixture-docker.service";
  const kernelIno = "987654";
  writeFileSync(epoch, `${JSON.stringify({
    version: 1,
    invocation_id: DOCKER_ID,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(`unix://${socket}`).digest("hex"),
  })}\n`, { mode: 0o640 });
  const epochOwner = lstatSync(epoch);
  writeFileSync(boot, `${BOOT_ID}\n`, { mode: 0o600 });
  writeFileSync(fragment, "[Service]\nExecStart=/fixture/dockerd\n", { mode: 0o644 });
  symlinkSync(fragment, fragmentAlias);
  writeFileSync(rootlesskit, "fixture rootlesskit\n", { mode: 0o700 });
  mkdirSync(join(cgroupRoot, controlGroup), { recursive: true });
  writeFileSync(join(cgroupRoot, controlGroup, "cgroup.procs"), "4242\n");
  writeFileSync(join(cgroupRoot, controlGroup, "cgroup.threads"), "4242\n");
  mkdirSync(join(procRoot, "4242", "task", "4242", "fd"), { recursive: true });
  symlinkSync(`socket:[${kernelIno}]`, join(procRoot, "4242", "task", "4242", "fd", "7"));
  symlinkSync(rootlesskit, join(procRoot, "4242", "exe"));
  mkdirSync(join(procRoot, "4242", "attr"));
  const mainStatus = [
    "Name:\trootlesskit",
    "TracerPid:\t0",
    `Uid:\t${epochOwner.uid}\t${epochOwner.uid}\t${epochOwner.uid}\t${epochOwner.uid}`,
    `Gid:\t${epochOwner.gid}\t${epochOwner.gid}\t${epochOwner.gid}\t${epochOwner.gid}`,
    "CapInh:\t0000000000000000",
    "CapPrm:\t0000000000000000",
    "CapEff:\t0000000000000000",
    "CapAmb:\t0000000000000000",
    "NoNewPrivs:\t0",
    "Seccomp:\t0",
    "Seccomp_filters:\t0",
    "",
  ].join("\n");
  const mainStatusPath = join(procRoot, "4242", "status");
  const mainStatPath = join(procRoot, "4242", "stat");
  writeFileSync(mainStatusPath, mainStatus);
  const mainStat = `4242 (rootlesskit) ${["S", ...Array(18).fill("0"), "123456"].join(" ")}\n`;
  writeFileSync(mainStatPath, mainStat);
  writeFileSync(join(procRoot, "4242", "attr", "current"), `${rootlesskit} (unconfined)\n`);
  writeFileSync(join(procRoot, "4242", "cgroup"), `0::${controlGroup}\n`);
  writeFileSync(procNetUnix, [
    "Num       RefCount Protocol Flags    Type St Inode Path",
    `0000000000000000: 00000002 00000000 00010000 0001 01 ${kernelIno} ${socket}`,
    "",
  ].join("\n"));
  writeFileSync(docker, [
    `#!${process.execPath}`,
    `process.stdout.write(${JSON.stringify(`${JSON.stringify(ENGINE_ID)}|${JSON.stringify(dataRoot)}|${JSON.stringify(["name=rootless"])}\n`)});`,
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(docker, 0o700);
  const environment = [
    "HOME=/var/lib/boby-docker-home",
    "XDG_RUNTIME_DIR=/run/user/2001",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
    "PATH=/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    `DOCKER_HOST=unix://${socket}`,
    `BOBY_DOCKER_SOCKET_PATH=${socket}`,
    `BOBY_DOCKER_DATA_ROOT=${dataRoot}`,
    `BOBY_DOCKER_EPOCH_FILE=${epoch}`,
    "BOBY_DOCKER_BIN=/usr/local/libexec/boby-docker/docker",
    "BOBY_DOCKER_PUBLISH_RETRY_MS=30000",
    "BOBY_DOCKER_ENFORCE_SOCKET=1",
    "DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR=/run/user/2001/boby-docker-private/rootlesskit",
  ];
  const properties = {
    InvocationID: DOCKER_ID,
    ActiveState: "active",
    SubState: "running",
    MainPID: "4242",
    ControlGroup: controlGroup,
    FragmentPath: fragmentAlias,
    DropInPaths: "",
    NeedDaemonReload: "no",
    User: "",
    Group: "",
    Slice: "boby-docker.slice",
    Type: "notify",
    NotifyAccess: "all",
    ExecStart: "{ path=/usr/local/libexec/boby-docker/dockerd-rootless.sh ; argv[]=/usr/local/libexec/boby-docker/dockerd-rootless.sh --config-file=/etc/boby/boby-docker-daemon.json ; ignore_errors=no ; start_time=[fixture] ; stop_time=[n/a] ; pid=4242 ; code=(null) ; status=0/0 }",
    ExecStartPost: "{ path=/usr/bin/node ; argv[]=/usr/bin/node /usr/local/libexec/boby/publish-docker-epoch.mjs ; ignore_errors=no ; start_time=[fixture] ; stop_time=[fixture] ; pid=4243 ; code=exited ; status=0 }",
    Environment: environment.join(" "),
    NoNewPrivileges: "no",
    PrivateUsers: "no",
    RestrictSUIDSGID: "no",
    ProtectSystem: "no",
    ProtectHome: "no",
    PrivateTmp: "no",
    Delegate: "yes",
    KillMode: "control-group",
    UMask: "0027",
    LimitCORE: "0",
    LimitNPROC: "infinity",
    TasksMax: "infinity",
    RuntimeDirectoryPreserve: "no",
    ReadWritePaths: "",
    InaccessiblePaths: "",
    LockPersonality: "no",
    SystemCallFilter: "~",
    SystemCallLog: "~",
    SystemCallArchitectures: "",
    RestrictNamespaces: "no",
    RestrictAddressFamilies: "~",
    RestrictRealtime: "no",
    MemoryDenyWriteExecute: "no",
    PrivateDevices: "no",
    ProtectClock: "no",
    ProtectHostname: "no",
    ProtectKernelTunables: "no",
    ProtectKernelModules: "no",
    ProtectKernelLogs: "no",
  };
  writeFileSync(propertiesFile, `${JSON.stringify(properties)}\n`);
  writeFileSync(systemctl, [
    `#!${process.execPath}`,
    'import { appendFileSync, readFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
    'if (process.argv[2] === "start") process.exit(0);',
    'if (process.argv[2] !== "show") process.exit(90);',
    `const properties = JSON.parse(readFileSync(${JSON.stringify(propertiesFile)}, "utf8"));`,
    'for (const [key, value] of Object.entries(properties)) process.stdout.write(`${key}=${value}\\n`);',
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(systemctl, 0o700);
  const server = createServer();
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(socket, done);
  });
  chmodSync(socket, 0o660);
  const rootStat = lstatSync(root);
  const epochStat = epochOwner;
  const env = libexecCoverageEnv({
    PATH: process.env.PATH,
      ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
    BOBY_DOCKER_READY_TEST: "1",
    BOBY_DOCKER_READY_ROOT: root,
    BOBY_DOCKER_READY_UNIT: "fixture-docker.service",
    BOBY_DOCKER_READY_SYSTEMCTL_BIN: systemctl,
    BOBY_DOCKER_READY_EPOCH_FILE: epoch,
    BOBY_DOCKER_READY_SOCKET_FILE: socket,
    BOBY_DOCKER_READY_DATA_ROOT: dataRoot,
    BOBY_DOCKER_READY_BOOT_ID_FILE: boot,
    BOBY_DOCKER_READY_FRAGMENT_PATH: fragment,
    BOBY_DOCKER_READY_RUNTIME_UID: String(epochStat.uid),
    BOBY_DOCKER_READY_RUNTIME_GID: String(epochStat.gid),
    BOBY_DOCKER_READY_APP_UID: String(typeof process.getuid === "function" ? process.getuid() : 0),
    BOBY_DOCKER_READY_DOCKER_BIN: docker,
    BOBY_DOCKER_READY_PROC_NET_UNIX: procNetUnix,
    BOBY_DOCKER_READY_PROC_ROOT: procRoot,
    BOBY_DOCKER_READY_ROOTLESSKIT_BIN: rootlesskit,
    BOBY_DOCKER_READY_TIMEOUT_MS: "1000",
    BOBY_DOCKER_READY_CGROUP_ROOT: cgroupRoot,
    BOBY_DOCKER_READY_CONTROL_UID: String(rootStat.uid),
    BOBY_DOCKER_READY_CONTROL_GID: String(rootStat.gid),
  });
  return {
    root, epoch, socket, log, env, server, propertiesFile, properties,
    cgroupProcs: join(cgroupRoot, controlGroup, "cgroup.procs"), mainStatusPath, mainStatus,
    cgroupThreads: join(cgroupRoot, controlGroup, "cgroup.threads"),
    listenerFd: join(procRoot, "4242", "task", "4242", "fd", "7"), procNetUnix, kernelIno,
    docker, mainStatPath, mainStat, procRoot, dataRoot,
  };
}

test("root démarre puis scelle l'InvocationID, l'epoch et l'inode de socket", async () => {
  const value = await fixture();
  delete value.env.PATH;
  try {
    const started = spawnSync(process.execPath, [HELPER, "start"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(started.status, 0, started.stderr);
    const attestation = JSON.parse(readFileSync(join(value.root, "attestation.json"), "utf8"));
    assert.equal(attestation.version, 4);
    assert.equal(attestation.docker_invocation_id, DOCKER_ID);
    assert.equal(attestation.published_epoch_id, DOCKER_ID);
    assert.equal(attestation.listener_pid, "4242");
    assert.equal(attestation.main_start_time, "123456");
    assert.equal(attestation.listener_start_time, "123456");
    assert.equal(attestation.socket_kernel_ino, "987654");
    assert.match(attestation.effective_configuration_sha256, /^[a-f0-9]{64}$/);
    assert.match(attestation.runtime_identity_sha256, /^[a-f0-9]{64}$/);
    assert.match(attestation.rootlesskit_executable, /rootlesskit$/);
    const verified = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(verified.status, 0, verified.stderr);
    const local = spawnSync(process.execPath, [HELPER, "verify-local"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(local.status, 0, local.stderr);
    const calls = readFileSync(value.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["start", "show", "show", "show", "show"],
    );
  } finally {
    await new Promise<void>((done) => value.server.close(() => done()));
  }
});

test("verify refuse une configuration effective relâchée ou un écouteur hors cgroup", async () => {
  const value = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);

    writeFileSync(value.propertiesFile, `${JSON.stringify({
      ...value.properties,
      NoNewPrivileges: "yes",
    })}\n`);
    const relaxed = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(relaxed.status, 1);
    assert.match(relaxed.stderr, /docker_effective_configuration_invalid/);

    writeFileSync(value.propertiesFile, `${JSON.stringify(value.properties)}\n`);
    writeFileSync(value.mainStatusPath, value.mainStatus.replace("NoNewPrivs:\t0", "NoNewPrivs:\t1"));
    const runtimeRelaxed = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(runtimeRelaxed.status, 1);
    assert.match(runtimeRelaxed.stderr, /docker_main_status_invalid/);

    writeFileSync(value.mainStatusPath, value.mainStatus);
    rmSync(value.listenerFd);
    const detached = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(detached.status, 1);
    assert.match(detached.stderr, /socket_listener_unowned/);

    mkdirSync(join(value.procRoot, "9999", "task", "9999", "fd"), { recursive: true });
    symlinkSync(
      `socket:[${value.kernelIno}]`,
      join(value.procRoot, "9999", "task", "9999", "fd", "9"),
    );
    writeFileSync(
      join(value.procRoot, "9999", "stat"),
      `9999 (outside) ${["S", ...Array(18).fill("0"), "654321"].join(" ")}\n`,
    );
    const runtimeUid = value.env.BOBY_DOCKER_READY_RUNTIME_UID;
    writeFileSync(
      join(value.procRoot, "9999", "status"),
      `Name:\toutside\nUid:\t${runtimeUid}\t${runtimeUid}\t${runtimeUid}\t${runtimeUid}\n`,
    );
    const outside = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(outside.status, 1);
    assert.match(outside.stderr, /socket_listener_outside_docker_cgroup/);

    symlinkSync(`socket:[${value.kernelIno}]`, value.listenerFd);
    writeFileSync(value.cgroupProcs, "4242\n9999\n");
    writeFileSync(value.cgroupThreads, "4242\n9999\n");
    const duplicated = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(duplicated.status, 1);
    assert.match(duplicated.stderr, /socket_listener_ownership_ambiguous/);
  } finally {
    await new Promise<void>((done) => value.server.close(() => done()));
  }
});

test("verify distingue l'écouteur des connexions acceptées portant le même chemin", async () => {
  const value = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);

    writeFileSync(value.procNetUnix, [
      "Num       RefCount Protocol Flags    Type St Inode Path",
      `0000000000000001: 00000003 00000000 00000000 0001 03 987655 ${value.socket}`,
      `0000000000000002: 00000003 00000000 00010000 0001 03 987656 ${value.socket}`,
      `0000000000000003: 00000002 00000000 00000000 0001 01 987657 ${value.socket}`,
      `0000000000000004: 00000002 00000000 00010000 0002 01 987658 ${value.socket}`,
      `0000000000000005: 00000003 00000000 00000000 0001 03 987659 ${value.socket}`,
      `0000000000000000: 00000002 00000000 00010000 0001 01 ${value.kernelIno} ${value.socket}`,
      "",
    ].join("\n"));
    const connected = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(connected.status, 0, connected.stderr);

    mkdirSync(join(value.procRoot, "4242", "task", "4243", "fd"), { recursive: true });
    symlinkSync(
      `socket:[${value.kernelIno}]`,
      join(value.procRoot, "4242", "task", "4243", "fd", "8"),
    );
    writeFileSync(value.cgroupThreads, "4242\n4243\n");
    rmSync(value.listenerFd);
    const detachedThreadTable = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(detachedThreadTable.status, 0, detachedThreadTable.stderr);

    appendFileSync(
      value.procNetUnix,
      `0000000000000006: 00000002 00000000 00010000 0001 01 987660 ${value.socket}\n`,
    );
    const ambiguous = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(ambiguous.status, 1);
    assert.match(ambiguous.stderr, /socket_listener_ambiguous/);

    writeFileSync(value.procNetUnix, [
      "Num       RefCount Protocol Flags    Type St Inode Path",
      `0000000000000003: 00000003 00000000 00000000 0001 03 ${value.kernelIno} ${value.socket}`,
      "",
    ].join("\n"));
    const noListener = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(noListener.status, 1);
    assert.match(noListener.stderr, /socket_not_listening/);
  } finally {
    await new Promise<void>((done) => value.server.close(() => done()));
  }
});

test("verify refuse une fermeture FD ou une réutilisation PID pendant le smoke", async () => {
  const closed = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: closed.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);
    writeFileSync(closed.docker, [
      `#!${process.execPath}`,
      'import { rmSync } from "node:fs";',
      `rmSync(${JSON.stringify(closed.listenerFd)});`,
      `process.stdout.write(${JSON.stringify(`${JSON.stringify(ENGINE_ID)}|${JSON.stringify(closed.dataRoot)}|${JSON.stringify(["name=rootless"])}\n`)});`,
      "",
    ].join("\n"), { mode: 0o700 });
    const fdClosed = spawnSync(process.execPath, [HELPER, "verify"], {
      env: closed.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(fdClosed.status, 1);
    assert.match(fdClosed.stderr, /socket_listener_unowned/);
  } finally {
    await new Promise<void>((done) => closed.server.close(() => done()));
  }

  const reused = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: reused.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);
    const changedStat = `4242 (rootlesskit) ${["S", ...Array(18).fill("0"), "654321"].join(" ")}\n`;
    writeFileSync(reused.docker, [
      `#!${process.execPath}`,
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(reused.mainStatPath)}, ${JSON.stringify(changedStat)});`,
      `process.stdout.write(${JSON.stringify(`${JSON.stringify(ENGINE_ID)}|${JSON.stringify(reused.dataRoot)}|${JSON.stringify(["name=rootless"])}\n`)});`,
      "",
    ].join("\n"), { mode: 0o700 });
    const pidReused = spawnSync(process.execPath, [HELPER, "verify"], {
      env: reused.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(pidReused.status, 1);
    assert.match(pidReused.stderr, /docker_runtime_changed_during_attestation/);
  } finally {
    await new Promise<void>((done) => reused.server.close(() => done()));
  }

  const rotated = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: rotated.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);
    writeFileSync(rotated.docker, [
      `#!${process.execPath}`,
      'import { rmSync, writeFileSync } from "node:fs";',
      `rmSync(${JSON.stringify(rotated.socket)});`,
      `writeFileSync(${JSON.stringify(rotated.socket)}, "substituted\\n");`,
      `process.stdout.write(${JSON.stringify(`${JSON.stringify(ENGINE_ID)}|${JSON.stringify(rotated.dataRoot)}|${JSON.stringify(["name=rootless"])}\n`)});`,
      "",
    ].join("\n"), { mode: 0o700 });
    const socketRotated = spawnSync(process.execPath, [HELPER, "verify"], {
      env: rotated.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(socketRotated.status, 1);
    assert.match(socketRotated.stderr, /socket_policy_invalid/);
  } finally {
    await new Promise<void>((done) => rotated.server.close(() => done()));
  }
});

test("verify refuse un epoch tourné et une attestation substituée", async () => {
  const value = await fixture();
  try {
    assert.equal(spawnSync(process.execPath, [HELPER, "start"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    }).status, 0);
    writeFileSync(
      value.epoch,
      `${JSON.stringify({
        version: 1,
        invocation_id: "c".repeat(32),
        engine_id: ENGINE_ID,
        docker_root_dir: join(value.root, "data"),
        endpoint_sha256: createHash("sha256")
          .update(`unix://${value.socket}`).digest("hex"),
      })}\n`,
      { mode: 0o640 },
    );
    const drift = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /attestation_runtime_drift|docker_epoch_mismatch/);

    const attestation = join(value.root, "attestation.json");
    const target = join(value.root, "attestation-target.json");
    rmSync(attestation);
    writeFileSync(target, "{}\n", { mode: 0o644 });
    symlinkSync(target, attestation);
    const substituted = spawnSync(process.execPath, [HELPER, "verify"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(substituted.status, 1);
    assert.match(substituted.stderr, /attestation_unreadable|attestation_policy_invalid/);
  } finally {
    await new Promise<void>((done) => value.server.close(() => done()));
  }
});

function invokeReady(value: Awaited<ReturnType<typeof fixture>>, operation = "verify", extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [HELPER, operation], {
    env: { ...value.env, ...extra }, encoding: "utf8", timeout: 5_000,
  });
}

test("les courses d'observation distinguent processus disparu et ownership non démontrable", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const attestationPath = join(value.root, "attestation.json");
    const attestation = readFileSync(attestationPath);
    const ghost = join(value.procRoot, "5555");
    mkdirSync(join(ghost, "task", "5555", "fd"), { recursive: true });
    writeFileSync(join(ghost, "status"), value.mainStatus);
    symlinkSync("socket:[unrelated]", join(ghost, "task", "5555", "fd", "9"));
    const cases: Record<string, string | null> = {
      "fragment-open": "unit_fragment_unreadable", "proc-read": "process_fd_inventory_unreadable",
      "fd-read": "process_fd_inventory_unreadable", "fd-link": "process_fd_inventory_unreadable",
      "listener-drift": "socket_listener_changed_during_attestation",
      "status-vanished": null, "task-vanished": null, "fd-vanished": null, "link-vanished": null,
    };
    for (const [scenario, reason] of Object.entries(cases)) {
      const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", HELPER, "verify"], {
        env: { ...value.env, NODE_NO_WARNINGS: "1", BOBY_READY_OBSERVATION_FAULT: scenario,
          NODE_OPTIONS: `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./ready-observation-fault-loader.mjs", import.meta.url).href}` },
        encoding: "utf8", timeout: 5_000,
      });
      assert.equal(result.status, reason === null ? 0 : 1, result.stderr);
      if (reason !== null) assert.equal(JSON.parse(result.stderr).reason, reason);
      else assert.equal(JSON.parse(result.stdout).result, DOCKER_ID);
      assert.deepEqual(readFileSync(attestationPath), attestation, "aucune réécriture de la preuve existante");
      const calls = readFileSync(join(value.root, "observation-faults.jsonl"), "utf8").trim().split("\n");
      assert.ok(calls.some((line) => JSON.parse(line).scenario === scenario), scenario);
    }
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("un échec de démarrage conserve un diagnostic borné et aucune attestation", async () => {
  const value = await fixture();
  try {
    writeFileSync(value.env.BOBY_DOCKER_READY_SYSTEMCTL_BIN,
      `#!${process.execPath}\nprocess.stderr.write("failure\\n\\tprivate fixture detail"); process.exit(72);\n`);
    const result = invokeReady(value, "start");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stderr).diagnostic, {
      status: 72, signal: null, error_code: null, stderr: "failure private fixture detail",
    });
    assert.equal(JSON.parse(result.stderr).reason, "docker_start_failed");
    assert.equal(existsSync(join(value.root, "attestation.json")), false);
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("la borne readiness arrête les tentatives sans publier d'attestation", async () => {
  for (const diagnostic of [false, true]) {
    const value = await fixture();
    try {
      if (diagnostic) writeFileSync(value.mainStatusPath, value.mainStatus.replace("NoNewPrivs:\t0", "NoNewPrivs:\t1"));
      else writeFileSync(value.propertiesFile, JSON.stringify({ ...value.properties, ActiveState: "failed" }));
      const result = invokeReady(value, "start", { BOBY_DOCKER_READY_TIMEOUT_MS: "100" });
      assert.equal(result.status, 1);
      const failure = JSON.parse(result.stderr);
      assert.equal(failure.reason, "docker_readiness_timeout");
      assert.equal(failure.diagnostic.last_reason, diagnostic ? "docker_main_status_invalid" : "docker_unit_identity_invalid");
      assert.equal(Object.hasOwn(failure.diagnostic, "last_diagnostic"), diagnostic);
      assert.equal(existsSync(join(value.root, "attestation.json")), false);
    } finally { await new Promise<void>((done) => value.server.close(() => done())); }
  }
});

test("les attestations au schéma altéré sont refusées avant de consulter Docker", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const path = join(value.root, "attestation.json");
    const original = JSON.parse(readFileSync(path, "utf8"));
    const log = readFileSync(value.log, "utf8");
    for (const [key, invalid] of Object.entries({
      engine_id: null, main_pid: null, main_start_time: null, listener_pid: null,
      listener_start_time: null, control_group: null, effective_configuration_sha256: null,
      unit_fragment_sha256: null, runtime_identity_sha256: null, attested_at: "invalid",
    })) {
      const body = JSON.stringify({ ...original, [key]: invalid }) + "\n";
      writeFileSync(path, body);
      const result = invokeReady(value);
      assert.equal(result.status, 1, key);
      assert.equal(JSON.parse(result.stderr).reason, "attestation_schema_invalid", key);
      assert.equal(readFileSync(value.log, "utf8"), log, "pas de consultation avant validation du reçu");
      assert.equal(readFileSync(path, "utf8"), body, "preuve refusée conservée");
    }
    writeFileSync(path, JSON.stringify(original) + "\n");
    chmodSync(path, 0o600);
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "attestation_policy_invalid");
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("epoch invalide, unité substituée ou configuration divergente invalident readiness", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const attestation = readFileSync(join(value.root, "attestation.json"));
    const epoch = readFileSync(value.epoch, "utf8");
    for (const [key, invalid] of Object.entries({ version: 2, invocation_id: null, engine_id: null, endpoint_sha256: "invalid" })) {
      writeFileSync(value.epoch, JSON.stringify({ ...JSON.parse(epoch), [key]: invalid }) + "\n");
      const result = invokeReady(value);
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stderr).reason, "epoch_schema_invalid", key);
    }
    writeFileSync(value.epoch, "null\n");
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "epoch_schema_invalid");
    writeFileSync(value.epoch, "invalid-json\n");
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "epoch_unreadable");
    writeFileSync(value.epoch, epoch);
    chmodSync(value.epoch, 0o600);
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "epoch_policy_invalid");
    chmodSync(value.epoch, 0o640);
    for (const [key, invalid, expected] of [
      ["FragmentPath", join(value.root, "missing-unit"), "docker_unit_identity_invalid"],
      ["DropInPaths", "/fixture/unapproved.conf", "docker_unit_identity_invalid"],
      ["ExecStartPost", "", "docker_effective_configuration_invalid"],
    ]) {
      writeFileSync(value.propertiesFile, JSON.stringify({ ...value.properties, [key]: invalid }));
      assert.equal(JSON.parse(invokeReady(value).stderr).reason, expected, key);
    }
    writeFileSync(value.propertiesFile, JSON.stringify(value.properties));
    chmodSync(value.env.BOBY_DOCKER_READY_FRAGMENT_PATH, 0o600);
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "unit_fragment_policy_invalid");
    chmodSync(value.env.BOBY_DOCKER_READY_FRAGMENT_PATH, 0o644);
    assert.equal(invokeReady(value).status, 0);
    assert.deepEqual(readFileSync(join(value.root, "attestation.json")), attestation);
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("un inventaire processus illisible ou incohérent ne prouve jamais l'ownership", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const exe = join(value.procRoot, "4242", "exe");
    rmSync(exe);
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_main_executable_invalid");
    symlinkSync(value.env.BOBY_DOCKER_READY_ROOTLESSKIT_BIN, exe);
    const attr = join(value.procRoot, "4242", "attr", "current");
    const oldAttr = readFileSync(attr);
    writeFileSync(attr, "unexpected (enforce)\n");
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_main_apparmor_invalid");
    writeFileSync(attr, oldAttr);
    for (const bad of ["4242 (rootlesskit) S\n", `4242 (rootlesskit) ${["S", ...Array(19).fill("0")].join(" ")}\n`]) {
      writeFileSync(value.mainStatPath, bad);
      assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_process_stat_invalid");
    }
    writeFileSync(value.mainStatPath, value.mainStat);
    writeFileSync(value.cgroupProcs, "invalid\n");
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_cgroup_invalid");
    writeFileSync(value.cgroupProcs, "\n");
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_cgroup_invalid");
    writeFileSync(value.cgroupProcs, "4242\n");
    const cgroupChild = join(value.env.BOBY_DOCKER_READY_CGROUP_ROOT, value.properties.ControlGroup, "child");
    mkdirSync(cgroupChild);
    writeFileSync(join(cgroupChild, "cgroup.procs"), "\n");
    writeFileSync(join(cgroupChild, "cgroup.threads"), "\n");
    assert.equal(invokeReady(value).status, 0, "un sous-cgroup vide ne crée pas de faux processus");
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("le client Docker doit confirmer exactement le moteur rootless attesté", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    for (const [output, reason] of [
      ["bad|json|value", "docker_client_output_invalid"],
      [`null|${JSON.stringify(value.dataRoot)}|[]`, "docker_client_identity_invalid"],
      [`${JSON.stringify(ENGINE_ID)}|${JSON.stringify(value.dataRoot)}|[]`, "docker_client_identity_invalid"],
      [`"other-fixture-engine"|${JSON.stringify(value.dataRoot)}|["name=rootless"]`, "docker_client_epoch_mismatch"],
    ]) {
      writeFileSync(value.docker, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(output)});\n`);
      assert.equal(JSON.parse(invokeReady(value).stderr).reason, reason);
    }
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("les valeurs de contrôle par défaut gardent l'ownership et les bornes de readiness", async () => {
  const value = await fixture();
  try {
    for (const timeout of ["99", "60001", "invalid", "100.5"]) {
      const invalid = invokeReady(value, "start", { BOBY_DOCKER_READY_TIMEOUT_MS: timeout });
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /readiness_timeout_invalid/);
      assert.equal(existsSync(value.log), false, "aucune commande avec borne invalide");
      assert.equal(existsSync(join(value.root, "attestation.json")), false);
    }
    const valid = invokeReady(value, "start", {
      BOBY_DOCKER_READY_CONTROL_UID: undefined, BOBY_DOCKER_READY_CONTROL_GID: undefined,
      PATH: undefined, HOME: value.root,
    });
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(JSON.parse(readFileSync(join(value.root, "attestation.json"), "utf8")).client_verified_as,
      `uid:${process.getuid!()}`);
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("le manager refuse propriétés dupliquées, inconnues ou environnement vide", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const binary = value.env.BOBY_DOCKER_READY_SYSTEMCTL_BIN;
    const source = readFileSync(binary, "utf8");
    const attestation = readFileSync(join(value.root, "attestation.json"));
    for (const extra of ["InvocationID=duplicate", "UnexpectedProperty=invalid"]) {
      writeFileSync(binary, `${source}\nprocess.stdout.write(${JSON.stringify(extra + "\n")});\n`);
      assert.equal(JSON.parse(invokeReady(value).stderr).reason, "systemd_output_invalid");
    }
    writeFileSync(binary, source);
    writeFileSync(value.propertiesFile, JSON.stringify({ ...value.properties, Environment: "" }));
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_effective_configuration_invalid");
    assert.deepEqual(readFileSync(join(value.root, "attestation.json")), attestation);
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("une attestation structurellement valide mais périmée échoue en vérification complète et locale", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const path = join(value.root, "attestation.json");
    const original = readFileSync(path, "utf8");
    const attestation = JSON.parse(original);
    for (const operation of ["verify", "verify-local"]) {
      const body = JSON.stringify({ ...attestation, socket_ino: "0" }) + "\n";
      writeFileSync(path, body);
      const result = invokeReady(value, operation);
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stderr).reason, "attestation_runtime_drift");
      assert.equal(readFileSync(path, "utf8"), body, "ancienne preuve refusée conservée");
      writeFileSync(path, original);
      assert.equal(invokeReady(value, operation).status, 0);
    }
    const clientSource = readFileSync(value.docker, "utf8");
    writeFileSync(value.docker, clientSource + `\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(value.propertiesFile)}, ${JSON.stringify(JSON.stringify({ ...value.properties, MainPID: "4343" }))});\n`);
    const drift = invokeReady(value);
    assert.equal(drift.status, 1);
    assert.equal(JSON.parse(drift.stderr).reason, "docker_unit_changed_during_attestation");
    assert.equal(readFileSync(path, "utf8"), original);
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});

test("un inventaire /proc inaccessible échoue, les processus disparus sans écouteur sont ignorés", async () => {
  const value = await fixture();
  try {
    assert.equal(invokeReady(value, "start").status, 0);
    const ghost = join(value.procRoot, "4343");
    mkdirSync(ghost);
    assert.equal(invokeReady(value).status, 0, "un processus disparu n'est pas un second propriétaire");
    writeFileSync(join(ghost, "status"), value.mainStatus);
    assert.equal(invokeReady(value).status, 0, "les tâches d'un processus disparu sont absentes");
    mkdirSync(join(ghost, "task", "4343"), { recursive: true });
    assert.equal(invokeReady(value).status, 0, "la disparition des descripteurs n'ajoute pas un écouteur");
    for (const [path, reason] of [
      [join(ghost, "status"), "process_identity_inventory_unreadable"],
      [join(ghost, "task"), "process_fd_inventory_unreadable"],
    ]) {
      const retained = `${path}.preserved`;
      renameSync(path, retained);
      writeFileSync(path, "inaccessible directory fixture\n");
      if (path.endsWith("status")) {
        rmSync(path);
        mkdirSync(path);
      }
      const result = invokeReady(value);
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stderr).reason, reason);
      rmSync(path, { recursive: true });
      renameSync(retained, path);
    }
    const cgroup = join(value.env.BOBY_DOCKER_READY_CGROUP_ROOT, value.properties.ControlGroup);
    renameSync(cgroup, `${cgroup}.preserved`);
    assert.equal(JSON.parse(invokeReady(value).stderr).reason, "docker_cgroup_unreadable");
  } finally { await new Promise<void>((done) => value.server.close(() => done())); }
});
