// Contrats des helpers installés : fixtures temporaires, aucune commande systemd/Docker réelle.
// Répartis pour conserver la borne de 60 s par fichier avec V8 et Istanbul actifs.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  HELPER,
  APP_ID,
  DOCKER_ID,
  NEW_DOCKER_ID,
  RESET_ID,
  writeState,
  baseState,
  fixture,
  epochPayload,
  writeEpoch,
  writeFailureReceipt,
  run,
  markAppFailed,
  preparedReset,
  userManager,
} from "./boby_reset_gate_fixture.ts";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_SLEEP = linuxOnly("/usr/bin/sleep — chemin Linux codé dans deploy/libexec/reset-gate.mjs (dwell santé)");

test("publie, consomme, revalide et dépense un gate causal à usage unique", () => {
  const value = fixture();
  const authorization = run(value, ["authorize-next", "--ttl-ms=60000"]);
  assert.equal(authorization.status, 0, authorization.stderr);
  const gate = join(value.gateRoot, "authorized", "gate.json");
  assert.equal(existsSync(gate), true);
  assert.equal(readFileSync(gate, "utf8").includes(APP_ID), true);

  markAppFailed(value);
  const consume = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(consume.status, 0, consume.stderr);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID, "gate.json")), true);
  const intentName = readdirSync(value.receiptRoot).find((name) => name.endsWith(".intent.json"));
  assert.ok(intentName, "l'intention durable précède toute validation d'action");
  const intent = JSON.parse(readFileSync(join(value.receiptRoot, intentName), "utf8"));
  assert.equal(intent.purpose, "boby-docker-reset-intent");
  assert.equal(intent.reset_invocation_id, RESET_ID);
  assert.equal(run(value, [
    "validate-consumed",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  writeState(value, {
    app: { InvocationID: "b".repeat(32), ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  const health = run(value, [
    "validate-app-health",
    `--boby-invocation=${"b".repeat(32)}`,
  ], { INVOCATION_ID: RESET_ID });
  assert.equal(health.status, 0, health.stderr);
  assert.equal(run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
  }).status, 0);
  assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID, "gate.json")), true);
  const durableFiles = readdirSync(value.receiptRoot).filter((name) => name.endsWith(".json"));
  assert.equal(durableFiles.length, 4);
  const outcomeName = durableFiles.find((name) => name.endsWith(".outcome.json"));
  assert.ok(outcomeName);
  assert.match(outcomeName, new RegExp(`^[a-f0-9]{32}-${RESET_ID}\\.outcome\\.json$`));
  const durable = JSON.parse(readFileSync(join(value.receiptRoot, outcomeName), "utf8"));
  assert.equal(durable.purpose, "boby-docker-reset-outcome");
  assert.equal(durable.authorization.boby_invocation_id, APP_ID);
  assert.equal(durable.service_result, "success");
  assert.equal(durable.intent_status, "recorded");
  assert.equal(durable.started_status, "recorded");
  assert.match(durable.health_sha256, /^[a-f0-9]{64}$/);
  const authorizationId = outcomeName.slice(0, 32);
  const spent = join(value.gateRoot, "spent", RESET_ID);
  const displaced = join(value.root, "spent-preserved");
  const completedArgs = ["validate-completed", `--authorization-id=${authorizationId}`];
  renameSync(spent, displaced);
  assert.match(run(value, completedArgs).stderr, /recovery_state_invalid/);
  renameSync(displaced, spent);
  const spentGate = join(spent, "gate.json");
  const originalSpentGate = readFileSync(spentGate, "utf8");
  writeFileSync(spentGate, JSON.stringify({ ...JSON.parse(originalSpentGate), authorization_id: "f".repeat(32) }) + "\n");
  assert.match(run(value, completedArgs).stderr, /recovery_identity_invalid/);
  writeFileSync(spentGate, originalSpentGate);
  const completed = run(value, [
    "validate-completed",
    `--authorization-id=${authorizationId}`,
  ]);
  assert.equal(completed.status, 0, completed.stderr);
  assert.match(completed.stdout, new RegExp(RESET_ID));

  const reconciled = run(value, ["reconcile-boot"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.equal(JSON.parse(readFileSync(join(value.bootRoot, "clean.json"), "utf8")).claims_count, 1);

  const replay = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(replay.status, 1);
  assert.match(replay.stderr, /authorization_missing|reset_invocation_already_consumed/);
});

test("expiration à la frontière exacte refuse le gate avant claim ou action", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next", "--ttl-ms=100"]).status, 0);
  markAppFailed(value);
  writeFileSync(value.uptimeFile, "100.100 10.000\n", { mode: 0o600 });
  const consume = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(consume.status, 1);
  assert.match(consume.stderr, /gate_expired_or_wrong_boot/);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), true);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), false);
  assert.equal(readdirSync(join(value.receiptRoot, "claims-v1")).length, 0);
});

