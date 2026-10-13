// Chemins de `executor.ts` non couverts : décision demandée pendant qu'un run
// est encore actif, nettoyage sandbox impossible après merge et après rejet,
// et refus de l'exécution hôte hors développement/test.
//
// Chaque scénario tourne dans un vrai processus Node, avec une base SQLite
// jetable, un dépôt Git réel et un faux binaire d'agent : rien n'est simulé.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const SERVER = resolve(import.meta.dirname);

interface Fixture {
  root: string;
  cwd: string;
  project: string;
  bin: string;
  audit: string;
}

function fixture(prefix: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const cwd = join(root, "cwd");
  const project = join(root, "project");
  const bin = join(root, "bin");
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(bin, { mode: 0o700 });
  return { root, cwd, project, bin, audit: join(root, "audit.jsonl") };
}

function agent(fx: Fixture, name: string, body: string): string {
  const path = join(fx.bin, name);
  // Interpréteur = le node courant (pas `/usr/bin/node`, absent hors Linux).
  writeFileSync(path, `#!${process.execPath}\n${body}`, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

function runWorker(
  fx: Fixture,
  lines: string[],
  extraEnv: Record<string, string> = {},
): Record<string, unknown> {
  const env: Record<string, string> = {
    PATH: `${fx.bin}:/usr/bin:/bin`,
    HOME: fx.root,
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
  ], { cwd: fx.cwd, encoding: "utf8", env, timeout: 90_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_PROOF "));
  assert.ok(line, result.stdout);
  return JSON.parse(line.slice("BOBY_PROOF ".length)) as Record<string, unknown>;
}

const IMPORTS = [
  `const db = await import(${JSON.stringify(`${SERVER}/db.ts`)});`,
  `const ex = await import(${JSON.stringify(`${SERVER}/executor.ts`)});`,
  `const gs = await import(${JSON.stringify(`${SERVER}/sandbox/git_sandbox.ts`)});`,
];

test("décision sandbox refusée tant que le run n'est pas terminé", () => {
  const fx = fixture("boby-exec-decide-active-");
  // Agent lent : le run reste dans `activeRuns` le temps de demander la décision.
  agent(fx, "codex-fixture", `
const fs = require("node:fs");
process.stdin.resume();
process.stdin.on("end", () => {
  setTimeout(() => { fs.writeFileSync("result.txt", "agent-ok\\n"); }, 900);
});
`);
  try {
    const proof = runWorker(fx, [
      ...IMPORTS,
      `const project = ${JSON.stringify(fx.project)};`,
      "const conversation = db.createConversation('decide active', 'direct');",
      "const wo = db.insertWorkOrder(conversation.id, {",
      "  project_name: 'fixture', project_path: project, goal: 'LONG run encore actif',",
      "  executor: 'codex', tasks: ['écrire'], constraints: ['local'],",
      "  files_to_create: ['result.txt'], files_to_modify: [],",
      "  acceptance_criteria: ['result.txt existe'], risk_level: 'low',",
      "  requires_human_approval: true, isolation: 'host',",
      "});",
      "if (!db.decideWorkOrder(wo.id, 'approved')) throw new Error('approval fixture refusée');",
      "ex.addAllowedRoot(project);",
      "const started = await ex.startExecution(wo.id, () => {});",
      "if (!started.ok || !started.run) throw new Error(started.error ?? 'run non créé');",
      "const proof = { active: ex.getActiveRunCount() };",
      "proof.duringRun = ex.decideSandboxRun(started.run.id, 'apply');",
      "await ex.awaitActiveRunsDrain();",
      "proof.afterDrain = ex.getActiveRunCount();",
      "proof.status = db.getRun(started.run.id)?.status ?? null;",
      "console.log('BOBY_PROOF ' + JSON.stringify(proof));",
    ], { CODEX_CLI: join(fx.bin, "codex-fixture") });

    assert.equal(proof.active, 1);
    const during = proof.duringRun as { ok: boolean; error: string };
    assert.equal(during.ok, false);
    assert.match(during.error, /contre-revue isolée est encore en cours/);
    assert.equal(proof.afterDrain, 0);
    assert.equal(proof.status, "done");
    assert.equal(readFileSync(join(fx.project, "result.txt"), "utf8"), "agent-ok\n");
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("nettoyage sandbox impossible : le merge reste acquis, le rejet est refusé", () => {
  const fx = fixture("boby-exec-cleanup-fail-");
  try {
    const proof = runWorker(fx, [
      "const { execFileSync } = await import('node:child_process');",
      "const { chmodSync, writeFileSync } = await import('node:fs');",
      "const { join, resolve } = await import('node:path');",
      ...IMPORTS,
      `const project = ${JSON.stringify(fx.project)};`,
      "const git = (...args) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' });",
      "execFileSync('git', ['init', '-q', '-b', 'main', project]);",
      "git('config', 'user.email', 'fixture@boby.local');",
      "git('config', 'user.name', 'Fixture');",
      "writeFileSync(join(project, 'base.txt'), 'base\\n');",
      "git('add', '-A'); git('commit', '-q', '-m', 'base');",
      "ex.addAllowedRoot(project);",
      "const conversation = db.createConversation('cleanup fail', 'direct');",
      "const mkRun = (goal) => {",
      "  const wo = db.insertWorkOrder(conversation.id, {",
      "    project_name: 'fixture', project_path: project, goal, executor: 'codex',",
      "    tasks: ['t'], constraints: ['c'], files_to_create: [], files_to_modify: [],",
      "    acceptance_criteria: ['a'], risk_level: 'low', requires_human_approval: true,",
      "    isolation: 'host',",
      "  });",
      "  db.decideWorkOrder(wo.id, 'approved');",
      "  return db.consumeAndCreateRun(wo.id, 'codex', project);",
      "};",
      "const seed = (run) => {",
      "  const branch = gs.createSandboxWorktree(project, run.work_order_id);",
      "  writeFileSync(join(branch.worktreePath, 'agent.txt'), 'agent\\n');",
      "  const headSha = gs.autoCommitWorktree(branch, 'sandbox: fixture');",
      "  db.updateRun(run.id, { status: 'review', sandbox_json: JSON.stringify({",
      "    branch: { ...branch, headSha }, headSha,",
      "    diff: '', truncated: false, stats: { additions: 1, deletions: 0, filesChanged: 1 },",
      "    files: gs.listChangedFiles(branch.worktreePath, branch.baseSha),",
      "    decidedAt: null, decision: null,",
      "  }) });",
      "  return branch;",
      "};",
      "const applied = mkRun('LONG merge sans nettoyage');",
      "const appliedBranch = seed(applied);",
      "const discarded = mkRun('LONG rejet sans nettoyage');",
      "const discardedBranch = seed(discarded);",
      // La racine des worktrees sandbox devient non inscriptible : Git ne peut
      // plus détacher le worktree et le repli `rm -rf` échoue aussi.
      //
      // BOBY-AUDIT-0009 : on DEMANDE la racine au produit au lieu de la
      // re-dériver ici. La copie manuelle de la résolution (`BOBY_SANDBOXES_ROOT
      // ?? BOBY_DATA_ROOT ?? <cwd>/data`) a silencieusement divergé le jour où
      // `data_root.ts` a gagné un repli jetable : le test rendait alors
      // inscriptible un répertoire que le produit n'utilisait plus, et prouvait
      // le contraire de ce qu'il annonçait. Une seule source de vérité.
      `const dr = await import(${JSON.stringify(`${SERVER}/data_root.ts`)});`,
      "const sandboxes = dr.sandboxesRoot();",
      "const proof = {};",
      "chmodSync(sandboxes, 0o500);",
      "try {",
      "  proof.applied = ex.decideSandboxRun(applied.id, 'apply');",
      "  proof.discarded = ex.decideSandboxRun(discarded.id, 'discard');",
      "} finally { chmodSync(sandboxes, 0o700); }",
      "proof.appliedStatus = db.getRun(applied.id)?.status ?? null;",
      "proof.discardedStatus = db.getRun(discarded.id)?.status ?? null;",
      "proof.mergedFile = git('show', 'HEAD:agent.txt').trim();",
      "proof.appliedWorktree = appliedBranch.worktreePath;",
      "proof.discardedWorktree = discardedBranch.worktreePath;",
      "console.log('BOBY_PROOF ' + JSON.stringify(proof));",
    ]);

    // Le merge a bien atteint le dépôt : la décision reste acquise, mais le
    // nettoyage en attente est tracé pour que personne ne croie le worktree
    // supprimé.
    const applied = proof.applied as { ok: boolean; error?: string };
    assert.equal(applied.ok, true);
    assert.equal(applied.error, undefined);
    assert.equal(proof.appliedStatus, "done");
    assert.equal(proof.mergedFile, "agent");

    // Le rejet, lui, est refusé tant que la suppression n'est pas prouvée : le
    // run ne doit pas être marqué décidé sur un nettoyage imaginaire.
    const discarded = proof.discarded as { ok: boolean; error: string };
    assert.equal(discarded.ok, false);
    assert.match(discarded.error, /EACCES|permission|Nettoyage/i);
    assert.equal(proof.discardedStatus, "review");

    const events = readFileSync(fx.audit, "utf8");
    assert.match(events, /executor\.sandbox\.apply_cleanup_pending/);
    assert.match(events, /executor\.sandbox\.discard_cleanup_failed/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("exécution hôte refusée hors développement et hors test", () => {
  const fx = fixture("boby-exec-host-blocked-");
  try {
    const proof = runWorker(fx, [
      ...IMPORTS,
      `const project = ${JSON.stringify(fx.project)};`,
      "const conversation = db.createConversation('host blocked', 'direct');",
      "const wo = db.insertWorkOrder(conversation.id, {",
      "  project_name: 'fixture', project_path: project, goal: 'LONG hôte interdit',",
      "  executor: 'codex', tasks: ['t'], constraints: ['c'],",
      "  files_to_create: [], files_to_modify: [],",
      "  acceptance_criteria: ['a'], risk_level: 'low', requires_human_approval: true,",
      "  isolation: 'host',",
      "});",
      "if (!db.decideWorkOrder(wo.id, 'approved')) throw new Error('approval fixture refusée');",
      "ex.addAllowedRoot(project);",
      "const started = await ex.startExecution(wo.id, () => {});",
      "const proof = {",
      "  ok: started.ok, error: started.error ?? null, run: started.run ? 1 : 0,",
      "  active: ex.getActiveRunCount(), hostAllowed: ex.isHostExecutorAllowed(),",
      "};",
      "console.log('BOBY_PROOF ' + JSON.stringify(proof));",
    ], { NODE_ENV: "staging" });

    assert.equal(proof.hostAllowed, false);
    assert.equal(proof.ok, false);
    assert.equal(proof.run, 0);
    assert.equal(proof.active, 0);
    assert.match(proof.error as string, /Exécution directe sur l'hôte désactivée en production/);
    assert.match(proof.error as string, /Cage rootless/);
    assert.match(proof.error as string, /hors développement ou test/);
    assert.match(readFileSync(fx.audit, "utf8"), /security\.host_executor_blocked/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
