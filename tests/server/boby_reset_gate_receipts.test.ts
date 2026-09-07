// Contrats des helpers installés : fixtures temporaires, aucune commande systemd/Docker réelle.
// Répartis pour conserver la borne de 60 s par fichier avec V8 et Istanbul actifs.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  APP_ID,
  DOCKER_ID,
  NEW_DOCKER_ID,
  RESET_ID,
  writeState,
  baseState,
  fixture,
  writeEpoch,
  run,
  markAppFailed,
  preparedReset,
} from "./boby_reset_gate_fixture.ts";

test("un claim concurrent publié avant rename reste intact et interdit la consommation", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  const refused = run(value, ["consume"], {
    INVOCATION_ID: RESET_ID, BOBY_RESET_IO_FAULT: "claim-contender", NODE_NO_WARNINGS: "1",
    NODE_OPTIONS: `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./reset-io-fault-loader.mjs", import.meta.url).href}`,
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /authorization_already_claimed/);
  const claims = join(value.receiptRoot, "claims-v1");
  const names = readdirSync(claims);
  assert.equal(names.length, 1);
  const winner = readFileSync(join(value.root, "contender-claim.json"), "utf8");
  const path = join(claims, names[0], "claim.json");
  assert.equal(readFileSync(path, "utf8"), winner);
  assert.equal(JSON.parse(winner).operation, "revoke");
  assert.equal(existsSync(join(value.gateRoot, "consumed", RESET_ID)), false);
  assert.equal(existsSync(join(value.gateRoot, "authorized")), true);
  const replay = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
  assert.equal(replay.status, 1);
  assert.match(replay.stderr, /authorization_already_claimed/);
  assert.equal(readFileSync(path, "utf8"), winner);
  assert.equal(readdirSync(claims).some((name) => name.startsWith(".claim-")), false);
  assert.equal(readFileSync(join(value.root, "io-fault.jsonl"), "utf8").trim().split("\n").length, 1);
});

test("un gate malformé ou causalement incohérent reste inutilisable sans claim", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  const path = join(value.gateRoot, "authorized", "gate.json");
  const original = readFileSync(path, "utf8");
  const token = JSON.parse(original);
  const bodies: Array<[string, string]> = [
    ["invalid\n", "gate_unreadable"],
    ["null\n", "gate_schema_invalid"],
    [JSON.stringify({ ...token, extra: true }) + "\n", "gate_schema_invalid"],
    [JSON.stringify({ ...token, issued_boottime_ms: 1.5 }) + "\n", "gate_schema_invalid"],
    [JSON.stringify({ ...token, authorization_id: "invalid" }) + "\n", "gate_schema_invalid"],
    [JSON.stringify({ ...token, expires_boottime_ms: token.issued_boottime_ms }) + "\n", "gate_causality_invalid"],
    [JSON.stringify({ ...token, expires_boottime_ms: token.issued_boottime_ms + 60_001 }) + "\n", "gate_causality_invalid"],
    [JSON.stringify({ ...token, published_epoch_id: NEW_DOCKER_ID }) + "\n", "gate_causality_invalid"],
  ];
  for (const [body, reason] of bodies) {
    writeFileSync(path, body);
    const result = run(value, ["consume"], { INVOCATION_ID: RESET_ID });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, reason);
    assert.equal(readFileSync(path, "utf8"), body);
    assert.deepEqual(readdirSync(join(value.receiptRoot, "claims-v1")), []);
    assert.deepEqual(readdirSync(join(value.gateRoot, "consumed")), []);
  }
  writeFileSync(path, original);
  assert.equal(run(value, ["consume"]).status, 1, "une invocation systemd est obligatoire");
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
});