test("la postcondition d'arrêt exige le même InvocationID, inactive et epoch absent", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  for (const expected of [DOCKER_ID, NEW_DOCKER_ID]) {
    const refused = run(value, ["validate-stopped-docker", `--docker-invocation=${expected}`], { INVOCATION_ID: RESET_ID });
    assert.equal(refused.status, 1);
    assert.equal(JSON.parse(refused.stderr).reason, "stopped_docker_identity_invalid");
    assert.equal(existsSync(value.epochFile), true);
  }
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "inactive", Result: "success" },
    docker: { InvocationID: DOCKER_ID, ActiveState: "inactive", Result: "success" },
  });
  rmSync(value.epochFile);
  const valid = run(value, [
    "validate-stopped-docker",
    `--docker-invocation=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID });
  assert.equal(valid.status, 0, valid.stderr);
});

test("une dérive Boby ou Docker après autorisation est refusée et non rejouable", () => {
  for (const drift of ["boby", "docker"] as const) {
    const value = fixture();
    assert.equal(run(value, ["authorize-next"]).status, 0);
    const nextDocker = drift === "docker" ? "c".repeat(32) : DOCKER_ID;
    writeState(value, {
      app: {
        InvocationID: drift === "boby" ? "b".repeat(32) : APP_ID,
        ActiveState: "failed",
        Result: "signal",
      },
      docker: { InvocationID: nextDocker, ActiveState: "active", Result: "success" },
    });
    if (drift === "docker") {
      writeEpoch(value, nextDocker);
    }
    const consume = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
    assert.equal(consume.status, 1, `${drift}: ${consume.stderr}`);
    assert.match(consume.stderr, /gate_identity_mismatch/);
    assert.equal(existsSync(join(value.gateRoot, "authorized")), true);
  }
});

test("permission invalide et retrait en course échouent avant toute validation", () => {
  const badMode = fixture();
  assert.equal(run(badMode, ["authorize-next"]).status, 0);
  chmodSync(join(badMode.gateRoot, "authorized", "gate.json"), 0o644);
  markAppFailed(badMode);
  const refusedMode = run(badMode, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(refusedMode.status, 1);
  assert.match(refusedMode.stderr, /gate_file_policy_invalid/);

  const revoked = fixture();
  assert.equal(run(revoked, ["authorize-next"]).status, 0);
  renameSync(join(revoked.gateRoot, "authorized"), join(revoked.gateRoot, "revoked"));
  markAppFailed(revoked);
  const refusedRace = run(revoked, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(refusedRace.status, 1);
  assert.match(refusedRace.stderr, /authorization_missing/);
  assert.equal(existsSync(join(revoked.gateRoot, "consumed", RESET_ID)), false);
});

test("deux consommateurs concurrents ne peuvent jamais utiliser le même gate", async () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  const ids = ["1".repeat(32), "2".repeat(32)];
  const outcomes = await Promise.all(ids.map((id) => new Promise<number | null>((done) => {
    const child = spawn(process.execPath, [HELPER, "consume"], {
      cwd: value.root,
      env: { ...value.env, INVOCATION_ID: id },
      stdio: "ignore",
    });
    child.once("close", (code) => done(code));
  })));
  assert.deepEqual(outcomes.toSorted(), [0, 1]);
  assert.equal(readdirSync(join(value.gateRoot, "consumed")).length, 1);
});

test("consume et revoke en course publient un unique claim durable", async () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  const commands = [
    { args: ["consume"], env: { INVOCATION_ID: RESET_ID } },
    { args: ["revoke"], env: {} },
  ];
  const outcomes = await Promise.all(commands.map(({ args, env }) => new Promise<number | null>((done) => {
    const child = spawn(process.execPath, [HELPER, ...args], {
      cwd: value.root,
      env: { ...value.env, ...env },
      stdio: "ignore",
    });
    child.once("close", (code) => done(code));
  })));
  assert.deepEqual(outcomes.toSorted(), [0, 1]);
  assert.equal(readdirSync(join(value.receiptRoot, "claims-v1")).length, 1);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
});

test("aucune validation Docker ne passe sans marqueur started durable", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const refused = run(value, [
    "validate-docker-epoch",
    `--docker-invocation=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /durable_started_missing/);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "validate-docker-epoch",
    `--docker-invocation=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
});

test("un opérateur peut révoquer sans jamais rendre le gate rejouable", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  assert.equal(run(value, ["revoke"]).status, 0);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  assert.equal(readdirSync(join(value.gateRoot, "spent")).length, 1);
  assert.equal(readdirSync(value.receiptRoot).filter((name) => name.startsWith("revoked-")).length, 1);
  assert.equal(readdirSync(join(value.receiptRoot, "claims-v1")).length, 1);
  assert.equal(run(value, ["revoke"]).status, 1);
});

test("finalize refuse de masquer la disparition du reçu consommé", () => {
  const value = fixture();
  const result = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reset_receipt_state_invalid/);
});

test("finalize reprend après crash entre reçu durable et consumed vers spent", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const first = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    BOBY_RESET_FAIL_AFTER_RECEIPT: "1",
  });
  assert.equal(first.status, 1);
  assert.match(first.stderr, /test_after_receipt/);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), true);
  assert.equal(readdirSync(value.receiptRoot).filter((name) =>
    !name.startsWith(".") && /\.(?:intent|outcome)\.json$/.test(name)).length, 2);

  const resumed = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), false);
  assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID)), true);
  assert.equal(readdirSync(value.receiptRoot).filter((name) => name.startsWith(".pending-")).length, 0);
  const idempotent = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(idempotent.status, 0, idempotent.stderr);
  assert.match(idempotent.stdout, /already_spent/);
});

test("un échec de finalisation après health retire l'admission et remet Boby en quarantaine", () => {
  const value = fixture();
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), true);
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  const nextBoby = "b".repeat(32);
  writeState(value, {
    app: { InvocationID: nextBoby, ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  assert.equal(run(value, [
    "validate-app-health",
    `--boby-invocation=${nextBoby}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);

  const failed = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
    BOBY_RESET_FAIL_AFTER_RECEIPT: "1",
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /test_after_receipt/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "inactive");
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), true);

  const unsafeResume = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
  });
  assert.equal(unsafeResume.status, 1);
  assert.match(unsafeResume.stderr, /completed_reset_runtime_drift/);
  assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID)), false);
});

