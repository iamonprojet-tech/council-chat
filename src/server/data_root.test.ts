// Anti-régression BOBY-AUDIT-0009 — isolation des données de test.
//
// Défaut d'origine : la suite de tests écrivait dans `<cwd>/data`
// (`council.sqlite`, `sandboxes/`, `logs/`). Lancée depuis le checkout de
// production, elle touchait le répertoire de données LIVE.
//
// Ces tests vérifient le contrat de `data_root.ts` ET, surtout, qu'un
// processus qui crée un worktree sandbox avec `BOBY_DATA_ROOT` défini ne
// dépose RIEN dans son répertoire courant. Le test est piloté par
// l'environnement, pas par l'implémentation : il échoue tant que les
// appelants résolvent leurs chemins depuis `process.cwd()`.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { dataPath, dataRoot, productionDataRoot, sandboxesRoot } from "./data_root.ts";

const REPO = resolve(import.meta.dirname, "..", "..");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("défaut production inchangé : <cwd>/data (hors lanceur de tests)", () => {
  // Vérifié dans un processus SANS NODE_TEST_CONTEXT : c'est la configuration
  // de production. Le repli jetable ne doit pas déplacer les données live.
  const probe = [
    `const m = await import(${JSON.stringify(join(REPO, "src/server/data_root.ts"))});`,
    `console.log(JSON.stringify({ root: m.dataRoot(), sbx: m.sandboxesRoot(), logs: m.dataPath("logs") }));`,
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: REPO,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_NO_WARNINGS: "1" },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1) as string);
  assert.equal(out.root, resolve(REPO, "data"));
  assert.equal(out.sbx, resolve(REPO, "data", "sandboxes"));
  assert.equal(out.logs, resolve(REPO, "data", "logs"));
});

test("enfant `node -e` sous NODE_ENV=test : racine jetable, jamais `<dépôt>/data`", () => {
  // BOBY-AUDIT-0009, second tour. NODE_TEST_CONTEXT ne franchit PAS la frontière
  // de processus : les suites lancent des enfants `node -e` à environnement
  // volontairement fermé (allowlist, pour prouver qu'aucun secret du parent ne
  // fuit), avec `cwd` = racine du dépôt. Ils retombaient donc sur `<dépôt>/data`.
  // Mesuré par la garde d'attribution du runner AVANT correctif :
  //   src/server            → data/sandboxes
  //   src/server/connectors → data/council.sqlite
  // Ce test échoue tant que `data_root.ts` ne reconnaît que `node --test`.
  const probe = [
    `const m = await import(${JSON.stringify(join(REPO, "src/server/data_root.ts"))});`,
    `console.log(JSON.stringify({ root: m.dataRoot(), sbx: m.sandboxesRoot() }));`,
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: REPO,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      NODE_NO_WARNINGS: "1",
      // Seul signal de test disponible : ni NODE_TEST_CONTEXT, ni racine explicite.
      NODE_ENV: "test",
      // macOS : tmpdir() dépend de TMPDIR ; sans lui l'enfant retomberait sur /tmp.
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1) as string);
  assert.notEqual(out.root, resolve(REPO, "data"), "l'enfant est retombé sur la racine du dépôt");
  assert.notEqual(out.sbx, resolve(REPO, "data", "sandboxes"));
  // Racine jetable CANONIQUE (realpath) : sous macOS tmpdir() est un alias de /private/….
  assert.ok(out.root.startsWith(realpathSync(tmpdir())), `racine de test hors tmp : ${out.root}`);
});

test("sous `node --test`, la racine par défaut est jetable et hors du dépôt", () => {
  withEnv({ BOBY_DATA_ROOT: undefined, BOBY_SANDBOXES_ROOT: undefined }, () => {
    const root = dataRoot();
    assert.notEqual(root, resolve(process.cwd(), "data"));
    assert.ok(root.startsWith(realpathSync(tmpdir())), `racine de test hors tmp : ${root}`);
    assert.equal(sandboxesRoot(), join(root, "sandboxes"));
    assert.equal(dataRoot(), root, "la racine jetable doit être stable dans le process");
  });
});

test("BOBY_DATA_ROOT déplace toute la racine de données", () => {
  withEnv({ BOBY_DATA_ROOT: "/tmp/boby-root-unit", BOBY_SANDBOXES_ROOT: undefined }, () => {
    assert.equal(dataRoot(), "/tmp/boby-root-unit");
    assert.equal(sandboxesRoot(), "/tmp/boby-root-unit/sandboxes");
    assert.equal(dataPath("audit.jsonl"), "/tmp/boby-root-unit/audit.jsonl");
  });
});