test("les identités attendues divergentes ne produisent aucun reçu started", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const original = [`--boby-invocation=${APP_ID}`, `--docker-invocation=${DOCKER_ID}`, `--published-epoch=${DOCKER_ID}`];
  for (const operation of ["validate-consumed", "record-started"]) {
    for (let index = 0; index < original.length; index += 1) {
      const args = [...original];
      args[index] = `${args[index]!.split("=")[0]}=${NEW_DOCKER_ID}`;
      const result = run(value, [operation, ...args], { INVOCATION_ID: RESET_ID });
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stderr).reason, "observed_identity_mismatch");
      assert.equal(readdirSync(value.receiptRoot).some((name) => name.endsWith(".started.json")), false);
    }
  }
  assert.equal(run(value, ["record-started", ...original], { INVOCATION_ID: RESET_ID }).status, 0);
});

test("les claims altérés empêchent la réconciliation sans effacer leur contenu", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  assert.equal(run(value, ["revoke"]).status, 0);
  const dir = join(value.receiptRoot, "claims-v1");
  const path = join(dir, readdirSync(dir)[0]!, "claim.json");
  const original = readFileSync(path, "utf8");
  const claim = JSON.parse(original);
  for (const [body, reason] of [
    ["invalid\n", "claim_unreadable"],
    ["null\n", "claim_identity_invalid"],
    [JSON.stringify({ ...claim, operation: "reset", reset_invocation_id: null }) + "\n", "claim_identity_invalid"],
    [JSON.stringify({ ...claim, claimed_boot_id: "invalid" }) + "\n", "claim_identity_invalid"],
  ]) {
    writeFileSync(path, body);
    const result = run(value, ["reconcile-boot"]);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, reason);
    assert.equal(readFileSync(path, "utf8"), body);
    assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  }
  writeFileSync(path, original);
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
});

test("une finalisation incomplète conserve l'absence d'identité et exige une résolution explicite", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const intent = readdirSync(value.receiptRoot).find((name) => name.endsWith(".intent.json"))!;
  renameSync(join(value.receiptRoot, intent), join(value.root, "intent-preserved.json"));
  renameSync(value.epochFile, join(value.root, "epoch-preserved.json"));
  const result = run(value, ["finalize"], { INVOCATION_ID: RESET_ID,
    SERVICE_RESULT: "invalid outcome", EXIT_CODE: "exited", EXIT_STATUS: "1" });
  assert.equal(result.status, 0, result.stderr);
  const name = readdirSync(value.receiptRoot).find((entry) => entry.endsWith(".outcome.json"))!;
  const path = join(value.receiptRoot, name);
  const original = readFileSync(path, "utf8");
  const outcome = JSON.parse(original);
  assert.equal(outcome.intent_status, "absent");
  assert.equal(outcome.intent_sha256, null);
  assert.equal(outcome.started_status, "absent");
  assert.equal(outcome.service_result, "invalid");
  assert.deepEqual(outcome.post_identity, { status: "unavailable" });
  assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "inactive");
  assert.match(run(value, ["reconcile-boot"]).stderr, /reset_transaction_unresolved_current_boot/);
  const id = outcome.authorization.authorization_id;
  assert.equal(run(value, ["resolve-interrupted", `--authorization-id=${id}`, "--acknowledge-quarantine"]).status, 0);
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
  const reconciled = JSON.parse(readFileSync(join(value.receiptRoot, `reconciled-${id}.json`), "utf8"));
  assert.equal(reconciled.classification, "failed_reset_fenced_by_reboot");
  assert.deepEqual(reconciled.source_hashes, { intent: null, started: null,
    outcome: createHash("sha256").update(original).digest("hex") });
  assert.equal(readFileSync(path, "utf8"), original);
});