test("finalize reprend un crash après hardlink et nettoie le lien temporaire", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const crashed = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    BOBY_RESET_FAIL_AFTER_HARDLINK: "1",
  });
  assert.equal(crashed.status, 91);
  assert.equal(readdirSync(value.receiptRoot).filter((name) => name.startsWith(".pending-")).length, 1);

  const resumed = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(readdirSync(value.receiptRoot).filter((name) => name.startsWith(".pending-")).length, 0);
  assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID)), true);
});

test("la barrière OnFailure met Boby en quarantaine si finalize meurt après health", () => {
  const value = fixture();
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  const nextBoby = "b".repeat(32);
  writeState(value, {
    app: { InvocationID: nextBoby, ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
    reset: { InvocationID: RESET_ID, ActiveState: "activating", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  assert.equal(run(value, [
    "validate-app-health",
    `--boby-invocation=${nextBoby}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);

  const killed = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
    BOBY_RESET_FAIL_AFTER_HARDLINK: "1",
  });
  assert.equal(killed.status, 91);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), true);
  assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "active");

  writeState(value, {
    app: { InvocationID: nextBoby, ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
    reset: { InvocationID: RESET_ID, ActiveState: "failed", Result: "exit-code" },
  });
  const quarantineId = "7".repeat(32);
  const quarantined = run(value, ["quarantine-after-failure"], {
    INVOCATION_ID: quarantineId,
    MONITOR_UNIT: "fixture-reset.service",
    MONITOR_INVOCATION_ID: RESET_ID,
    MONITOR_SERVICE_RESULT: "exit-code",
  });
  assert.equal(quarantined.status, 0, quarantined.stderr);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "inactive");
  const receipt = JSON.parse(readFileSync(
    join(value.receiptRoot, `quarantine-${RESET_ID}-${quarantineId}.json`),
    "utf8",
  ));
  assert.equal(receipt.purpose, "boby-reset-failure-quarantine");
  assert.equal(receipt.reset_invocation_id, RESET_ID);
  assert.equal(receipt.app_active_state, "inactive");
});

test("la barrière OnFailure refuse un reset qui n'est pas réellement failed", () => {
  const value = fixture();
  const refused = run(value, ["quarantine-after-failure"], {
    INVOCATION_ID: "7".repeat(32),
    MONITOR_UNIT: "fixture-reset.service",
    MONITOR_INVOCATION_ID: RESET_ID,
    MONITOR_SERVICE_RESULT: "exit-code",
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /reset_failure_not_observed/);
});

test("un outcome EEXIST divergent est refusé octet pour octet", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const intent = readdirSync(value.receiptRoot).find((name) => name.endsWith(".intent.json"));
  assert.ok(intent);
  const authorizationId = intent.slice(0, 32);
  writeFileSync(
    join(value.receiptRoot, `${authorizationId}-${RESET_ID}.outcome.json`),
    "{}\n",
    { mode: 0o600 },
  );
  const result = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /durable_receipt_existing_mismatch/);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), true);
});

test("extras authorization et hash started altéré sont refusés", () => {
  const extra = fixture();
  assert.equal(run(extra, ["authorize-next"]).status, 0);
  markAppFailed(extra);
  assert.equal(run(extra, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const intentName = readdirSync(extra.receiptRoot).find((name) => name.endsWith(".intent.json"));
  assert.ok(intentName);
  const intentPath = join(extra.receiptRoot, intentName);
  const intent = JSON.parse(readFileSync(intentPath, "utf8"));
  intent.authorization.extra = "forbidden";
  writeFileSync(intentPath, `${JSON.stringify(intent)}\n`, { mode: 0o600 });
  const refusedExtra = run(extra, [
    "validate-consumed",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID });
  assert.equal(refusedExtra.status, 1);
  assert.match(refusedExtra.stderr, /durable_receipt_identity_invalid|gate_schema_invalid/);

  const hash = fixture();
  assert.equal(run(hash, ["authorize-next"]).status, 0);
  markAppFailed(hash);
  assert.equal(run(hash, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(hash, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  const startedName = readdirSync(hash.receiptRoot).find((name) => name.endsWith(".started.json"));
  assert.ok(startedName);
  const startedPath = join(hash.receiptRoot, startedName);
  const started = JSON.parse(readFileSync(startedPath, "utf8"));
  started.intent_sha256 = "0".repeat(64);
  writeFileSync(startedPath, `${JSON.stringify(started)}\n`, { mode: 0o600 });
  const refusedHash = run(hash, [
    "validate-docker-epoch",
    `--docker-invocation=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID });
  assert.equal(refusedHash.status, 1);
  assert.match(refusedHash.stderr, /durable_receipt_causality_invalid/);
});

test("un faux succès sans nouvel epoch ni Boby actif ne peut être scellé", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  const result = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /durable_receipt_causality_invalid/);
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), true);
});

test("un faux succès qui réutilise l'InvocationID Boby initial est refusé", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  const result = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "success",
    EXIT_CODE: "exited",
    EXIT_STATUS: "0",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /durable_receipt_causality_invalid/);
});

