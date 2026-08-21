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

test("isolation sandbox : la cage reste fermée même armée, aucun run n'est créé", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-executor-cage-closed-"));
  const project = join(root, "project");
  mkdirSync(project, { mode: 0o700 });

  const worker = [
    "const { createConversation, decideWorkOrder, insertWorkOrder } = await import('./src/server/db.ts');",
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
    "  ok: started.ok, error: started.error ?? null, run: started.run ? 1 : 0, active: getActiveRunCount(),",
    "}));",
  ].join("\n");
  const audit = join(root, "audit.jsonl");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: root,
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
    assert.ok(line, result.stdout);
    const proof = JSON.parse(line.slice("BOBY_CAGE_FIXTURE ".length));
    assert.equal(proof.ok, false);
    assert.equal(proof.run, 0);
    assert.equal(proof.active, 0);
    assert.match(proof.error, /Cage WorkOrder indisponible avant consommation de l'approbation/);
    assert.match(proof.error, /frontière Docker lifecycle non migrée/);
    const events = readFileSync(audit, "utf8");
    assert.match(events, /security\.executor_cage_blocked/);
    assert.match(events, /lifecycle_unwired/);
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
  writeFileSync(codex, `#!/usr/bin/node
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
  writeFileSync(claude, `#!/usr/bin/node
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
    "console.log('BOBY_EXECUTOR_FIXTURE ' + JSON.stringify({ status: run?.status, activeBeforeDrain, activeAfterDrain, sawTruncation, sawDone, sawMessage, messages: messages.length }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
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
    assert.ok(line, result.stdout);
    const proof = JSON.parse(line.slice("BOBY_EXECUTOR_FIXTURE ".length));
    assert.deepEqual(proof, {
      status: "done",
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