test("un staging durable après crash est repris uniquement si son lien est attribuable", () => {
  const value = preparedReset();
  assert.equal(run(value, ["finalize"], { INVOCATION_ID: RESET_ID, BOBY_RESET_FAIL_AFTER_HARDLINK: "1" }).status, 91);
  const filename = readdirSync(value.receiptRoot).find((name) => !name.startsWith(".") && name.endsWith(".outcome.json"))!;
  const destination = join(value.receiptRoot, filename);
  const body = readFileSync(destination, "utf8");
  const unassigned = join(value.receiptRoot, ".unassigned-staging");
  renameSync(destination, unassigned);
  const refused = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /durable_receipt_staging_ambiguous/);
  assert.equal(readFileSync(unassigned, "utf8"), body);
  assert.equal(existsSync(destination), false);
  const staging = join(value.receiptRoot, `.staging-${filename}-fixture`);
  renameSync(unassigned, staging);
  writeFileSync(join(value.receiptRoot, `.staging-${filename}-unrelated`), "non autoritatif\n", { mode: 0o600 });
  const resumed = run(value, ["finalize"], {
    INVOCATION_ID: RESET_ID, BOBY_RESET_IO_FAULT: "staging-race", NODE_NO_WARNINGS: "1",
    NODE_OPTIONS: `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./reset-io-fault-loader.mjs", import.meta.url).href}`,
  });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.ok(readFileSync(join(value.root, "io-fault.jsonl"), "utf8").includes("staging-race"));
  assert.equal(readFileSync(destination, "utf8"), body);
  assert.equal(existsSync(staging), false);
  assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID)), true);
  assert.equal(existsSync(join(value.receiptRoot, `.staging-${filename}-unrelated`)), true);
});

test("une intention avec un lien pending attribuable est conservée et nettoyée malgré un voisin disparu", () => {
  const value = preparedReset();
  const name = readdirSync(value.receiptRoot).find((entry) => entry.endsWith(".intent.json"))!;
  const path = join(value.receiptRoot, name);
  const original = readFileSync(path, "utf8");
  const pending = join(value.receiptRoot, `.pending-${name}`);
  linkSync(path, pending);
  const result = run(value, ["validate-consumed", `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`, `--published-epoch=${DOCKER_ID}`], {
    INVOCATION_ID: RESET_ID, BOBY_RESET_IO_FAULT: "pending-race", NODE_NO_WARNINGS: "1",
    NODE_OPTIONS: `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./reset-io-fault-loader.mjs", import.meta.url).href}`,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(lstatSync(path).nlink, 1);
  assert.equal(existsSync(pending), false);
  assert.ok(readFileSync(join(value.root, "io-fault.jsonl"), "utf8").includes("pending-race"));
});

test("un reçu durable vide, trop lié ou avec permissions altérées ne vaut jamais admission", () => {
  const value = preparedReset();
  const name = readdirSync(value.receiptRoot).find((entry) => entry.endsWith(".started.json"))!;
  const path = join(value.receiptRoot, name);
  const original = readFileSync(path, "utf8");
  const marker = join(value.bootRoot, "clean.json");
  for (const kind of ["empty", "large", "mode", "links"]) {
    writeFileSync(path, kind === "empty" ? "" : kind === "large" ? "x".repeat(65_537) : original);
    if (kind === "mode") chmodSync(path, 0o640);
    if (kind === "links") {
      linkSync(path, join(value.root, "linked-1"));
      linkSync(path, join(value.root, "linked-2"));
    }
    const result = run(value, ["reconcile-boot"]);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "durable_receipt_file_policy_invalid");
    assert.equal(existsSync(marker), false);
    chmodSync(path, 0o600);
  }
  assert.equal(readFileSync(path, "utf8"), original);
});

test("une panne d'écriture ou un gate changé pendant consume ne rend jamais la transaction exécutable", () => {
  const cases = {
    "claim-write": "claim_write_incomplete",
    "claim-fsync": "internal_error",
    "claim-rename": "claim_publish_failed",
    "claim-open": "claim_unreadable",
    "authorization-rename": "authorization_consume_failed",
    "authorization-changed": "authorization_token_changed",
    "receipt-write": "durable_receipt_write_incomplete",
    "receipt-link": "durable_receipt_pending_publish_failed",
    "receipt-cleanup": "durable_receipt_pending_cleanup_failed",
    "receipt-open": "durable_receipt_unreadable",
  };
  for (const [scenario, reason] of Object.entries(cases)) {
    const value = fixture();
    assert.equal(run(value, ["authorize-next"]).status, 0);
    markAppFailed(value);
    const originalGate = readFileSync(join(value.gateRoot, "authorized", "gate.json"), "utf8");
    const result = run(value, ["consume"], {
      INVOCATION_ID: RESET_ID, BOBY_RESET_IO_FAULT: scenario, NODE_NO_WARNINGS: "1",
      NODE_OPTIONS: `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./reset-io-fault-loader.mjs", import.meta.url).href}`,
    });
    assert.equal(result.status, 1, scenario);
    assert.equal(JSON.parse(result.stderr).reason, reason, scenario);
    const faults = readFileSync(join(value.root, "io-fault.jsonl"), "utf8").trim().split("\n");
    assert.ok(faults.length >= 1);
    assert.ok(faults.every((line) => JSON.parse(line).scenario === scenario));
    assert.equal(readdirSync(value.receiptRoot).some((name) => name.endsWith(".started.json")), false);
    assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
    const claims = readdirSync(join(value.receiptRoot, "claims-v1")).filter((name) => !name.startsWith("."));
    if (["claim-write", "claim-fsync", "claim-rename"].includes(scenario)) {
      assert.deepEqual(claims, [], scenario);
      assert.equal(readFileSync(join(value.gateRoot, "authorized", "gate.json"), "utf8"), originalGate);
    } else {
      assert.equal(claims.length, 1, scenario);
      assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 1, "aucun rejeu après claim");
    }
  }
});