test("recover révoque son propre gate si systemd ne le consomme pas", () => {
  const value = fixture();
  markAppFailed(value);
  writeFailureReceipt(value);
  const result = run(value, ["recover", "--ttl-ms=60000"], { PATH: undefined });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reset_not_consumed/);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  assert.equal(readdirSync(value.receiptRoot).some((name) => name.startsWith("revoked-")), true);
});

test("recover refuse une panne sans reçu OnFailure causal", () => {
  const value = fixture();
  markAppFailed(value);
  const missing = run(value, ["recover"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /failure_receipt_missing_or_ambiguous/);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);

  writeFailureReceipt(value);
  const name = readdirSync(value.failureReceiptRoot)[0];
  const original = readFileSync(join(value.failureReceiptRoot, name), "utf8");
  writeFileSync(join(value.failureReceiptRoot, name), "{illisible}\n");
  const unreadable = run(value, ["recover"]);
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /failure_receipt_unreadable/);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  const parsed = JSON.parse(original);
  parsed.app.invocation_id = "9".repeat(32);
  writeFileSync(join(value.failureReceiptRoot, name), `${JSON.stringify(parsed)}\n`, { mode: 0o600 });
  const tampered = run(value, ["recover"]);
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /failure_receipt_not_canonical|failure_receipt_invalid/);
});

