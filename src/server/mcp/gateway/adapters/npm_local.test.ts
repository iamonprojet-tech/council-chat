import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_TOOL_OUTPUT_CAP_BYTES } from "./git_local.ts";
import { NpmLocalAdapter } from "./npm_local.ts";

interface TestRoot {
  root: string;
  repo: string;
  bin: string;
  capture: string;
  originalPath: string | undefined;
  originalRoot: string | undefined;
}

function makeRoot(): TestRoot {
  const root = mkdtempSync(join(tmpdir(), "boby-npm-local-"));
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

function installFakeNpm(t: TestRoot, extraSource = ""): void {
  const file = join(t.bin, "npm");
  writeFileSync(file, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(t.capture)}, JSON.stringify(process.argv.slice(2)) + "\\n");
${extraSource}
`);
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

test("npm.test defaults to npm run check with fixed argv", async () => {
  const t = makeRoot();
  try {
    installFakeNpm(t);

    const adapter = new NpmLocalAdapter();
    const result = await adapter.call("npm.test", { cwd: t.repo });

    assert.equal(result.ok, true, result.error);
    const calls = readFileSync(t.capture, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls[0], ["run", "check"]);
  } finally {
    cleanup(t);
  }
});

test("npm.test autorise le script standard test des projets générés", async () => {
  const t = makeRoot();
  try {
    installFakeNpm(t);
    const result = await new NpmLocalAdapter().call("npm.test", { cwd: t.repo, script: "test" });
    assert.equal(result.ok, true, result.error);
    const calls = readFileSync(t.capture, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls[0], ["run", "test"]);
  } finally {
    cleanup(t);
  }
});

test("npm.test rejects arbitrary scripts and unknown args", async () => {
  const adapter = new NpmLocalAdapter();

  const script = await adapter.call("npm.test", { cwd: process.cwd(), script: "install" });
  assert.equal(script.ok, false);
  assert.match(script.error ?? "", /script must be/);

  const unknown = await adapter.call("npm.test", { cwd: process.cwd(), script: "check", argv: ["--"] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error ?? "", /unknown arg/);
});

test("npm.test caps combined child output at 256 KiB", async () => {
  const t = makeRoot();
  try {
    installFakeNpm(t, `process.stdout.write("x".repeat(${LOCAL_TOOL_OUTPUT_CAP_BYTES + 10_000}));`);

    const adapter = new NpmLocalAdapter();
    const result = await adapter.call("npm.test", { cwd: t.repo, script: "check" });

    assert.equal(result.ok, true, result.error);
    const data = result.data as { result: { stdout: string; truncated: boolean } };
    assert.equal(data.result.stdout.length, LOCAL_TOOL_OUTPUT_CAP_BYTES);
    assert.equal(data.result.truncated, true);
  } finally {
    cleanup(t);
  }
});
