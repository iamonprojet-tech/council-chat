// Copie isolée sur abonnement (`BOBY_EXECUTOR_HOST_WORKTREE=1`) : le CLI de l'utilisateur
// tourne sur l'hôte dans un worktree jetable, sans cage ni clé API. Le projet d'origine ne
// change qu'après la décision humaine, et le mode ne s'active que côté serveur.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { HOST_WORKTREE_CLAUDE_ARGS, HOST_WORKTREE_CODEX_ARGS, hostWorktreeAvailable, hostWorktreeEnabled, initEmptyProjectRepo } from "./executor.ts";

test("hostWorktreeEnabled : opt-in serveur explicite, jamais avec le daemon dédié (VPS)", () => {
  assert.equal(hostWorktreeEnabled({}), false);
  assert.equal(hostWorktreeEnabled({ BOBY_EXECUTOR_HOST_WORKTREE: "true" }), false);
  assert.equal(hostWorktreeEnabled({ BOBY_EXECUTOR_HOST_WORKTREE: "1" }), true);
  assert.equal(hostWorktreeEnabled({ BOBY_EXECUTOR_HOST_WORKTREE: "1", BOBY_DOCKER_REQUIRE_DEDICATED: "1" }), false);
});

test("arguments durcis : sans eux les règles perso de Claude et /tmp pour Codex fuient (mesuré)", () => {
  assert.ok(HOST_WORKTREE_CLAUDE_ARGS.includes("--safe-mode"));
  assert.ok(HOST_WORKTREE_CLAUDE_ARGS.join(" ").includes("--disallowedTools Bash"));
  assert.ok(HOST_WORKTREE_CODEX_ARGS.includes("sandbox_workspace_write.exclude_slash_tmp=true"));
  assert.ok(HOST_WORKTREE_CODEX_ARGS.includes("sandbox_workspace_write.exclude_tmpdir_env_var=true"));
});

function runFlow(flag: boolean): { status: number | null; proof: Record<string, unknown> | null; trace: string; project: string; root: string } {
  // realpath : sous macOS /var est un lien, et la racine des worktrees doit être canonique.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-executor-host-worktree-")));
  const project = join(root, "project");
  const bin = join(root, "bin");
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(bin, { mode: 0o700 });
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

  // Faux Codex : écrit dans son cwd et consigne ses arguments ; relecteur = faux Claude.
  const codex = join(bin, "codex-fixture");
  writeFileSync(codex, `#!${process.execPath}
const fs = require("node:fs");
process.stdin.resume();
process.stdin.on("end", () => {
  fs.writeFileSync("site.txt", "copie-isolee\\n");
  fs.writeFileSync(${JSON.stringify(join(root, "argv.json"))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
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
    "const { existsSync } = await import('node:fs');",
    "const { createConversation, decideWorkOrder, getRun, getWorkOrder, insertWorkOrder } = await import('./src/server/db.ts');",
    "const { addAllowedRoot, awaitActiveRunsDrain, decideSandboxRun, getSandboxState, setAutoVerify, startExecution } = await import('./src/server/executor.ts');",
    `const project = ${JSON.stringify(project)};`,
    "const conversation = createConversation('copie isolée', 'direct');",
    "const wo = insertWorkOrder(conversation.id, { project_name: 'fixture', project_path: project, goal: 'Créer site.txt', executor: 'codex', tasks: ['écrire'], constraints: ['local'], files_to_create: ['site.txt'], files_to_modify: [], acceptance_criteria: ['site.txt existe'], risk_level: 'low', requires_human_approval: true, isolation: 'sandbox' });",
    "if (!decideWorkOrder(wo.id, 'approved')) throw new Error('approval refusée');",
    "addAllowedRoot(project); setAutoVerify(true);",
    "const started = await startExecution(wo.id, () => {});",
    "if (!started.ok || !started.run) { console.log('BOBY_HOST_WT ' + JSON.stringify({ started: false, error: started.error, woStatus: getWorkOrder(wo.id)?.status })); process.exit(0); }",
    "await awaitActiveRunsDrain();",
    "const before = getRun(started.run.id); const state = getSandboxState(started.run.id);",
    "const originalBefore = existsSync(project + '/site.txt');",
    "const decision = decideSandboxRun(started.run.id, 'apply');",
    "console.log('BOBY_HOST_WT ' + JSON.stringify({ started: true, before: before?.status, files: state?.files, originalBefore, decisionOk: decision.ok, originalAfter: existsSync(project + '/site.txt') }));",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`,
    HOME: root,
    BOBY_DATA_ROOT: root,
    // NODE_ENV absent (ni développement ni test) : l'exécution hôte directe reste fermée, seul
    // le mode testé joue. Coffre en fichier : jamais le Trousseau réel.
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
    NODE_NO_WARNINGS: "1",
    BOBY_DB_PATH: join(root, "executor.sqlite"),
    BOBY_LOG_DIR: join(root, "logs"),
    BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
    BOBY_GATEWAY_MASTER_KEY: "boby-executor-test-key-never-production-0001",
    XDG_CONFIG_HOME: join(root, "config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    CODEX_CLI: codex,
    CLAUDE_CLI: claude,
  };
  if (flag) env.BOBY_EXECUTOR_HOST_WORKTREE = "1";
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", worker],
    { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env, timeout: 30_000 });
  const line = result.stdout.split("\n").find((entry) => entry.startsWith("BOBY_HOST_WT "));
  return {
    status: result.status,
    proof: line ? JSON.parse(line.slice("BOBY_HOST_WT ".length)) as Record<string, unknown> : null,
    trace: result.stderr || result.stdout,
    project,
    root,
  };
}

