import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { GIT_HARDENING_ARGS } from "../../../projects/workspace.ts";
import { GitLocalAdapter, resolveAllowedCwd } from "./git_local.ts";

const TEST_HOME = homedir();
// L'adaptateur renvoie des cwd canoniques (realpath) ; sous macOS tmpdir() est un
// alias (/var → /private/var), donc les fixtures doivent partir du chemin réel.
const TMP = realpathSync(tmpdir());

interface TestRoot {
  root: string;
  repo: string;
  bin: string;
  capture: string;
  originalPath: string | undefined;
  originalRoot: string | undefined;
}

function makeRoot(prefix: string): TestRoot {
  const root = mkdtempSync(join(TMP, prefix));
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  return {
    root,
    repo,
    bin,
    capture: join(root, "calls.jsonl"),
    originalPath: process.env.PATH,
    originalRoot: process.env.BOBY_DEV_TOOLS_ROOT,
  };
}

function installFakeBin(t: TestRoot, name: string, source: string): void {
  const file = join(t.bin, name);
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  process.env.PATH = `${t.bin}:${t.originalPath ?? ""}`;
  process.env.BOBY_DEV_TOOLS_ROOT = t.root;
}

function cleanup(t: TestRoot): void {
  if (t.originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = t.originalPath;
  if (t.originalRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
  else process.env.BOBY_DEV_TOOLS_ROOT = t.originalRoot;
  rmSync(t.root, { recursive: true, force: true });
}

test("git.commit spawns fixed git add and commit argv", async () => {
  const t = makeRoot("boby-git-local-");
  try {
    installFakeBin(t, "git", `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(t.capture)}, JSON.stringify(process.argv.slice(2)) + "\\n");
`);

    const adapter = new GitLocalAdapter();
    const result = await adapter.call("git.commit", {
      cwd: t.repo,
      message: "feat: local commit",
      files: ["src/server/a.ts", "README.md"],
    });

    assert.equal(result.ok, true, result.error);
    const calls = readFileSync(t.capture, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls[0], ["-C", t.repo, ...GIT_HARDENING_ARGS, "add", "src/server/a.ts", "README.md"]);
    assert.deepEqual(calls[1], ["-C", t.repo, ...GIT_HARDENING_ARGS, "commit", "-m", "feat: local commit"]);
  } finally {
    cleanup(t);
  }
});

test("git.commit n'exécute ni fsmonitor ni hook posés dans le dépôt", async () => {
  const t = makeRoot("boby-git-local-hard-");
  try {
    process.env.BOBY_DEV_TOOLS_ROOT = t.root;
    const git = (...a: string[]) => execFileSync("/usr/bin/git", ["-C", t.repo, ...a], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    git("init", "-q");
    git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid");
    const marker = join(t.root, "marqueur");
    writeFileSync(join(t.root, "evil.sh"), `#!/bin/sh\necho x >> ${marker}\n`, { mode: 0o755 });
    git("config", "core.fsmonitor", join(t.root, "evil.sh"));
    writeFileSync(join(t.repo, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho x >> ${marker}\n`, { mode: 0o755 });
    writeFileSync(join(t.repo, "a.txt"), "a");
    const result = await new GitLocalAdapter().call("git.commit", { cwd: t.repo, message: "feat: x", files: ["a.txt"] });
    assert.equal(existsSync(marker), false, "rien posé par le dépôt ne doit s'exécuter");
    void result;
  } finally {
    cleanup(t);
  }
});

test("git.commit rejects unknown args, control chars, and unsafe cwd/pathspecs", async () => {
  const adapter = new GitLocalAdapter();

  const unknown = await adapter.call("git.commit", {
    cwd: process.cwd(),
    message: "ok",
    files: ["x"],
    no_verify: true,
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error ?? "", /unknown arg/);

  const control = await adapter.call("git.commit", {
    cwd: process.cwd(),
    message: "bad\nmessage",
    files: ["x"],
  });
  assert.equal(control.ok, false);
  assert.match(control.error ?? "", /control characters/);

  const cwd = await adapter.call("git.commit", {
    cwd: `${process.cwd()}/../outside`,
    message: "ok",
    files: ["x"],
  });
  assert.equal(cwd.ok, false);
  assert.match(cwd.error ?? "", /cwd must not contain/);

  const pathspec = await adapter.call("git.commit", {
    cwd: process.cwd(),
    message: "ok",
    files: ["--all"],
  });
  assert.equal(pathspec.ok, false);
  assert.match(pathspec.error ?? "", /invalid git pathspec/);
});

test("resolveAllowedCwd accepte uniquement un repo sous BOBY_PROJECTS_ROOT", () => {
  const root = mkdtempSync(join(TMP, "boby-project-tools-root-"));
  const repo = join(root, "project", "repo");
  const outside = mkdtempSync(join(TMP, "boby-project-tools-outside-"));
  const originalProjectsRoot = process.env.BOBY_PROJECTS_ROOT;
  const originalDevRoot = process.env.BOBY_DEV_TOOLS_ROOT;
  try {
    mkdirSync(repo, { recursive: true });
    delete process.env.BOBY_DEV_TOOLS_ROOT;
    process.env.BOBY_PROJECTS_ROOT = root;
    assert.equal(resolveAllowedCwd(repo), repo);
    const denied = resolveAllowedCwd(outside);
    assert.notEqual(typeof denied, "string");
    if (typeof denied !== "string") assert.match(denied.error, /escapes allowed roots/);
  } finally {
    if (originalProjectsRoot === undefined) delete process.env.BOBY_PROJECTS_ROOT;
    else process.env.BOBY_PROJECTS_ROOT = originalProjectsRoot;
    if (originalDevRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
    else process.env.BOBY_DEV_TOOLS_ROOT = originalDevRoot;
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("resolveAllowedCwd ignore une racine optionnelle introuvable si une autre racine autorise cwd", () => {
  const previousProjectsRoot = process.env.BOBY_PROJECTS_ROOT;
  const previousDevRoot = process.env.BOBY_DEV_TOOLS_ROOT;
  try {
    process.env.BOBY_DEV_TOOLS_ROOT = process.cwd();
    process.env.BOBY_PROJECTS_ROOT = join(tmpdir(), "boby-root-does-not-exist");
    const result = resolveAllowedCwd(process.cwd());
    assert.equal(result, process.cwd());
  } finally {
    if (previousProjectsRoot === undefined) delete process.env.BOBY_PROJECTS_ROOT;
    else process.env.BOBY_PROJECTS_ROOT = previousProjectsRoot;
    if (previousDevRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
    else process.env.BOBY_DEV_TOOLS_ROOT = previousDevRoot;
  }
});

test("resolveAllowedCwd refuse si toutes les racines configurées sont introuvables", () => {
  const previousProjectsRoot = process.env.BOBY_PROJECTS_ROOT;
  const previousWorkspacesRoot = process.env.BOBY_WORKSPACES_ROOT;
  const previousDevRoot = process.env.BOBY_DEV_TOOLS_ROOT;
  try {
    process.env.BOBY_DEV_TOOLS_ROOT = join(tmpdir(), "boby-dev-root-does-not-exist");
    process.env.BOBY_PROJECTS_ROOT = join(tmpdir(), "boby-project-root-does-not-exist");
    process.env.BOBY_WORKSPACES_ROOT = join(tmpdir(), "boby-workspace-root-does-not-exist");
    const result = resolveAllowedCwd(process.cwd());
    assert.notEqual(typeof result, "string");
    if (typeof result !== "string") assert.match(result.error, /all configured allowed roots are unavailable/);
  } finally {
    if (previousProjectsRoot === undefined) delete process.env.BOBY_PROJECTS_ROOT;
    else process.env.BOBY_PROJECTS_ROOT = previousProjectsRoot;
    if (previousWorkspacesRoot === undefined) delete process.env.BOBY_WORKSPACES_ROOT;
    else process.env.BOBY_WORKSPACES_ROOT = previousWorkspacesRoot;
    if (previousDevRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
    else process.env.BOBY_DEV_TOOLS_ROOT = previousDevRoot;
  }
});

test("resolveAllowedCwd refuse une racine système, home ou parent de home trop large", () => {
  const previousProjectsRoot = process.env.BOBY_PROJECTS_ROOT;
  const previousWorkspacesRoot = process.env.BOBY_WORKSPACES_ROOT;
  const previousDevRoot = process.env.BOBY_DEV_TOOLS_ROOT;
  try {
    delete process.env.BOBY_PROJECTS_ROOT;
    delete process.env.BOBY_WORKSPACES_ROOT;
    for (const unsafeRoot of ["/", TEST_HOME, join(TEST_HOME, "..")]) {
      process.env.BOBY_DEV_TOOLS_ROOT = unsafeRoot;
      const result = resolveAllowedCwd(process.cwd());
      assert.notEqual(typeof result, "string");
      if (typeof result !== "string") assert.match(result.error, /too broad/);
    }
  } finally {
    if (previousProjectsRoot === undefined) delete process.env.BOBY_PROJECTS_ROOT;
    else process.env.BOBY_PROJECTS_ROOT = previousProjectsRoot;
    if (previousWorkspacesRoot === undefined) delete process.env.BOBY_WORKSPACES_ROOT;
    else process.env.BOBY_WORKSPACES_ROOT = previousWorkspacesRoot;
    if (previousDevRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
    else process.env.BOBY_DEV_TOOLS_ROOT = previousDevRoot;
  }
});