for (const changedReceipt of [false, true]) {
  test(`recover traverse le lifecycle simulé et ${changedReceipt ? "refuse une preuve remplacée" : "valide la reprise exacte"}`, () => {
    const value = fixture();
    markAppFailed(value); writeFailureReceipt(value);
    const configPath = join(value.root, "driver.json");
    writeFileSync(configPath, JSON.stringify({
      env: { ...value.env, INVOCATION_ID: RESET_ID }, helper: HELPER,
      stateFile: value.stateFile, epochFile: value.epochFile,
      epoch: epochPayload(value.socketFile, value.dataRoot, NEW_DOCKER_ID),
      failureReceipt: join(value.failureReceiptRoot, readdirSync(value.failureReceiptRoot)[0]),
      resultLog: join(value.root, "driver-results.jsonl"),
    }), { mode: 0o600 });
    const binary = value.env.BOBY_RESET_SYSTEMCTL_BIN!;
    const original = readFileSync(binary, "utf8");
    const driver = `
      if (process.argv[2] === "start") {
        const { spawnSync } = await import("node:child_process");
        const { appendFileSync } = await import("node:fs");
        const c = JSON.parse(readFileSync(${JSON.stringify(configPath)}, "utf8"));
        if (${changedReceipt}) {
          const receipt = JSON.parse(readFileSync(c.failureReceipt, "utf8"));
          receipt.observed_at = "2026-08-25T00:00:00.000Z";
          writeFileSync(c.failureReceipt, JSON.stringify(receipt) + "\\n");
        }
        function step(args, extra = {}) {
          const r = spawnSync(process.execPath, ["--experimental-test-module-mocks", c.helper, ...args],
            { env: { ...c.env, ...extra }, encoding: "utf8", timeout: 5000 });
          appendFileSync(c.resultLog, JSON.stringify({ args, status: r.status, stderr: r.stderr }) + "\\n");
          if (r.status !== 0) process.exit(42);
        }
        step(["consume"]);
        step(["record-started", "--boby-invocation=${APP_ID}", "--docker-invocation=${DOCKER_ID}", "--published-epoch=${DOCKER_ID}"]);
        state.app = { InvocationID: "${"b".repeat(32)}", ActiveState: "active", Result: "success" };
        state.docker = { InvocationID: "${NEW_DOCKER_ID}", ActiveState: "active", Result: "success" };
        writeFileSync(c.stateFile, JSON.stringify(state) + "\\n");
        writeFileSync(c.epochFile, JSON.stringify(c.epoch) + "\\n");
        step(["validate-app-health", "--boby-invocation=${"b".repeat(32)}"]);
        step(["finalize"], { SERVICE_RESULT: "success", EXIT_CODE: "exited", EXIT_STATUS: "0" });
        process.exit(0);
      }
    `;
    writeFileSync(binary, original.replace('if (process.argv[2] === "start") process.exit(0);', driver));
    const result = run(value, ["recover", "--ttl-ms=60000"]);
    const steps = readFileSync(join(value.root, "driver-results.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
    if (changedReceipt) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /reset_unit_failed/);
      assert.equal(steps.length, 1);
      assert.match(steps[0].stderr, /failure_receipt_hash_mismatch/);
      assert.equal(readdirSync(value.receiptRoot).some((name) => name.endsWith(".started.json")), false);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(steps.map((step) => step.args[0]), ["consume", "record-started", "validate-app-health", "finalize"]);
      assert.ok(steps.every((step) => step.status === 0));
      const token = JSON.parse(readFileSync(join(value.gateRoot, "spent", RESET_ID, "gate.json"), "utf8"));
      assert.equal(token.mode, "recover_failed");
      assert.equal(JSON.parse(result.stdout).result, token.authorization_id);
      const completed = run(value, ["validate-completed", `--authorization-id=${token.authorization_id}`]);
      assert.equal(completed.status, 0, completed.stderr);
      assert.equal(JSON.parse(completed.stdout).result, RESET_ID);
    }
  });
}