test("mode actif : le CLI écrit dans le worktree, le projet ne change qu'après la décision", () => {
  const flow = runFlow(true);
  try {
    assert.equal(flow.status, 0, flow.trace);
    assert.deepEqual(flow.proof, {
      started: true,
      before: "review",
      files: ["site.txt"],
      originalBefore: false,
      decisionOk: true,
      originalAfter: true,
    }, flow.trace);
    const seen = JSON.parse(readFileSync(join(flow.root, "argv.json"), "utf8")) as { argv: string[]; cwd: string };
    assert.notEqual(seen.cwd, flow.project, "le CLI ne tourne jamais dans le projet lui-même");
    for (const arg of HOST_WORKTREE_CODEX_ARGS) assert.ok(seen.argv.includes(arg), `argument durci absent : ${arg}`);
    assert.ok(seen.argv.includes("workspace-write"));
  } finally {
    rmSync(flow.root, { recursive: true, force: true });
  }
});

test("mode inactif : refus avant toute exécution, approbation conservée", () => {
  const flow = runFlow(false);
  try {
    assert.equal(flow.status, 0, flow.trace);
    assert.equal(flow.proof?.started, false, flow.trace);
    assert.equal(flow.proof?.woStatus, "approved");
    assert.equal(existsSync(join(flow.project, "site.txt")), false);
    assert.equal(existsSync(join(flow.root, "argv.json")), false, "aucun CLI lancé");
  } finally {
    rmSync(flow.root, { recursive: true, force: true });
  }
});

test("dossier vide : dépôt initialisé avec un commit ; dossier déjà rempli ou déjà dépôt : intouché", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-executor-empty-project-")));
  try {
    const empty = join(root, "vide");
    mkdirSync(empty);
    assert.equal(initEmptyProjectRepo(empty), true);
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: empty, encoding: "utf8" });
    assert.equal(head.status, 0, head.stderr);
    assert.equal(initEmptyProjectRepo(empty), false, "déjà un dépôt");

    const filled = join(root, "rempli");
    mkdirSync(filled);
    writeFileSync(join(filled, "notes.txt"), "à moi\n");
    assert.equal(initEmptyProjectRepo(filled), false);
    assert.equal(existsSync(join(filled, ".git")), false, "un dossier rempli n'est jamais transformé en dépôt");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le mode n'est pas disponible là où le daemon dédié est exigé", () => {
  assert.equal(hostWorktreeAvailable({}), true);
  assert.equal(hostWorktreeAvailable({ BOBY_DOCKER_REQUIRE_DEDICATED: "1" }), false);
});
