import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitLocalAdapter } from "./git_local.ts";

interface TestRoot {
  root: string;
  repo: string;
  bin: string;
  capture: string;
  originalPath: string | undefined;
  originalRoot: string | undefined;
}

function makeRoot(prefix: string): TestRoot {
  const root = mkdtempSync(join(tmpdir(), prefix));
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
    assert.deepEqual(calls[0], ["-C", t.repo, "add", "src/server/a.ts", "README.md"]);
    assert.deepEqual(calls[1], ["-C", t.repo, "commit", "-m", "feat: local commit"]);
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