test("une transaction interrompue reste en quarantaine après reboot jusqu'à résolution root explicite", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);

  const sameBoot = run(value, ["reconcile-boot"]);
  assert.equal(sameBoot.status, 1);
  assert.match(sameBoot.stderr, /reset_transaction_unresolved_current_boot/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);

  const nextBoot = "99999999-8888-4777-8666-555555555555";
  writeFileSync(join(value.root, "boot-id"), `${nextBoot}\n`, { mode: 0o600 });
  const stillBlocked = run(value, ["reconcile-boot"]);
  assert.equal(stillBlocked.status, 1);
  assert.match(stillBlocked.stderr, /reset_transaction_unresolved_previous_boot/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);

  const authorizationId = readdirSync(join(value.receiptRoot, "claims-v1"))[0];
  assert.match(authorizationId, /^[a-f0-9]{32}$/);
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "inactive", Result: "success" },
    docker: { InvocationID: DOCKER_ID, ActiveState: "active", Result: "success" },
  });
  const resolved = run(value, [
    "resolve-interrupted",
    `--authorization-id=${authorizationId}`,
    "--acknowledge-quarantine",
  ]);
  assert.equal(resolved.status, 0, resolved.stderr);
  const rebooted = run(value, ["reconcile-boot"]);
  assert.equal(rebooted.status, 0, rebooted.stderr);
  const marker = JSON.parse(readFileSync(join(value.bootRoot, "clean.json"), "utf8"));
  assert.equal(marker.boot_id, nextBoot);
  assert.equal(marker.claims_count, 1);
  assert.equal(
    readdirSync(value.receiptRoot).filter((name) => name.startsWith("reconciled-")).length,
    1,
  );

  writeState(value, baseState());
  const nextAuthorization = run(value, ["authorize-next"]);
  assert.equal(nextAuthorization.status, 0, nextAuthorization.stderr);
});

test("l'admission transitoire n'est ouverte qu'au reset actif avec un nouvel epoch", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "inactive", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
    reset: { InvocationID: RESET_ID, ActiveState: "activating", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  const admitted = run(value, ["reconcile-boot"]);
  assert.equal(admitted.status, 0, admitted.stderr);
  const marker = JSON.parse(readFileSync(join(value.bootRoot, "clean.json"), "utf8"));
  assert.equal(marker.controlled_inflight_count, 1);

  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "inactive", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
    reset: { InvocationID: "9".repeat(32), ActiveState: "activating", Result: "success" },
  });
  const refused = run(value, ["reconcile-boot"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /reset_transaction_unresolved_current_boot/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
});

test("le boot refuse un reçu started corrompu même après changement de boot", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, [
    "record-started",
    `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`,
    `--published-epoch=${DOCKER_ID}`,
  ], { INVOCATION_ID: RESET_ID }).status, 0);
  const startedName = readdirSync(value.receiptRoot).find((name) => name.endsWith(".started.json"));
  assert.ok(startedName);
  const startedPath = join(value.receiptRoot, startedName);
  const started = JSON.parse(readFileSync(startedPath, "utf8"));
  started.intent_sha256 = "0".repeat(64);
  writeFileSync(startedPath, `${JSON.stringify(started)}\n`, { mode: 0o600 });
  writeFileSync(
    join(value.root, "boot-id"),
    "99999999-8888-4777-8666-555555555555\n",
    { mode: 0o600 },
  );
  const result = run(value, ["reconcile-boot"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /durable_receipt_causality_invalid/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
});

test("epoch symlink, surdimensionné ou mauvais mode est refusé sans blocage", () => {
  for (const kind of ["symlink", "oversize", "mode"] as const) {
    const value = fixture();
    rmSync(value.epochFile);
    if (kind === "symlink") {
      const target = join(value.root, "epoch-target");
      writeFileSync(
        target,
        `${JSON.stringify(epochPayload(value.socketFile, value.dataRoot, DOCKER_ID))}\n`,
        { mode: 0o640 },
      );
      symlinkSync(target, value.epochFile);
    } else if (kind === "oversize") {
      writeFileSync(value.epochFile, Buffer.alloc(5_000, 0x61), { mode: 0o640 });
    } else {
      writeEpoch(value, DOCKER_ID, 0o644);
    }
    const started = Date.now();
    const result = run(value, ["authorize-next"]);
    assert.equal(result.status, 1, `${kind}: ${result.stderr}`);
    assert.ok(Date.now() - started < 2_000, `${kind}: lecture non bornée`);
    assert.match(result.stderr, /published_epoch_unreadable/);
  }
});

