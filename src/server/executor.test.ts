import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  buildExecutorPrompt,
  buildExecutorSpawnCommand,
  isHostExecutorAllowed,
  verificationPath,
} from "./executor.ts";
import type { WorkOrder } from "./workorder.ts";

const WORK_ORDER: WorkOrder = {
  project_name: "audit",
  project_path: "/tmp/original-project",
  goal: "Créer README.md",
  executor: "codex",
  tasks: ["Créer le fichier"],
  constraints: ["Ne rien modifier ailleurs"],
  files_to_create: ["README.md"],
  files_to_modify: [],
  acceptance_criteria: ["README.md existe"],
  risk_level: "low",
  requires_human_approval: true,
  isolation: "sandbox",
};

test("buildExecutorPrompt: le chemin effectif sandbox remplace totalement le chemin original", () => {
  const prompt = buildExecutorPrompt(WORK_ORDER, "/tmp/sandbox-worktree");
  assert.match(prompt, /CHEMIN EFFECTIF : \/tmp\/sandbox-worktree/);
  assert.doesNotMatch(prompt, /\/tmp\/original-project/);
  assert.doesNotMatch(prompt, /validé manuellement par un humain/);
});

test("verificationPath: la revue sandbox lit le worktree, jamais le dépôt original", () => {
  assert.equal(verificationPath(WORK_ORDER, "/tmp/sandbox-worktree"), "/tmp/sandbox-worktree");
  assert.equal(verificationPath(WORK_ORDER, null), "/tmp/original-project");
});

test("buildExecutorSpawnCommand: Linux lance la commande directe", () => {
  const r = buildExecutorSpawnCommand("codex", ["exec"], {
    platform: "linux",
    caffeinateExists: false,
  });
  assert.deepEqual(r, { cmd: "codex", args: ["exec"], sleepProtected: false });
});

test("buildExecutorSpawnCommand: macOS garde caffeinate si disponible", () => {
  const r = buildExecutorSpawnCommand("claude", ["--print", "hi"], {
    platform: "darwin",
    caffeinateExists: true,
  });
  assert.equal(r.cmd, "/usr/bin/caffeinate");
  assert.deepEqual(r.args, ["-dimsu", "claude", "--print", "hi"]);
  assert.equal(r.sleepProtected, true);
});


test("isHostExecutorAllowed: autorise seulement les environnements de développement explicites", () => {
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "development" }), true);
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "test" }), true);
});

test("isHostExecutorAllowed: bloque tout environnement ambigu, même avec un ancien override", () => {
  assert.equal(isHostExecutorAllowed({}), false);
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "production" }), false);
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "staging" }), false);
  assert.equal(isHostExecutorAllowed({ NODE_ENV: "developement" }), false);
  assert.equal(
    isHostExecutorAllowed({
      NODE_ENV: "production",
      BOBY_EXECUTOR_ALLOW_HOST_IN_PROD: "1",
    }),
    false,
  );
});