test("la racine de production explicite reste distincte du repli jetable de test", () => {
  withEnv({ BOBY_DATA_ROOT: undefined }, () => {
    assert.equal(productionDataRoot(), resolve(process.cwd(), "data"));
    assert.notEqual(productionDataRoot(), dataRoot());
  });
  withEnv({ BOBY_DATA_ROOT: "/tmp/boby-production-root-fixture" }, () => {
    assert.equal(productionDataRoot(), "/tmp/boby-production-root-fixture");
    assert.equal(productionDataRoot(), dataRoot());
  });
});

test("BOBY_SANDBOXES_ROOT prime sur BOBY_DATA_ROOT pour les worktrees", () => {
  withEnv({ BOBY_DATA_ROOT: "/tmp/boby-root-unit", BOBY_SANDBOXES_ROOT: "/tmp/boby-sbx-unit" }, () => {
    assert.equal(dataRoot(), "/tmp/boby-root-unit");
    assert.equal(sandboxesRoot(), "/tmp/boby-sbx-unit");
  });
});

test("une variable vide ou blanche ne masque pas la résolution normale", () => {
  withEnv({ BOBY_DATA_ROOT: "   ", BOBY_SANDBOXES_ROOT: "" }, () => {
    // Sous le lanceur de tests : repli jetable, jamais `<cwd>/data`.
    const root = dataRoot();
    assert.notEqual(root, resolve(process.cwd(), "data"));
    assert.equal(sandboxesRoot(), join(root, "sandboxes"));
  });
});

// Le coeur de l'anti-régression : effet observable sur le disque.
test("créer un worktree sandbox n'écrit rien dans <cwd>/data", { timeout: 120_000 }, () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "boby-cwd-")));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-dataroot-")));
  const project = realpathSync(mkdtempSync(join(tmpdir(), "boby-project-")));
  try {
    git(project, ["init", "-q", "-b", "main"]);
    git(project, ["config", "user.name", "Isolation Test"]);
    git(project, ["config", "user.email", "isolation@example.invalid"]);
    writeFileSync(join(project, "README.md"), "base\n");
    git(project, ["add", "."]);
    git(project, ["commit", "-qm", "base"]);

    const driver = join(cwd, "driver.mjs");
    writeFileSync(
      driver,
      [
        `const { setSetting } = await import(${JSON.stringify(join(REPO, "src/server/db.ts"))});`,
        `setSetting("executor_allowed_roots", ${JSON.stringify(project)});`,
        `const { createSandboxWorktree } = await import(${JSON.stringify(join(REPO, "src/server/sandbox/git_sandbox.ts"))});`,
        `const branch = createSandboxWorktree(${JSON.stringify(project)}, "iso-0009");`,
        `console.log(JSON.stringify({ worktreePath: branch.worktreePath }));`,
      ].join("\n"),
    );

    const r = spawnSync(process.execPath, [driver], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: join(root, "home"),
        NODE_ENV: "test",
        NODE_NO_WARNINGS: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        BOBY_DATA_ROOT: root,
        BOBY_DB_PATH: join(root, "council.sqlite"),
        BOBY_LOG_DIR: join(root, "logs"),
        BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
        BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
      },
    });
    assert.equal(r.status, 0, `driver a échoué : ${r.stderr}`);

    // 1. Rien n'a été créé dans le répertoire courant du processus.
    assert.equal(
      existsSync(join(cwd, "data")),
      false,
      `<cwd>/data créé alors que BOBY_DATA_ROOT est défini : ${readdirSync(cwd).join(", ")}`,
    );
    assert.deepEqual(
      readdirSync(cwd).sort(),
      ["driver.mjs"],
      "le cwd ne doit contenir que le script pilote",
    );

    // 2. Le worktree est bien allé dans la racine configurée.
    const { worktreePath } = JSON.parse(r.stdout.trim().split("\n").at(-1) as string);
    assert.ok(
      worktreePath.startsWith(join(root, "sandboxes") + "/"),
      `worktree hors racine configurée : ${worktreePath}`,
    );
    assert.ok(existsSync(worktreePath), "le worktree doit exister dans la racine configurée");
  } finally {
    try { git(project, ["worktree", "prune"]); } catch { /* best effort */ }
    rmSync(cwd, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});