test("la réconciliation accepte une révocation complète et refuse toute altération de son reçu", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  assert.equal(run(value, ["revoke"]).status, 0);
  const name = readdirSync(value.receiptRoot).find((entry) => entry.startsWith("revoked-"));
  assert.ok(name);
  const path = join(value.receiptRoot, name);
  const original = readFileSync(path, "utf8");
  const parsed = JSON.parse(original);
  const marker = join(value.bootRoot, "clean.json");
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
  assert.equal(JSON.parse(readFileSync(marker, "utf8")).claims_count, 1);
  for (const [body, reason] of [
    ["invalid\n", "revocation_receipt_unreadable"],
    [JSON.stringify({ ...parsed, revoked_boottime_ms: 0 }) + "\n", "revocation_receipt_invalid"],
    [JSON.stringify({ ...parsed, revoked_at: "invalid" }) + "\n", "revocation_receipt_invalid"],
    [JSON.stringify({ ...parsed, revoked_boot_id: "invalid" }) + "\n", "revocation_receipt_invalid"],
  ]) {
    writeFileSync(path, body);
    const result = run(value, ["reconcile-boot"]);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, reason);
    assert.equal(existsSync(marker), false);
    assert.equal(readFileSync(path, "utf8"), body);
  }
  writeFileSync(path, original);
  const id = parsed.authorization.authorization_id;
  const resolved = run(value, ["resolve-interrupted", `--authorization-id=${id}`, "--acknowledge-quarantine"]);
  assert.equal(resolved.status, 1);
  assert.match(resolved.stderr, /reset_transaction_already_resolved/);
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
});

test("une révocation interrompue exige une résolution explicite sous quarantaine", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  assert.equal(run(value, ["revoke"]).status, 0);
  const name = readdirSync(value.receiptRoot).find((entry) => entry.startsWith("revoked-"));
  assert.ok(name);
  const path = join(value.receiptRoot, name);
  const receipt = JSON.parse(readFileSync(path, "utf8"));
  const id = receipt.authorization.authorization_id;
  rmSync(path);
  const marker = join(value.bootRoot, "clean.json");
  assert.match(run(value, ["reconcile-boot"]).stderr, /reset_transaction_unresolved_current_boot/);
  assert.equal(existsSync(marker), false);
  const resolveArgs = ["resolve-interrupted", `--authorization-id=${id}`, "--acknowledge-quarantine"];
  assert.match(run(value, resolveArgs).stderr, /app_not_quarantined/);
  markAppFailed(value);
  assert.equal(run(value, resolveArgs).status, 0);
  assert.equal(run(value, resolveArgs).status, 0, "résolution déjà durable idempotente");
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
  const reconciliation = join(value.receiptRoot, `reconciled-${id}.json`);
  const original = readFileSync(reconciliation, "utf8");
  assert.equal(JSON.parse(original).classification, "revocation_interrupted_by_reboot");
  for (const [body, reason] of [
    ["invalid\n", "boot_reconciliation_unreadable"],
    [JSON.stringify({ ...JSON.parse(original), reconciled_by_boot_id: null }) + "\n", "boot_reconciliation_invalid"],
    [JSON.stringify({ ...JSON.parse(original), reconciled_at: "invalid" }) + "\n", "boot_reconciliation_invalid"],
  ]) {
    writeFileSync(reconciliation, body);
    const result = run(value, ["reconcile-boot"]);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, reason);
    assert.equal(existsSync(marker), false);
  }
});