test("isolation sandbox : frontière daemon non prouvée, approbation non consommée", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-cage-closed-"));
  const project = join(root, "project");
  mkdirSync(project, { mode: 0o700 });

  const worker = [
    "const { createConversation, decideWorkOrder, getWorkOrder, insertWorkOrder } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, getActiveRunCount, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('cage fermée', 'direct');",
    "const wo = insertWorkOrder(conversation.id, {",
    "  project_name: 'fixture', project_path: project, goal: 'LONG cage fermée', executor: 'codex',",
    "  tasks: ['écrire'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [],",
    "  acceptance_criteria: ['result.txt existe'], risk_level: 'low', requires_human_approval: true,",
    "  isolation: 'sandbox',",
    "});",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval fixture refusée');",
    "addAllowedRoot(project);",
    "const started = await startExecution(wo.id, () => {});",
    "console.log('BOBY_CAGE_FIXTURE ' + JSON.stringify({",
    "  ok: started.ok, error: started.error ?? null, run: started.run ? 1 : 0, active: getActiveRunCount(), status: getWorkOrder(wo.id)?.status,",
    "}));",
  ].join("\n");
  const audit = join(root, "audit.jsonl");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: audit,
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    // Cage explicitement armée : seule la frontière lifecycle doit fermer.
    BOBY_EXECUTOR_CAGE_ACTIVE: "1",
    OPENAI_API_KEY: "openai-fixture-not-a-key",
    ANTHROPIC_API_KEY: "anthropic-fixture-not-a-key",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_CAGE_FIXTURE "));
    assert.ok(line, JSON.stringify({
      status: result.status, signal: result.signal, error: result.error?.message,
      stdout: result.stdout, stderr: result.stderr,
    }));
    const proof = JSON.parse(line.slice("BOBY_CAGE_FIXTURE ".length));
    assert.equal(proof.ok, false);
    assert.equal(proof.run, 0);
    assert.equal(proof.active, 0);
    assert.equal(proof.status, "approved");
    assert.match(proof.error, /Cage WorkOrder indisponible avant consommation de l'approbation/);
    assert.match(proof.error, /daemon Docker dédié non exigé/);
    const events = readFileSync(audit, "utf8");
    assert.match(events, /security\.executor_cage_blocked/);
    assert.match(events, /daemon_boundary_unavailable/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isolation sandbox : exécution, revue RO et application restent derrière la décision", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-cage-flow-"));
  const project = join(root, "project");
  mkdirSync(project, { mode: 0o700 });
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: project, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(project, "README.md"), "base\n");
  git("add", "README.md");
  git("commit", "-qm", "base");

  const worker = [
    "const { writeFileSync, existsSync, readFileSync } = await import('node:fs');",
    "const { createConversation, decideWorkOrder, getRun, insertWorkOrder, listMessages } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, awaitActiveRunsDrain, decideSandboxRun, getSandboxState, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('cage flow', 'direct');",
    "const wo = insertWorkOrder(conversation.id, { project_name: 'fixture', project_path: project, goal: 'Créer result.txt', executor: 'codex', tasks: ['écrire'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [], acceptance_criteria: ['result.txt existe'], risk_level: 'low', requires_human_approval: true, isolation: 'sandbox' });",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée');",
    "addAllowedRoot(project); setAutoVerify(true);",
    "const calls = [];",
    "const preflights = [];",
    "const runCage = async (options) => {",
    "  calls.push({ kind: options.kind, executor: options.executor, aborted: options.signal?.aborted, path: options.worktreePath });",
    "  if (options.kind === 'agent') writeFileSync(options.worktreePath + '/result.txt', 'isolated-ok\\n');",
    "  options.onStdout?.(options.kind === 'agent' ? 'agent-ok\\n' : 'VERDICT: PASS\\n');",
    "  return { exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false, transportUnknown: false, transportUnknownKind: null, stdout: options.kind === 'agent' ? 'agent-ok\\n' : 'VERDICT: PASS\\n', stderr: '', invocation: 'fixture', workspaceChanged: options.kind === 'agent' };",
    "};",
    "const preflightCage = async (executor, options) => { preflights.push({ executor, autoReview: options.autoReview }); return { ok: true, probes: [{ ok: true, code: 'ready', reason: 'fixture', executor }] }; };",
    "const started = await startExecution(wo.id, () => {}, { preflightCage, runCage });",
    "if (!started.ok || !started.run) throw new Error(started.error ?? 'run absent');",
    "await awaitActiveRunsDrain();",
    "const before = getRun(started.run.id); const state = getSandboxState(started.run.id);",
    "const originalBefore = existsSync(project + '/result.txt');",
    "const decision = decideSandboxRun(started.run.id, 'apply');",
    "const after = getRun(started.run.id);",
    "console.log('BOBY_CAGE_FLOW ' + JSON.stringify({ before: before?.status, files: state?.files, originalBefore, decision, after: after?.status, result: readFileSync(project + '/result.txt', 'utf8'), preflights, calls: calls.map(({kind,executor,aborted}) => ({kind,executor,aborted})), messages: listMessages(conversation.id).length }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, JSON.stringify({
      status: result.status, signal: result.signal, error: result.error?.message,
      stdout: result.stdout, stderr: result.stderr,
    }));
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_CAGE_FLOW "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    const proof = JSON.parse(line.slice("BOBY_CAGE_FLOW ".length));
    assert.deepEqual(proof, {
      before: "review",
      files: ["result.txt"],
      originalBefore: false,
      decision: { ok: true },
      after: "done",
      result: "isolated-ok\n",
      preflights: [{ executor: "codex", autoReview: true }],
      calls: [
        { kind: "agent", executor: "codex", aborted: false },
        { kind: "reviewer", executor: "claude-code", aborted: false },
      ],
      messages: 1,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isolation sandbox : annuler pendant la revue interdit définitivement l'application", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-review-cancel-"));
  const project = join(root, "project");
  mkdirSync(project, { mode: 0o700 });
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: project, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(project, "README.md"), "base\n");
  git("add", "README.md");
  git("commit", "-qm", "base");

  const worker = [
    "const { writeFileSync, existsSync } = await import('node:fs');",
    "const { createConversation, decideWorkOrder, getRun, insertWorkOrder } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, awaitActiveRunsDrain, cancelExecution, decideSandboxRun, getActiveRunCount, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('cancel review', 'direct');",
    "const wo = insertWorkOrder(conversation.id, { project_name: 'fixture', project_path: project, goal: 'Créer result.txt', executor: 'codex', tasks: ['écrire'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [], acceptance_criteria: ['result.txt existe'], risk_level: 'low', requires_human_approval: true, isolation: 'sandbox' });",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée');",
    "addAllowedRoot(project); setAutoVerify(true);",
    "let reviewerStarted = false;",
    "const runCage = async (options) => {",
    "  if (options.kind === 'agent') {",
    "    writeFileSync(options.worktreePath + '/result.txt', 'isolated-ok\\n');",
    "    return { exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false, transportUnknown: false, transportUnknownKind: null, stdout: 'agent-ok\\n', stderr: '', invocation: 'fixture', workspaceChanged: true };",
    "  }",
    "  reviewerStarted = true;",
    "  await new Promise((resolve) => options.signal?.addEventListener('abort', resolve, { once: true }));",
    "  return { exitCode: null, signal: null, error: null, timedOut: false, cancelled: true, transportUnknown: false, transportUnknownKind: null, stdout: '', stderr: '', invocation: 'fixture' };",
    "};",
    "const preflightCage = async (executor) => ({ ok: true, probes: [{ ok: true, code: 'ready', reason: 'fixture', executor }] });",
    "const started = await startExecution(wo.id, () => {}, { preflightCage, runCage });",
    "if (!started.ok || !started.run) throw new Error(started.error ?? 'run absent');",
    "const deadline = Date.now() + 5000; while (!reviewerStarted && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));",
    "if (!reviewerStarted) throw new Error('reviewer non démarré');",
    "const cancelled = cancelExecution(started.run.id);",
    "await awaitActiveRunsDrain();",
    "const run = getRun(started.run.id);",
    "const apply = decideSandboxRun(started.run.id, 'apply');",
    "console.log('BOBY_REVIEW_CANCEL ' + JSON.stringify({ cancelled, status: run?.status, active: getActiveRunCount(), apply, originalChanged: existsSync(project + '/result.txt') }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_REVIEW_CANCEL "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    assert.deepEqual(JSON.parse(line.slice("BOBY_REVIEW_CANCEL ".length)), {
      cancelled: { ok: true },
      status: "error",
      active: 0,
      apply: { ok: false, error: "Ce run n'attend pas de décision (statut : error)." },
      originalChanged: false,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("exécution hôte de test : flux réel, budgets de logs et contre-revue sans fournisseur", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-host-flow-"));
  const project = join(root, "project");
  const bin = join(root, "bin");
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(bin, { mode: 0o700 });

  const codex = join(bin, "codex-fixture");
  // Interpréteur = le node courant (pas `/usr/bin/node`, absent hors Linux).
  writeFileSync(codex, `#!${process.execPath}
const fs = require("node:fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  if (process.argv.includes("read-only")) {
    process.stdout.write(JSON.stringify({ type: "agent_message", text: "VERDICT: PASS" }) + "\\n");
    return;
  }
  setTimeout(() => {
    fs.writeFileSync("result.txt", input.includes("CHEMIN EFFECTIF") ? "agent-ok\\n" : "bad-prompt\\n");
    process.stdout.write("x".repeat(9001) + "\\n");
    for (let i = 0; i < 540; i += 1) process.stdout.write("line-" + i + "-" + "y".repeat(1024) + "\\n");
    process.stderr.write("fixture-stderr\\n");
  }, 150);
});
`, { mode: 0o700 });
  chmodSync(codex, 0o700);

  const claude = join(bin, "claude-fixture");
  writeFileSync(claude, `#!${process.execPath}
process.stdin.resume();
process.stdin.on("end", () => process.stdout.write(JSON.stringify({ result: "VERDICT: PASS" }) + "\\n"));
`, { mode: 0o700 });
  chmodSync(claude, 0o700);

  const worker = [
    "const { createConversation, decideWorkOrder, getRun, insertWorkOrder, listMessages } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, awaitActiveRunsDrain, getActiveRunCount, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('executor fixture', 'direct');",
    "const wo = insertWorkOrder(conversation.id, {",
    "  project_name: 'fixture', project_path: project, goal: 'LONG créer result.txt', executor: 'codex',",
    "  tasks: ['écrire'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [],",
    "  acceptance_criteria: ['result.txt existe'], risk_level: 'low', requires_human_approval: true, isolation: 'host',",
    "});",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval fixture refusée');",
    "addAllowedRoot(project); setAutoVerify(true);",
    "let sawTruncation = false, sawDone = false, sawMessage = false;",
    "const started = await startExecution(wo.id, (event) => {",
    "  if (event.type === 'executor.log' && /tronqu/.test(event.line)) sawTruncation = true;",
    "  if (event.type === 'executor.status' && event.status === 'done') sawDone = true;",
    "  if (event.type === 'message.created') sawMessage = true;",
    "});",
    "if (!started.ok || !started.run) throw new Error(started.error ?? 'run non créé');",
    "const activeBeforeDrain = getActiveRunCount();",
    "await awaitActiveRunsDrain();",
    "const activeAfterDrain = getActiveRunCount();",
    "const deadline = Date.now() + 10000;",
    "while ((!sawDone || !sawMessage) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));",
    "const run = getRun(started.run.id);",
    "const messages = listMessages(conversation.id);",
    "const claudeConversation = createConversation('executor claude fixture', 'direct');",
    "const claudeWo = insertWorkOrder(claudeConversation.id, {",
    "  project_name: 'fixture', project_path: project, goal: 'vérifier le chemin claude', executor: 'claude-code',",
    "  tasks: ['tester'], constraints: ['local'], files_to_create: [], files_to_modify: [],",
    "  acceptance_criteria: ['sortie fixture'], risk_level: 'low', requires_human_approval: true, isolation: 'host',",
    "});",
    "if (!decideWorkOrder(claudeWo.id, 'approved')) throw new Error('approval claude refusée');",
    "const claudeStarted = await startExecution(claudeWo.id, () => {});",
    "if (!claudeStarted.ok || !claudeStarted.run) throw new Error(claudeStarted.error ?? 'run claude absent');",
    "await awaitActiveRunsDrain();",
    "const claudeRun = getRun(claudeStarted.run.id);",
    "console.log('BOBY_EXECUTOR_FIXTURE ' + JSON.stringify({ status: run?.status, claudeStatus: claudeRun?.status, activeBeforeDrain, activeAfterDrain, sawTruncation, sawDone, sawMessage, messages: messages.length }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    CODEX_CLI: codex,
    CLAUDE_CLI: claude,
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_EXECUTOR_FIXTURE "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    const proof = JSON.parse(line.slice("BOBY_EXECUTOR_FIXTURE ".length));
    assert.deepEqual(proof, {
      status: "done",
      claudeStatus: "done",
      activeBeforeDrain: 1,
      activeAfterDrain: 0,
      sawTruncation: true,
      sawDone: true,
      sawMessage: true,
      messages: 1,
    });
    assert.equal(readFileSync(join(project, "result.txt"), "utf8"), "agent-ok\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("exécution hôte : annulation, délai et erreur de spawn ferment proprement le run", () => {
  for (const scenario of ["cancel", "timeout", "spawn-error"]) {
    const root = mkdtempSync(join(tmpdir(), `boby-executor-host-${scenario}-`));
    const project = join(root, "project");
    const bin = join(root, "bin");
    mkdirSync(project, { mode: 0o700 });
    mkdirSync(bin, { mode: 0o700 });
    const cli = scenario === "spawn-error" ? join(bin, "absent-cli") : join(bin, "slow-cli");
    if (scenario !== "spawn-error") {
      writeFileSync(cli, `#!${process.execPath}\nprocess.stdin.resume(); setInterval(() => {}, 1000);\n`, { mode: 0o700 });
      chmodSync(cli, 0o700);
    }
    const worker = [
      "const { createConversation, decideWorkOrder, getRun, insertWorkOrder } = await import('./src/server/db.ts');",
      "const { addAllowedRoot, awaitActiveRunsDrain, cancelExecution, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
      `const project = ${JSON.stringify(project)};`,
      `const scenario = ${JSON.stringify(scenario)};`,
      "const conversation = createConversation('host fault ' + scenario, 'direct');",
      "const wo = insertWorkOrder(conversation.id, { project_name: 'fixture', project_path: project, goal: scenario, executor: 'codex', tasks: ['tester'], constraints: ['local'], files_to_create: [], files_to_modify: [], acceptance_criteria: ['arrêt propre'], risk_level: 'low', requires_human_approval: true, isolation: 'host' });",
      "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée');",
      "addAllowedRoot(project); setAutoVerify(false);",
      "const started = await startExecution(wo.id, () => {});",
      "if (!started.ok || !started.run) throw new Error(started.error ?? 'run absent');",
      "const cancelled = scenario === 'cancel' ? cancelExecution(started.run.id) : null;",
      "await awaitActiveRunsDrain();",
      "console.log('BOBY_HOST_FAULT ' + JSON.stringify({ scenario, cancelled, status: getRun(started.run.id)?.status }));",
    ].join("\n");
    const env: Record<string, string> = {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
      // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
      BOBY_DATA_ROOT: root,
      NODE_ENV: "test",
      NODE_NO_WARNINGS: "1",
      EXECUTOR_TIMEOUT_MS: "50",
      BOBY_DB_PATH: join(root, "executor.sqlite"),
      BOBY_LOG_DIR: join(root, "logs"),
      BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
      BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
      BOBY_GATEWAY_MASTER_KEY: "boby-executor-host-fault-never-production-0001",
      CODEX_CLI: cli,
    };
    if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
    const result = spawnSync(process.execPath, [
      "--experimental-strip-types", "--input-type=module", "-e", worker,
    ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 10_000 });
    try {
      assert.equal(result.status, 0, `${scenario}: ${result.stderr || result.stdout}`);
      const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_HOST_FAULT "));
      assert.ok(line, `${scenario}: ${result.stdout}`);
      const proof = JSON.parse(line.slice("BOBY_HOST_FAULT ".length));
      assert.equal(proof.scenario, scenario);
      assert.equal(proof.status, "error");
      if (scenario === "cancel") assert.equal(proof.cancelled.ok, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("les dépendances internes restent strictement réservées à NODE_ENV=test", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-injection-"));
  const worker = [
    "const { startExecution } = await import('./src/server/executor.ts');",
    "try {",
    "  await startExecution('absent', () => {}, { preflightCage: async () => ({ ok: true, probes: [] }) });",
    "  console.log('BOBY_INJECTION no-error');",
    "} catch (error) { console.log('BOBY_INJECTION ' + String(error)); }",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    NODE_ENV: "production",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /BOBY_INJECTION Error: Injection executor interne interdite hors tests\./);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sandbox : préflight Git refusé sans consommer l'approbation", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-git-preflight-"));
  const project = join(root, "not-a-repository");
  mkdirSync(project, { mode: 0o700 });
  const worker = [
    "const { createConversation, decideWorkOrder, getWorkOrder, insertWorkOrder } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('git preflight', 'direct');",
    "const wo = insertWorkOrder(conversation.id, { project_name: 'fixture', project_path: project, goal: 'Tester', executor: 'codex', tasks: ['tester'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [], acceptance_criteria: ['résultat'], risk_level: 'low', requires_human_approval: true, isolation: 'sandbox' });",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée');",
    "addAllowedRoot(project);",
    "const started = await startExecution(wo.id, () => {}, { preflightCage: async () => ({ ok: true, probes: [] }) });",
    "console.log('BOBY_GIT_PREFLIGHT ' + JSON.stringify({ started, status: getWorkOrder(wo.id)?.status }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 20_000 });
  try {
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_GIT_PREFLIGHT "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    const proof = JSON.parse(line.slice("BOBY_GIT_PREFLIGHT ".length));
    assert.equal(proof.started.ok, false);
    assert.match(proof.started.error, /préflight Git refusé/);
    assert.equal(proof.status, "approved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sandbox : nettoie les sorties vides, les erreurs agent et les revues en échec", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-sandbox-outcomes-"));
  const worker = [
    "const { mkdirSync, writeFileSync } = await import('node:fs');",
    "const { spawnSync } = await import('node:child_process');",
    "const { join } = await import('node:path');",
    "const { createConversation, decideWorkOrder, getRun, insertWorkOrder } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, awaitActiveRunsDrain, getSandboxState, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
    `const root = ${JSON.stringify(root)};`,
    "const initProject = (name) => {",
    "  const project = join(root, name); mkdirSync(project, { recursive: true });",
    "  const git = (...args) => { const r = spawnSync('git', args, { cwd: project, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };",
    "  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');",
    "  writeFileSync(join(project, 'README.md'), 'base\\n'); git('add', 'README.md'); git('commit', '-qm', 'base');",
    "  addAllowedRoot(project); return project;",
    "};",
    "const makeWorkOrder = (project, name) => {",
    "  const conversation = createConversation(name, 'direct');",
    "  const wo = insertWorkOrder(conversation.id, { project_name: name, project_path: project, goal: name, executor: 'codex', tasks: ['tester'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [], acceptance_criteria: ['résultat'], risk_level: 'low', requires_human_approval: true, isolation: 'sandbox' });",
    "  if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée'); return wo;",
    "};",
    "const preflightCage = async () => ({ ok: true, probes: [] });",
    "const ok = (overrides = {}) => ({ exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false, transportUnknown: false, transportUnknownKind: null, stdout: '', stderr: '', invocation: 'fixture', workspaceChanged: false, ...overrides });",
    "setAutoVerify(true); const outcomes = [];",
    "{ const project = initProject('no-change'); const wo = makeWorkOrder(project, 'no-change');",
    "  const started = await startExecution(wo.id, () => {}, { preflightCage, runCage: async () => ok() }); await awaitActiveRunsDrain();",
    "  outcomes.push({ name: 'no-change', status: getRun(started.run.id)?.status, sandbox: getSandboxState(started.run.id) }); }",
    "{ const project = initProject('agent-throws'); const wo = makeWorkOrder(project, 'agent-throws');",
    "  const started = await startExecution(wo.id, () => {}, { preflightCage, runCage: async () => { throw 'fixture cage throw'; } }); await awaitActiveRunsDrain();",
    "  outcomes.push({ name: 'agent-throws', status: getRun(started.run.id)?.status, sandbox: getSandboxState(started.run.id) }); }",
    "{ const project = initProject('agent-fails'); const wo = makeWorkOrder(project, 'agent-fails');",
    "  const started = await startExecution(wo.id, () => {}, { preflightCage, runCage: async () => ok({ exitCode: 9, signal: 'SIGTERM', error: new Error('agent boom'), timedOut: true, cancelled: true, transportUnknown: true, stdout: 'stdout sans callback\\n', stderr: 'stderr sans callback\\n' }) }); await awaitActiveRunsDrain();",
    "  outcomes.push({ name: 'agent-fails', status: getRun(started.run.id)?.status, sandbox: getSandboxState(started.run.id) }); }",
    "{ const project = initProject('review-fails'); const wo = makeWorkOrder(project, 'review-fails');",
    "  const runCage = async (options) => { if (options.kind === 'agent') { writeFileSync(join(options.worktreePath, 'result.txt'), 'changed\\n'); return ok({ stdout: 'agent ok\\n', workspaceChanged: true }); } return ok({ exitCode: 7, signal: 'SIGTERM', error: new Error('review boom'), timedOut: true, cancelled: true, transportUnknown: true }); };",
    "  const started = await startExecution(wo.id, () => {}, { preflightCage, runCage }); await awaitActiveRunsDrain();",
    "  outcomes.push({ name: 'review-fails', status: getRun(started.run.id)?.status, sandbox: getSandboxState(started.run.id) }); }",
    "console.log('BOBY_SANDBOX_OUTCOMES ' + JSON.stringify(outcomes));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", worker,
  ], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 30_000 });
  try {
    assert.equal(result.status, 0, JSON.stringify({
      status: result.status, signal: result.signal, error: result.error?.message,
      stdout: result.stdout, stderr: result.stderr,
    }));
    const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_SANDBOX_OUTCOMES "));
    assert.ok(line, JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
    assert.deepEqual(JSON.parse(line.slice("BOBY_SANDBOX_OUTCOMES ".length)), [
      { name: "no-change", status: "done", sandbox: null },
      { name: "agent-throws", status: "error", sandbox: null },
      { name: "agent-fails", status: "error", sandbox: null },
      { name: "review-fails", status: "error", sandbox: null },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