test("les arguments, l'état du service et l'epoch doivent être valides avant publication", () => {
  const value = fixture();
  for (const args of [[], ["inconnue"], ["authorize-next", "--extra"],
    ["authorize-next", "--ttl-ms=100", "--ttl-ms=200"],
    ["resolve-interrupted", `--authorization-id=${RESET_ID}`, "--sans-quarantaine"]]) {
    const result = run(value, args);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "arguments_invalid");
    assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  }
  assert.match(run(value, ["recover"]).stderr, /boby_state_invalid_for_mode/);
  markAppFailed(value);
  assert.match(run(value, ["authorize-next"]).stderr, /boby_state_invalid_for_mode/);
  writeState(value, baseState());
  const original = readFileSync(value.epochFile, "utf8");
  const epoch = JSON.parse(original);
  for (const changed of [null, { ...epoch, engine_id: undefined },
    { ...epoch, endpoint_sha256: "0".repeat(64) }, { ...epoch, docker_root_dir: value.root }]) {
    writeFileSync(value.epochFile, `${JSON.stringify(changed)}\n`);
    const result = run(value, ["authorize-next"]);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "published_epoch_invalid");
    assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  }
  writeFileSync(value.epochFile, original);
  writeState(value, { ...baseState(), app: { ...baseState().app, InvocationID: "invalid" } });
  assert.match(run(value, ["authorize-next"]).stderr, /invocation_id_invalid/);
  writeState(value, baseState());
  const accepted = run(value, ["authorize-next"], {
    BOBY_RESET_EPOCH_UID: String(process.getuid!()), BOBY_RESET_EPOCH_GID: String(process.getgid!()), PATH: undefined,
  });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(existsSync(join(value.gateRoot, "authorized", "gate.json")), true);
});

