// Contrats des helpers installés : fixtures temporaires, aucune commande systemd/Docker réelle.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { libexecCoverageEnv } from "./libexec-coverage.ts";

const HELPER = resolve(process.cwd(), "deploy/libexec/boby-docker-monitor-failure.mjs");
const MONITOR_ID = "a".repeat(32);
const OBSERVER_ID = "b".repeat(32);
const DOCKER_ID = "c".repeat(32);
const BOBY_ID = "d".repeat(32);
const BOOT_ID = "11111111-2222-4333-8444-555555555555";

function fixture(options: { monitorInvocation?: string; failDockerQuery?: boolean; dockerOutput?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "boby-monitor-failure-"));
  const receipts = join(root, "receipts");
  const boot = join(root, "boot-id");
  const epoch = join(root, "epoch.ready");
  const attestation = join(root, "attestation.json");
  const systemctl = join(root, "systemctl.mjs");
  writeFileSync(boot, `${BOOT_ID}\n`);
  writeFileSync(epoch, `${JSON.stringify({ version: 1, invocation_id: DOCKER_ID })}\n`, { mode: 0o640 });
  chmodSync(epoch, 0o640);
  writeFileSync(attestation, `${JSON.stringify({
    version: 4,
    docker_invocation_id: DOCKER_ID,
  })}\n`, { mode: 0o644 });
  chmodSync(attestation, 0o644);
  writeFileSync(systemctl, [
    `#!${process.execPath}`,
    "const unit = process.argv[3];",
    `if (${options.failDockerQuery === true} && unit === "fixture-docker.service") process.exit(72);`,
    `if (${options.dockerOutput !== undefined} && unit === "fixture-docker.service") { process.stdout.write(${JSON.stringify(options.dockerOutput ?? "")}); process.exit(0); }`,
    `const values = unit === "boby-docker-monitor.service" ? ${JSON.stringify({
      InvocationID: options.monitorInvocation ?? MONITOR_ID,
      ActiveState: "failed",
      SubState: "failed",
      Result: "exit-code",
      ExecMainCode: "1",
      ExecMainStatus: "1",
      MainPID: "0",
      NRestarts: "0",
    })} : unit === "fixture-boby.service" ? ${JSON.stringify({
      InvocationID: BOBY_ID,
      ActiveState: "inactive",
      SubState: "dead",
      Result: "success",
      ExecMainCode: "1",
      ExecMainStatus: "0",
      MainPID: "0",
      NRestarts: "0",
    })} : ${JSON.stringify({
      InvocationID: DOCKER_ID,
      ActiveState: "active",
      SubState: "running",
      Result: "success",
      ExecMainCode: "0",
      ExecMainStatus: "0",
      MainPID: "4242",
      NRestarts: "0",
    })};`,
    "for (const [key, value] of Object.entries(values)) process.stdout.write(`${key}=${value}\\n`);",
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(systemctl, 0o700);
  const epochStat = lstatSync(epoch);
  const attestationStat = lstatSync(attestation);
  return {
    root,
    receipts,
    env: libexecCoverageEnv({
      PATH: process.env.PATH,
    ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
      BOBY_DOCKER_MONITOR_FAILURE_TEST: "1",
      BOBY_DOCKER_MONITOR_FAILURE_ROOT: receipts,
      BOBY_DOCKER_MONITOR_FAILURE_APP_UNIT: "fixture-boby.service",
      BOBY_DOCKER_MONITOR_FAILURE_DOCKER_UNIT: "fixture-docker.service",
      BOBY_DOCKER_MONITOR_FAILURE_SYSTEMCTL_BIN: systemctl,
      BOBY_DOCKER_MONITOR_FAILURE_BOOT_ID_FILE: boot,
      BOBY_DOCKER_MONITOR_FAILURE_EPOCH_FILE: epoch,
      BOBY_DOCKER_MONITOR_FAILURE_ATTESTATION_FILE: attestation,
      BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_UID: String(epochStat.uid),
      BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_GID: String(epochStat.gid),
      BOBY_DOCKER_MONITOR_FAILURE_CONTROL_UID: String(attestationStat.uid),
      BOBY_DOCKER_MONITOR_FAILURE_CONTROL_GID: String(attestationStat.gid),
      INVOCATION_ID: OBSERVER_ID,
      MONITOR_UNIT: "boby-docker-monitor.service",
      MONITOR_INVOCATION_ID: MONITOR_ID,
      MONITOR_SERVICE_RESULT: "exit-code",
      MONITOR_EXIT_CODE: "exited",
      MONITOR_EXIT_STATUS: "1",
    }),
  };
}

test("une panne du moniteur produit un reçu durable lié aux deux InvocationID", () => {
  const value = fixture();
  try {
    delete value.env.PATH;
    const result = spawnSync(process.execPath, [HELPER], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const names = readdirSync(value.receipts);
    assert.deepEqual(names, [`${BOOT_ID}-${MONITOR_ID}.json`]);
    const receipt = JSON.parse(readFileSync(join(value.receipts, names[0]), "utf8"));
    assert.equal(receipt.purpose, "boby-docker-monitor-failure");
    assert.equal(receipt.monitor_context.invocation_id, MONITOR_ID);
    assert.equal(receipt.monitor.invocation_id, MONITOR_ID);
    assert.equal(receipt.monitor.active_state, "failed");
    assert.equal(receipt.boby.active_state, "inactive");
    assert.equal(receipt.docker.invocation_id, DOCKER_ID);
    assert.equal(receipt.epoch.invocation_id, DOCKER_ID);
    assert.equal(receipt.readiness_attestation.docker_invocation_id, DOCKER_ID);
    assert.match(receipt.readiness_attestation.sha256, /^[a-f0-9]{64}$/);
    assert.equal(lstatSync(join(value.receipts, names[0])).mode & 0o777, 0o600);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("un epoch ou une attestation sans identité reste explicitement invalide dans le reçu de panne", () => {
  for (const [name, version, field] of [["epoch.ready", 1, "epoch"], ["attestation.json", 4, "readiness_attestation"]] as const) {
    const value = fixture();
    try {
      writeFileSync(join(value.root, name), JSON.stringify({ version }) + "\n");
      const result = spawnSync(process.execPath, [HELPER], { env: value.env, encoding: "utf8", timeout: 5_000 });
      assert.equal(result.status, 0, result.stderr);
      const names = readdirSync(value.receipts);
      assert.equal(names.length, 1);
      const receipt = JSON.parse(readFileSync(join(value.receipts, names[0]), "utf8"));
      assert.deepEqual(receipt[field], { status: "invalid" });
      assert.equal(receipt.monitor.invocation_id, MONITOR_ID);
      assert.equal(receipt.monitor.active_state, "failed");
    } finally { rmSync(value.root, { recursive: true, force: true }); }
  }
});

test("le reçu refuse un contexte injecté ou une observation d'une autre invocation", () => {
  for (const variant of ["context", "observation"] as const) {
    const value = fixture(variant === "observation" ? { monitorInvocation: "e".repeat(32) } : {});
    try {
      if (variant === "context") value.env.MONITOR_UNIT = "boby.service";
      const result = spawnSync(process.execPath, [HELPER], {
        env: value.env,
        encoding: "utf8",
        timeout: 5_000,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /monitor_context_invalid|monitor_observation_mismatch/);
    } finally {
      rmSync(value.root, { recursive: true, force: true });
    }
  }
});

test("une observation Docker indisponible refuse la création d'un reçu", () => {
  const value = fixture({ failDockerQuery: true });
  try {
    const result = spawnSync(process.execPath, [HELPER], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /systemd_query_failed/);
    assert.deepEqual(readdirSync(value.receipts), []);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("une attestation d'une autre version est consignée invalide", () => {
  const value = fixture();
  try {
    writeFileSync(value.env.BOBY_DOCKER_MONITOR_FAILURE_ATTESTATION_FILE,
      `${JSON.stringify({ version: 8, docker_invocation_id: DOCKER_ID })}\n`);
    const result = spawnSync(process.execPath, [HELPER], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const [name] = readdirSync(value.receipts);
    const receipt = JSON.parse(readFileSync(join(value.receipts, name), "utf8"));
    assert.deepEqual(receipt.readiness_attestation, { status: "invalid" });
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("les propriétés systemd mal formées empêchent tout reçu", () => {
  for (const output of ["invalid\n", "InvocationID=x\nInvocationID=y\n", "Unexpected=x\n", "InvocationID=x\n"]) {
    const value = fixture({ dockerOutput: output });
    try {
      const result = spawnSync(process.execPath, [HELPER], { env: value.env, encoding: "utf8", timeout: 5_000 });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /systemd_output_invalid/);
      assert.deepEqual(readdirSync(value.receipts), []);
    } finally { rmSync(value.root, { recursive: true, force: true }); }
  }
});

test("une observation incomplète reste explicitement inconnue dans le reçu", () => {
  const value = fixture({ dockerOutput: [
    "InvocationID=invalid", "ActiveState=", "SubState=", "Result=", "ExecMainCode=",
    "ExecMainStatus=", "MainPID=invalid", "NRestarts=invalid", "",
  ].join("\n") });
  try {
    const result = spawnSync(process.execPath, [HELPER], { env: value.env, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 0, result.stderr);
    const [name] = readdirSync(value.receipts);
    const receipt = JSON.parse(readFileSync(join(value.receipts, name), "utf8"));
    assert.deepEqual(receipt.docker, {
      invocation_id: "none", active_state: "unknown", sub_state: "unknown", result: "unknown",
      exec_main_code: "unknown", exec_main_status: "unknown", main_pid: "invalid", restarts: "invalid",
    });
  } finally { rmSync(value.root, { recursive: true, force: true }); }
});

test("les preuves locales absentes ou invalides sont consignées sans fausse identité", () => {
  for (const kind of ["absent", "mode", "schema", "symlink"] as const) {
    const value = fixture();
    try {
      for (const path of [value.env.BOBY_DOCKER_MONITOR_FAILURE_EPOCH_FILE, value.env.BOBY_DOCKER_MONITOR_FAILURE_ATTESTATION_FILE]) {
        if (kind === "mode") chmodSync(path, 0o600);
        if (kind === "schema") writeFileSync(path, "null\n");
        if (kind === "absent" || kind === "symlink") rmSync(path);
        if (kind === "symlink") symlinkSync(value.env.BOBY_DOCKER_MONITOR_FAILURE_BOOT_ID_FILE, path);
      }
      const result = spawnSync(process.execPath, [HELPER], { env: value.env, encoding: "utf8", timeout: 5_000 });
      assert.equal(result.status, 0, result.stderr);
      const [name] = readdirSync(value.receipts);
      const receipt = JSON.parse(readFileSync(join(value.receipts, name), "utf8"));
      assert.deepEqual(receipt.epoch, { status: kind === "absent" ? "absent" : "invalid" });
      assert.deepEqual(receipt.readiness_attestation, receipt.epoch);
    } finally { rmSync(value.root, { recursive: true, force: true }); }
  }
});

test("un contexte manquant, un répertoire ouvert ou un boot invalide refuse le reçu", () => {
  for (const kind of ["observer", "context", "directory", "boot"] as const) {
    const value = fixture();
    try {
      const env: NodeJS.ProcessEnv = { ...value.env };
      if (kind === "observer") delete env.INVOCATION_ID;
      if (kind === "context") {
        for (const key of Object.keys(env).filter((key) => key.startsWith("MONITOR_"))) delete env[key];
      }
      if (kind === "directory") mkdirSync(value.receipts, { mode: 0o755 });
      if (kind === "boot") writeFileSync(value.env.BOBY_DOCKER_MONITOR_FAILURE_BOOT_ID_FILE, "invalid\n");
      const result = spawnSync(process.execPath, [HELPER], { env, encoding: "utf8", timeout: 5_000 });
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stderr).reason, {
        observer: "observer_invocation_missing", context: "monitor_context_invalid",
        directory: "receipt_root_policy_invalid", boot: "boot_id_invalid",
      }[kind]);
      assert.deepEqual(readdirSync(value.receipts), []);
    } finally { rmSync(value.root, { recursive: true, force: true }); }
  }
});

test("une seconde observation ne remplace jamais le reçu durable déjà publié", () => {
  const value = fixture();
  try {
    const invoke = () => spawnSync(process.execPath, [HELPER], { env: value.env, encoding: "utf8", timeout: 5_000 });
    assert.equal(invoke().status, 0);
    const [name] = readdirSync(value.receipts);
    const original = readFileSync(join(value.receipts, name));
    const duplicate = invoke();
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /receipt_existing_mismatch/);
    assert.deepEqual(readdirSync(value.receipts), [name]);
    assert.deepEqual(readFileSync(join(value.receipts, name)), original);
  } finally { rmSync(value.root, { recursive: true, force: true }); }
});