test("les validations d'epoch distinguent moteur initial, nouveau moteur et observation divergente", () => {
  const value = preparedReset();
  const same = ["validate-docker-epoch", `--docker-invocation=${DOCKER_ID}`];
  const next = ["validate-new-epoch", `--docker-invocation=${DOCKER_ID}`];
  assert.equal(run(value, same, { INVOCATION_ID: RESET_ID }).status, 0);
  assert.match(run(value, next, { INVOCATION_ID: RESET_ID }).stderr, /docker_epoch_relation_invalid/);
  writeState(value, { ...baseState(), docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" } });
  writeEpoch(value, NEW_DOCKER_ID);
  assert.match(run(value, same, { INVOCATION_ID: RESET_ID }).stderr, /docker_epoch_changed/);
  assert.match(run(value, ["validate-docker-epoch", `--docker-invocation=${NEW_DOCKER_ID}`], { INVOCATION_ID: RESET_ID }).stderr, /docker_epoch_relation_invalid/);
  assert.equal(run(value, ["validate-new-epoch", `--docker-invocation=${NEW_DOCKER_ID}`], { INVOCATION_ID: RESET_ID }).status, 0);
});

test("une santé invalide ou instable ne produit jamais de reçu health", LINUX_SLEEP, () => {
  const value = preparedReset();
  const appId = "b".repeat(32);
  const args = ["validate-app-health", `--boby-invocation=${appId}`];
  assert.match(run(value, args, { INVOCATION_ID: RESET_ID }).stderr, /app_identity_unhealthy/);
  writeState(value, { ...baseState(), app: { InvocationID: appId, ActiveState: "active", Result: "success" } });
  for (const [source, expected] of [
    ["process.exit(72);", "app_health_unavailable"],
    ["process.stdout.write('invalid');", "app_health_invalid"],
    ["process.stdout.write(JSON.stringify({ok:true,degraded:false,releaseId:'fixture-release',instanceId:'bad'}));", "app_health_invalid"],
    ["process.stdout.write(JSON.stringify({ok:true,degraded:false,releaseId:'fixture-release',instanceId:'instance-'+process.pid}));", "app_health_drift"],
  ]) {
    // Interpréteur = le node courant (pas `/usr/bin/node`, absent hors Linux).
    writeFileSync(value.env.BOBY_RESET_CURL_BIN!, `#!${process.execPath}\n${source}\n`);
    const result = run(value, args, { INVOCATION_ID: RESET_ID });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, expected);
    assert.equal(readdirSync(value.receiptRoot).some((name) => name.endsWith(".health.json")), false);
  }
  for (const dwell of ["-1", "10001", "invalid"]) {
    assert.match(run(value, args, { INVOCATION_ID: RESET_ID, BOBY_RESET_HEALTH_DWELL_MS: dwell }).stderr, /health_dwell_invalid/);
  }
  writeFileSync(value.env.BOBY_RESET_CURL_BIN!, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ok:true,degraded:false,releaseId:"fixture-release",instanceId:"fixture-instance"}));\n`);
  const healthy = run(value, args, { INVOCATION_ID: RESET_ID, BOBY_RESET_HEALTH_DWELL_MS: "1" });
  assert.equal(healthy.status, 0, healthy.stderr);
  const name = readdirSync(value.receiptRoot).find((entry) => entry.endsWith(".health.json"));
  assert.ok(name);
  const receipt = JSON.parse(readFileSync(join(value.receiptRoot, name), "utf8"));
  assert.equal(receipt.probes, 2);
  assert.equal(receipt.dwell_ms, 1);
  assert.equal(receipt.boby_invocation_id, appId);
});

test("recover révoque l'autorisation si le démarrage systemd échoue", () => {
  const value = fixture();
  markAppFailed(value);
  writeFailureReceipt(value);
  const binary = value.env.BOBY_RESET_SYSTEMCTL_BIN!;
  const original = readFileSync(binary, "utf8");
  writeFileSync(binary, original.replace('if (process.argv[2] === "start") process.exit(0);', 'if (process.argv[2] === "start") process.exit(72);'));
  const result = run(value, ["recover"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reset_unit_failed/);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  assert.equal(readdirSync(value.receiptRoot).filter((name) => name.startsWith("revoked-")).length, 1);
});

test("gestionnaire utilisateur : une propriété lit le manager du daemon dédié", () => {
  const value = fixture();
  userManager(value);
  const result = run(value, ["authorize-next"]);
  const calls = readFileSync(join(value.root, "user-manager-calls.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].user, true, "--user manque pour la lecture de l'InvocationID");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(value.gateRoot, "authorized", "gate.json")), true);
});

test("gestionnaire utilisateur : la postcondition lit les propriétés du même manager", () => {
  const value = preparedReset();
  userManager(value);
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "inactive", Result: "success" },
    docker: { InvocationID: DOCKER_ID, ActiveState: "inactive", Result: "success" },
  });
  rmSync(value.epochFile);
  const result = run(value, ["validate-stopped-docker", `--docker-invocation=${DOCKER_ID}`], { INVOCATION_ID: RESET_ID });
  const calls = readFileSync(join(value.root, "user-manager-calls.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].user, true, "--user manque pour la postcondition multi-propriétés");
  assert.equal(result.status, 0, result.stderr);
});