test("les reçus invalides ou hors chronologie ferment l'admission sans modifier les preuves", () => {
  const value = preparedReset();
  const appId = "b".repeat(32);
  writeState(value, {
    app: { InvocationID: appId, ActiveState: "active", Result: "success" },
    docker: { InvocationID: NEW_DOCKER_ID, ActiveState: "active", Result: "success" },
  });
  writeEpoch(value, NEW_DOCKER_ID);
  assert.equal(run(value, ["validate-app-health", `--boby-invocation=${appId}`], { INVOCATION_ID: RESET_ID }).status, 0);
  assert.equal(run(value, ["finalize"], { INVOCATION_ID: RESET_ID, SERVICE_RESULT: "success", EXIT_CODE: "exited", EXIT_STATUS: "0" }).status, 0);
  const cases: Array<[string, (body: any) => string, string]> = [
    ["intent", () => "invalid\n", "durable_receipt_unreadable"],
    ["intent", (body) => JSON.stringify({ ...body, authorization: { ...body.authorization, authorization_id: "f".repeat(32) } }) + "\n", "durable_receipt_identity_invalid"],
    ["intent", (body) => JSON.stringify({ ...body, recorded_boottime_ms: body.authorization.expires_boottime_ms }) + "\n", "durable_receipt_schema_invalid"],
    ["started", (body) => JSON.stringify({ ...body, recorded_boottime_ms: body.authorization.issued_boottime_ms - 1 }) + "\n", "durable_receipt_schema_invalid"],
    ["health", (body) => JSON.stringify({ ...body, dwell_ms: 10_001 }) + "\n", "durable_receipt_schema_invalid"],
    ["health", (body) => JSON.stringify({ ...body, observed_boottime_ms: body.authorization.issued_boottime_ms - 1 }) + "\n", "durable_receipt_causality_invalid"],
    ["outcome", (body) => JSON.stringify({ ...body, finalized_at: "invalid" }) + "\n", "durable_receipt_schema_invalid"],
    ["outcome", (body) => JSON.stringify({ ...body, post_identity: { status: "unknown" } }) + "\n", "durable_receipt_schema_invalid"],
  ];
  for (const [kind, change, reason] of cases) {
    const name = readdirSync(value.receiptRoot).find((entry) => entry.endsWith(`.${kind}.json`))!;
    const path = join(value.receiptRoot, name);
    const original = readFileSync(path, "utf8");
    const changed = change(JSON.parse(original));
    writeFileSync(path, changed);
    const result = run(value, ["reconcile-boot"]);
    assert.equal(result.status, 1, kind);
    assert.equal(JSON.parse(result.stderr).reason, reason, kind);
    assert.equal(readFileSync(path, "utf8"), changed);
    assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
    writeFileSync(path, original);
  }
  const accepted = run(value, ["reconcile-boot"]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(readFileSync(join(value.bootRoot, "clean.json"), "utf8")).claims_count, 1);
});

test("un claim consommé illisible ou altéré interdit une finalisation positive", () => {
  const value = preparedReset();
  const claims = join(value.receiptRoot, "claims-v1");
  const path = join(claims, readdirSync(claims)[0]!, "claim.json");
  const original = readFileSync(path, "utf8");
  const claim = JSON.parse(original);
  for (const [body, mode, reason] of [
    ["", 0o600, "claim_file_policy_invalid"],
    [original, 0o640, "claim_file_policy_invalid"],
    ["invalid\n", 0o600, "claim_unreadable"],
    [JSON.stringify({ ...claim, claimed_boot_id: "foreign" }) + "\n", 0o600, "claim_identity_invalid"],
  ] as const) {
    writeFileSync(path, body);
    chmodSync(path, mode);
    const result = run(value, ["finalize"], { INVOCATION_ID: RESET_ID });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, reason);
    assert.equal(readFileSync(path, "utf8"), body);
    assert.equal(existsSync(join(value.gateRoot, "spent", RESET_ID)), false);
    assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  }
  writeFileSync(path, original);
  chmodSync(path, 0o600);
  assert.equal(run(value, ["finalize"], { INVOCATION_ID: RESET_ID }).status, 0);
});

