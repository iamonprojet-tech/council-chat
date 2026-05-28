import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GhLocalAdapter } from "./gh_local.ts";

interface TestRoot {
  root: string;
  repo: string;
  bin: string;
  capture: string;
  originalPath: string | undefined;
  originalRoot: string | undefined;
  originalHome: string | undefined;
  originalToken: string | undefined;
}

function makeRoot(): TestRoot {
  const root = mkdtempSync(join(tmpdir(), "boby-gh-local-"));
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
    originalHome: process.env.HOME,
    originalToken: process.env.GH_TOKEN,
  };
}

function installFakeGh(t: TestRoot): void {
  const file = join(t.bin, "gh");
  writeFileSync(file, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const stdin = readFileSync(0, "utf8");
appendFileSync(${JSON.stringify(t.capture)}, JSON.stringify({
  argv: process.argv.slice(2),
  stdin,
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GH_TOKEN: process.env.GH_TOKEN,
    BOBY_DEV_TOOLS_ROOT: process.env.BOBY_DEV_TOOLS_ROOT
  }
}) + "\\n");
`);
  chmodSync(file, 0o755);
  process.env.PATH = `${t.bin}:${t.originalPath ?? ""}`;
  process.env.BOBY_DEV_TOOLS_ROOT = t.root;
  process.env.HOME = t.root;
  process.env.GH_TOKEN = "ghs_test";
}

function cleanup(t: TestRoot): void {
  if (t.originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = t.originalPath;
  if (t.originalRoot === undefined) delete process.env.BOBY_DEV_TOOLS_ROOT;
  else process.env.BOBY_DEV_TOOLS_ROOT = t.originalRoot;
  if (t.originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = t.originalHome;
  if (t.originalToken === undefined) delete process.env.GH_TOKEN;
  else process.env.GH_TOKEN = t.originalToken;
  rmSync(t.root, { recursive: true, force: true });
}

test("gh.create_pr uses gh pr create argv and sends long body over stdin", async () => {
  const t = makeRoot();
  try {
    installFakeGh(t);
    const body = "body line\n".repeat(1_000);

    const adapter = new GhLocalAdapter();
    const result = await adapter.call("gh.create_pr", {
      cwd: t.repo,
      title: "feat: local pr",
      body,
      base: "develop",
    });

    assert.equal(result.ok, true, result.error);
    const call = JSON.parse(readFileSync(t.capture, "utf8").trim());
    assert.deepEqual(call.argv, ["pr", "create", "--title", "feat: local pr", "--body-file", "-", "--base", "develop"]);
    assert.equal(call.stdin, body);
    assert.equal(call.env.GH_TOKEN, "ghs_test");
    assert.equal(call.env.HOME, t.root);
    assert.equal("BOBY_DEV_TOOLS_ROOT" in call.env, false);
  } finally {
    cleanup(t);
  }
});

test("gh.create_pr rejects unknown args and non-whitelisted bases", async () => {
  const adapter = new GhLocalAdapter();

  const unknown = await adapter.call("gh.create_pr", {
    cwd: process.cwd(),
    title: "ok",
    body: "body",
    head: "feature",
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error ?? "", /unknown arg/);

  const base = await adapter.call("gh.create_pr", {
    cwd: process.cwd(),
    title: "ok",
    body: "body",
    base: "master",
  });
  assert.equal(base.ok, false);
  assert.match(base.error ?? "", /main, develop/);
});
