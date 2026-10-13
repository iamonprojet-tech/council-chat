// Chemins hôte réels de `executor.ts` non exercés par `executor.test.ts` :
// profil claude, annulation, délai dépassé, échec de processus, admissions
// fermées, et la décision sur un run sandbox déjà en base (héritage).
//
// Chaque scénario tourne dans un vrai processus Node avec une vraie base
// SQLite jetable et un faux binaire d'agent : rien n'est simulé côté executor.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { linuxOnly } from "./test_helpers/linux_only.ts";
const LINUX_SPAWN = linuxOnly("spawn direct de l'agent (macOS l'enveloppe dans /usr/bin/caffeinate)");

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

interface Fixture {
  root: string;
  project: string;
  bin: string;
  audit: string;
}

function fixture(prefix: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const project = join(root, "project");
  const bin = join(root, "bin");
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(bin, { mode: 0o700 });
  return { root, project, bin, audit: join(root, "audit.jsonl") };
}

function agent(fx: Fixture, name: string, body: string): string {
  const path = join(fx.bin, name);
  // Interpréteur = le node courant (pas `/usr/bin/node`, absent hors Linux).
  writeFileSync(path, `#!${process.execPath}\n${body}`, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

/** Exécute un script worker dans le vrai runtime serveur et rend la preuve JSON. */
function runWorker(
  fx: Fixture,
  lines: string[],
  extraEnv: Record<string, string> = {},
): Record<string, unknown> {
  const env: Record<string, string> = {
    PATH: `${fx.bin}:/usr/bin:/bin`,
    HOME: fx.root,
    // BOBY-AUDIT-0009 : `cwd` = racine du dépôt et environnement fermé —
    // sans racine explicite, cet enfant écrivait dans `<dépôt>/data`.
    BOBY_DATA_ROOT: fx.root,
    NODE_ENV: "test",
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(fx.root, "executor.sqlite"),
    BOBY_LOG_DIR: join(fx.root, "logs"),
    BOBY_AUDIT_JSONL_PATH: fx.audit,
    BOBY_KEYCHAIN_FILE: join(fx.root, "keychain.json"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...extraEnv,
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", lines.join("\n"),
  ], { cwd: REPO_ROOT, encoding: "utf8", env, timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_PROOF "));
  assert.ok(line, result.stdout);
  return JSON.parse(line.slice("BOBY_PROOF ".length)) as Record<string, unknown>;
}

/** Prélude commun : conversation + work order approuvé + racine autorisée. */
function approvedWorkOrder(fx: Fixture, executor: "codex" | "claude-code"): string[] {
  return [
    "const db = await import('./src/server/db.ts');",
    "const ex = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(fx.project)};`,
    "const conversation = db.createConversation('host paths', 'direct');",
    "const wo = db.insertWorkOrder(conversation.id, {",
    "  project_name: 'fixture', project_path: project, goal: 'LONG chemin hôte réel',",
    `  executor: ${JSON.stringify(executor)},`,
    "  tasks: ['écrire'], constraints: ['local'], files_to_create: ['result.txt'], files_to_modify: [],",
    "  acceptance_criteria: ['result.txt existe'], risk_level: 'low', requires_human_approval: true,",
    "  isolation: 'host',",
    "});",
    "if (!db.decideWorkOrder(wo.id, 'approved')) throw new Error('approval fixture refusée');",
    "ex.addAllowedRoot(project);",
  ];
}

test("profil claude : commande, flux sans retour ligne tronqué, contre-revue codex", () => {
  const fx = fixture("boby-exec-claude-profile-");
  // L'agent claude écrit un bloc > 8 Kio SANS retour ligne : c'est le seul
  // chemin qui vide le tampon de flux par troncature (et non par ligne).
  const claude = agent(fx, "claude-fixture", `
const fs = require("node:fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  fs.writeFileSync("result.txt", input.includes("CHEMIN EFFECTIF") ? "claude-ok\\n" : "bad\\n");
  process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [
    { type: "text", text: "bloc texte" },
    { type: "tool_use", name: "Write" },
    { type: "tool_result" },
    { type: "image" },
  ] } }) + "\\n");
  process.stdout.write("pas-du-json\\n");
  process.stdout.write("{ ceci n'est pas du json }\\n");
  process.stdout.write(JSON.stringify({ type: "result", result: "fini" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "system" }) + "\\n");
  process.stdout.write("z".repeat(9000));
});
`);
  const codex = agent(fx, "codex-fixture", `
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "agent_message", text: "VERDICT: PASS" }) + "\\n");
});
`);
  try {
    const proof = runWorker(fx, [
      ...approvedWorkOrder(fx, "claude-code"),
      "ex.setAutoVerify(true);",
      "const seen = [];",
      "let done = false, message = false;",
      "const started = await ex.startExecution(wo.id, (event) => {",
      "  if (event.type === 'executor.log') seen.push(event.line);",
      "  if (event.type === 'executor.status' && event.status === 'done') done = true;",
      "  if (event.type === 'message.created') message = true;",
      "});",
      "if (!started.ok || !started.run) throw new Error(started.error ?? 'run non créé');",
      "await ex.awaitActiveRunsDrain();",
      "const deadline = Date.now() + 20000;",
      "while ((!done || !message) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));",
      "const run = db.getRun(started.run.id);",
      "const judge = db.listMessages(conversation.id).find((m) => m.role === 'judge');",
      "console.log('BOBY_PROOF ' + JSON.stringify({",
      "  status: run?.status, exit: run?.exit_code,",
      "  streamTruncated: seen.some((l) => l.startsWith('z'.repeat(64)) && /tronqu/.test(l)),",
      "  toolLine: seen.some((l) => /→ outil : Write/.test(l)),",
      "  toolResult: seen.some((l) => /← résultat d'outil/.test(l)),",
      "  resultLine: seen.some((l) => /=== Résultat ===/.test(l)),",
      "  rawLine: seen.some((l) => l === 'pas-du-json'),",
      "  brokenJson: seen.some((l) => /ceci n'est pas du json/.test(l)),",
      "  judgeName: judge ? judge.author_name : null,",
      "}));",
    ], { CLAUDE_CLI: claude, CODEX_CLI: codex });

    assert.equal(proof.status, "done");
    assert.equal(proof.exit, 0);
    // Le tampon stdout est vidé par troncature, pas par fin de ligne : seul ce
    // chemin peut diffuser une ligne de « z » qui n'a jamais vu de « \n ».
    assert.equal(proof.streamTruncated, true);
    // Le formateur stream-json de claude est bien branché sur le vrai flux.
    assert.equal(proof.toolLine, true);
    assert.equal(proof.toolResult, true);
    assert.equal(proof.resultLine, true);
    assert.equal(proof.rawLine, true);
    assert.equal(proof.brokenJson, true);
    // Contre-revue par l'AUTRE moteur : codex relit et rend son verdict.
    assert.equal(proof.judgeName, "Vérification — Codex [PASS ✓]");
    assert.equal(readFileSync(join(fx.project, "result.txt"), "utf8"), "claude-ok\n");
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("annulation d'un run hôte : l'arbre de processus est tué et le run finit en erreur", () => {
  const fx = fixture("boby-exec-cancel-");
  const codex = agent(fx, "codex-fixture", `
process.stdout.write("agent-demarre\\n");
process.stdin.resume();
setTimeout(() => process.exit(0), 30000);
`);
  try {
    const proof = runWorker(fx, [
      ...approvedWorkOrder(fx, "codex"),
      "ex.setAutoVerify(false);",
      "let started_ = null, running = false;",
      "started_ = await ex.startExecution(wo.id, (event) => {",
      "  if (event.type === 'executor.status' && event.status === 'running') running = true;",
      "});",
      "if (!started_.ok || !started_.run) throw new Error(started_.error ?? 'run non créé');",
      "const runId = started_.run.id;",
      "const deadline = Date.now() + 10000;",
      "while (!running && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));",
      "const unknown = ex.cancelExecution('run-inconnu');",
      "const cancelled = ex.cancelExecution(runId);",
      "await ex.awaitActiveRunsDrain();",
      "const run = db.getRun(runId);",
      "console.log('BOBY_PROOF ' + JSON.stringify({",
      "  unknownOk: unknown.ok, unknownError: unknown.error ?? null,",
      "  cancelledOk: cancelled.ok, status: run?.status, active: ex.getActiveRunCount(),",
      "}));",
    ], { CODEX_CLI: codex });

    assert.equal(proof.unknownOk, false);
    assert.match(String(proof.unknownError), /Aucune exécution active/);
    assert.equal(proof.cancelledOk, true);
    // Le processus tué ne rend pas 0 : le run est marqué en erreur, pas "done".
    assert.equal(proof.status, "error");
    assert.equal(proof.active, 0);
    assert.match(readFileSync(fx.audit, "utf8"), /executor\.run\.cancel/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("délai dépassé : l'agent est tué, le run est en erreur et l'audit porte timedOut", () => {
  const fx = fixture("boby-exec-timeout-");
  const codex = agent(fx, "codex-fixture", `
process.stdin.resume();
setTimeout(() => process.exit(0), 30000);
`);
  try {
    const proof = runWorker(fx, [
      ...approvedWorkOrder(fx, "codex"),
      "ex.setAutoVerify(false);",
      "const seen = [];",
      "let finished = false;",
      "const started = await ex.startExecution(wo.id, (event) => {",
      "  if (event.type === 'executor.log') seen.push(event.line);",
      "  if (event.type === 'executor.status' && (event.status === 'error' || event.status === 'done')) finished = true;",
      "});",
      "if (!started.ok || !started.run) throw new Error(started.error ?? 'run non créé');",
      "await ex.awaitActiveRunsDrain();",
      "const deadline = Date.now() + 10000;",
      "while (!finished && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));",
      "const run = db.getRun(started.run.id);",
      "console.log('BOBY_PROOF ' + JSON.stringify({",
      "  status: run?.status,",
      "  timeoutLogged: seen.some((l) => /Délai dépassé/.test(l)),",
      "  finalLine: seen.some((l) => /\\(timeout\\)/.test(l)),",
      "}));",
    ], { CODEX_CLI: codex, EXECUTOR_TIMEOUT_MS: "400" });

    assert.equal(proof.status, "error");
    assert.equal(proof.timeoutLogged, true);
    assert.equal(proof.finalLine, true);
    const events = readFileSync(fx.audit, "utf8");
    assert.match(events, /"timedOut":true/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("binaire d'agent absent : l'erreur de processus est journalisée, le run finit en erreur", LINUX_SPAWN, () => {
  const fx = fixture("boby-exec-spawn-error-");
  try {
    const proof = runWorker(fx, [
      ...approvedWorkOrder(fx, "codex"),
      "ex.setAutoVerify(false);",
      "const seen = [];",
      "let finished = false;",
      "const started = await ex.startExecution(wo.id, (event) => {",
      "  if (event.type === 'executor.log') seen.push(event.line);",
      "  if (event.type === 'executor.status' && event.status === 'error') finished = true;",
      "});",
      "if (!started.ok || !started.run) throw new Error(started.error ?? 'run non créé');",
      "await ex.awaitActiveRunsDrain();",
      "const deadline = Date.now() + 10000;",
      "while (!finished && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));",
      "const run = db.getRun(started.run.id);",
      "console.log('BOBY_PROOF ' + JSON.stringify({",
      "  status: run?.status, exit: run?.exit_code,",
      "  processError: seen.some((l) => /Erreur processus/.test(l)),",
      "}));",
    ], { CODEX_CLI: join(fx.bin, "binaire-absent-volontairement") });

    assert.equal(proof.processError, true);
    assert.equal(proof.status, "error");
    assert.equal(proof.exit, null);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("admissions fermées : aucune nouvelle exécution n'est admise après l'arrêt de sécurité", () => {
  const fx = fixture("boby-exec-admissions-");
  try {
    const proof = runWorker(fx, [
      ...approvedWorkOrder(fx, "codex"),
      "ex.closeExecutionAdmissions();",
      "const refused = await ex.startExecution(wo.id, () => {});",
      "await ex.awaitActiveRunsDrain();",
      "console.log('BOBY_PROOF ' + JSON.stringify({",
      "  ok: refused.ok, error: refused.error ?? null, active: ex.getActiveRunCount(),",
      "}));",
    ]);

    assert.equal(proof.ok, false);
    assert.match(String(proof.error), /Runtime en arrêt de sécurité/);
    assert.equal(proof.active, 0);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("décision sur un run sandbox hérité : merge prouvé, refus TOCTOU, rejet nettoyé", () => {
  const fx = fixture("boby-exec-decide-");
  try {
    const proof = runWorker(fx, [
      "const { execFileSync } = await import('node:child_process');",
      "const db = await import('./src/server/db.ts');",
      "const ex = await import('./src/server/executor.ts');",
      "const gs = await import('./src/server/sandbox/git_sandbox.ts');",
      "const { writeFileSync } = await import('node:fs');",
      "const { join } = await import('node:path');",
      `const project = ${JSON.stringify(fx.project)};`,
      "const git = (...args) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' });",
      "execFileSync('git', ['init', '-q', '-b', 'main', project]);",
      "git('config', 'user.email', 'fixture@boby.local');",
      "git('config', 'user.name', 'Fixture');",
      "writeFileSync(join(project, 'base.txt'), 'base\\n');",
      "git('add', '-A'); git('commit', '-q', '-m', 'base');",
      "ex.addAllowedRoot(project);",
      "const conversation = db.createConversation('decide', 'direct');",
      // Deux runs sandbox hérités, chacun avec son propre worktree réel.
      "const mkRun = (goal) => {",
      "  const wo = db.insertWorkOrder(conversation.id, {",
      "    project_name: 'fixture', project_path: project, goal, executor: 'codex',",
      "    tasks: ['t'], constraints: ['c'], files_to_create: [], files_to_modify: [],",
      "    acceptance_criteria: ['a'], risk_level: 'low', requires_human_approval: true, isolation: 'host',",
      "  });",
      "  db.decideWorkOrder(wo.id, 'approved');",
      "  return db.consumeAndCreateRun(wo.id, 'codex', project);",
      "};",
      "const seed = (run, opts) => {",
      "  const branch = gs.createSandboxWorktree(project, run.work_order_id);",
      "  writeFileSync(join(branch.worktreePath, 'agent.txt'), 'agent\\n');",
      "  const headSha = gs.autoCommitWorktree(branch, 'sandbox: fixture');",
      "  const files = gs.listChangedFiles(branch.worktreePath, branch.baseSha);",
      "  db.updateRun(run.id, { status: 'review', sandbox_json: JSON.stringify({",
      "    branch: { ...branch, headSha }, headSha: opts.headSha === null ? null : headSha,",
      "    diff: '', truncated: false, stats: { additions: 1, deletions: 0, filesChanged: 1 },",
      "    files, decidedAt: null, decision: opts.decision ?? null,",
      "  }) });",
      "  return { branch, headSha };",
      "};",
      "const proof = {};",
      // 1. run inexistant / mauvais statut / état illisible
      "proof.missingRun = ex.decideSandboxRun('run-absent', 'apply');",
      "const running = mkRun('LONG statut running');",
      "proof.wrongStatus = ex.decideSandboxRun(running.id, 'apply');",
      "db.updateRun(running.id, { status: 'review', sandbox_json: '{ pas du json' });",
      "proof.unreadable = ex.decideSandboxRun(running.id, 'apply');",
      "proof.state = ex.getSandboxState(running.id);",
      // 2. décision déjà prise
      "const decided = mkRun('LONG déjà décidé');",
      "seed(decided, { decision: 'applied' });",
      "proof.alreadyDecided = ex.decideSandboxRun(decided.id, 'apply');",
      // 3. apply sans SHA de référence : refus anti-TOCTOU
      "const noSha = mkRun('LONG sans sha');",
      "seed(noSha, { headSha: null });",
      "proof.noSha = ex.decideSandboxRun(noSha.id, 'apply');",
      // 4. apply réel : la branche est fusionnée dans le dépôt principal
      "const applied = mkRun('LONG appliqué');",
      "seed(applied, {});",
      "proof.applied = ex.decideSandboxRun(applied.id, 'apply');",
      "proof.appliedStatus = db.getRun(applied.id)?.status ?? null;",
      "proof.mergedFile = git('show', 'HEAD:agent.txt').trim();",
      // 5. discard réel : le worktree est nettoyé, rien n'entre dans le dépôt
      "const discarded = mkRun('LONG jeté');",
      "const seeded = seed(discarded, {});",
      "proof.discarded = ex.decideSandboxRun(discarded.id, 'discard');",
      "proof.discardedStatus = db.getRun(discarded.id)?.status ?? null;",
      "proof.worktrees = git('worktree', 'list').includes(seeded.branch.worktreePath);",
      // 6. chemin sorti de l'allowlist entre le lancement et la décision
      "const outside = mkRun('LONG hors allowlist');",
      "seed(outside, {});",
      "ex.removeAllowedRoot(project);",
      "proof.outside = ex.decideSandboxRun(outside.id, 'apply');",
      "console.log('BOBY_PROOF ' + JSON.stringify(proof));",
    ]);

    const missing = proof.missingRun as { ok: boolean; error: string };
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Run introuvable/);
    assert.match((proof.wrongStatus as { error: string }).error, /n'attend pas de décision/);
    assert.match((proof.unreadable as { error: string }).error, /État sandbox illisible/);
    assert.equal(proof.state, null);
    assert.match((proof.alreadyDecided as { error: string }).error, /Décision déjà prise \(applied\)/);
    assert.match((proof.noSha as { error: string }).error, /garde anti-TOCTOU/);

    assert.equal((proof.applied as { ok: boolean }).ok, true);
    assert.equal(proof.appliedStatus, "done");
    // Preuve d'effet réel : le fichier de l'agent est dans le dépôt principal.
    assert.equal(proof.mergedFile, "agent");

    assert.equal((proof.discarded as { ok: boolean }).ok, true);
    assert.equal(proof.discardedStatus, "error");
    // Preuve d'absence d'effet : le worktree jeté n'existe plus.
    assert.equal(proof.worktrees, false);

    assert.match((proof.outside as { error: string }).error, /hors allowlist/);
    const events = readFileSync(fx.audit, "utf8");
    assert.match(events, /executor\.sandbox\.applied/);
    assert.match(events, /executor\.sandbox\.discarded/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