test("une transaction sans started reste clôturée jusqu'à résolution explicite après arrêt", () => {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const token = JSON.parse(readFileSync(join(value.gateRoot, "consumed", RESET_ID, "gate.json"), "utf8"));
  assert.match(run(value, ["reconcile-boot"]).stderr, /reset_transaction_unresolved/);
  const args = ["resolve-interrupted", `--authorization-id=${token.authorization_id}`, "--acknowledge-quarantine"];
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "failed", Result: "signal" },
    docker: baseState().docker,
    reset: { InvocationID: RESET_ID, ActiveState: "active", Result: "success" },
  });
  assert.match(run(value, args).stderr, /reset_transaction_still_running/);
  assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  markAppFailed(value);
  const resolved = run(value, args);
  assert.equal(resolved.status, 0, resolved.stderr);
  const receipt = JSON.parse(readFileSync(JSON.parse(resolved.stdout).result, "utf8"));
  assert.equal(receipt.classification, "aborted_before_started");
  assert.equal(receipt.source_hashes.started, null);
  assert.match(receipt.source_hashes.intent, /^[a-f0-9]{64}$/);
  assert.equal(run(value, ["reconcile-boot"]).status, 0);
});

test("les répertoires absents ou mal protégés ne peuvent porter une autorisation", () => {
  const value = fixture();
  const missing = run(value, ["validate-docker-epoch", `--docker-invocation=${DOCKER_ID}`], { INVOCATION_ID: RESET_ID });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stderr).reason, "directory_missing");
  chmodSync(value.gateRoot, 0o755);
  const invalid = run(value, ["authorize-next"]);
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stderr).reason, "directory_policy_invalid");
  assert.equal(existsSync(join(value.gateRoot, "authorized")), false);
  chmodSync(value.gateRoot, 0o700);
  assert.equal(run(value, ["authorize-next"]).status, 0);
});

test("la quarantaine exige son contexte OnFailure et la preuve effective de l'arrêt", () => {
  const value = fixture();
  const state = { ...baseState(), reset: { InvocationID: RESET_ID, ActiveState: "failed", Result: "exit-code" } };
  writeState(value, state);
  const context = { INVOCATION_ID: "7".repeat(32), MONITOR_UNIT: "fixture-reset.service",
    MONITOR_INVOCATION_ID: RESET_ID, MONITOR_SERVICE_RESULT: "exit-code", PATH: undefined };
  for (const missing of ["MONITOR_UNIT", "MONITOR_INVOCATION_ID", "MONITOR_SERVICE_RESULT"]) {
    const result = run(value, ["quarantine-after-failure"], { ...context, [missing]: undefined });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "reset_failure_not_observed");
    assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "active");
  }
  const binary = value.env.BOBY_RESET_SYSTEMCTL_BIN!;
  const original = readFileSync(binary, "utf8");
  for (const code of [1, 0]) {
    writeFileSync(binary, original.replace('const unit = process.argv[3];',
      `if (process.argv[2] === "stop") process.exit(${code});\nconst unit = process.argv[3];`));
    const result = run(value, ["quarantine-after-failure"], context);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "app_quarantine_failed");
    assert.equal(existsSync(join(value.bootRoot, "clean.json")), false);
  }
  writeFileSync(binary, original);
  for (const invocation of [undefined, RESET_ID]) {
    writeState(value, state);
    const result = run(value, ["quarantine-after-failure"], { ...context, INVOCATION_ID: invocation });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).reason, "quarantine_invocation_id_invalid");
    assert.equal(JSON.parse(readFileSync(value.stateFile, "utf8")).app.ActiveState, "inactive");
    assert.equal(readdirSync(value.receiptRoot).some((name) => name.startsWith("quarantine-")), false);
  }
  const accepted = run(value, ["quarantine-after-failure"], context);
  assert.equal(accepted.status, 0, accepted.stderr);
  const receipt = JSON.parse(readFileSync(JSON.parse(accepted.stdout).result, "utf8"));
  assert.equal(receipt.app_active_state, "inactive");
  assert.equal(receipt.quarantine_invocation_id, context.INVOCATION_ID);
});
