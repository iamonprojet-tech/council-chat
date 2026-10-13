import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_TIMEOUT = linuxOnly("timeout(1) GNU coreutils, exigé par scripts/cross-review.sh");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/cross-review.sh");
const cleanupRoots: string[] = [];

afterEach(() => {
  for (const root of cleanupRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function runGit(repo: string, args: string[]): string {
  const result = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 25 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function runGitRaw(repo: string, args: string[]): string {
  const result = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 25 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "cross-review-test-"));
  cleanupRoots.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  runGit(repo, ["init", "-q"]);
  runGit(repo, ["config", "user.email", "test@boby.local"]);
  runGit(repo, ["config", "user.name", "boby-test"]);
  runGit(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "app.ts"), "export const mode = \"base\";\n");
  runGit(repo, ["add", "--", "app.ts"]);
  runGit(repo, ["commit", "--no-gpg-sign", "-q", "-m", "base"]);
  const base = runGit(repo, ["rev-parse", "HEAD"]);

  // Le gate est pré-commit : cette modification staged doit être reviewée.
  writeFileSync(join(repo, "app.ts"), "export const mode = \"staged\";\n");
  runGit(repo, ["add", "--", "app.ts"]);
  return { root, repo, base };
}

function stageLargeMultiFileDiff(fixture: ReturnType<typeof makeFixture>) {
  const line = `${"x".repeat(999)}\n`;
  for (let index = 1; index <= 3; index += 1) {
    const name = `large-${index}.ts`;
    writeFileSync(join(fixture.repo, name), line.repeat(400));
    runGit(fixture.repo, ["add", "--", name]);
  }
}

const FAKE_CLAUDE = `#!/usr/bin/env node
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
if (process.argv.includes("--version")) {
  process.stdout.write("fake-claude 1.0.0\\n");
  process.exit(Number(process.env.FAKE_CLAUDE_VERSION_EXIT || "0"));
}
const input = readFileSync(0, "utf8");
const chunk = input.match(/^chunk_index=(\\d+)$/m)?.[1] || "unknown";
mkdirSync(process.env.FAKE_CLAUDE_CAPTURE, { recursive: true });
writeFileSync(join(process.env.FAKE_CLAUDE_CAPTURE, chunk.padStart(6, "0") + ".json"), JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  input,
}));
if (process.env.FAKE_MUTATE_REPO) {
  writeFileSync(process.env.FAKE_MUTATE_REPO, "mutated-by-fake\\n");
}
if (process.env.FAKE_CLAUDE_FAIL_CHUNK === chunk) {
  process.stderr.write(process.env.FAKE_CLAUDE_STDERR || "fake claude failure\\n");
  process.exit(Number(process.env.FAKE_CLAUDE_EXIT || "1"));
}
process.stdout.write(process.env.FAKE_CLAUDE_OUTPUT);
process.exit(Number(process.env.FAKE_CLAUDE_EXIT || "0"));
`;

const FAKE_CODEX = `#!/usr/bin/env node
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
if (process.argv.includes("--version")) {
  process.stdout.write("fake-codex 1.0.0\\n");
  process.exit(Number(process.env.FAKE_CODEX_VERSION_EXIT || "0"));
}
const args = process.argv.slice(2);
const input = readFileSync(0, "utf8");
const chunk = input.match(/^chunk_index=(\\d+)$/m)?.[1] || "unknown";
mkdirSync(process.env.FAKE_CODEX_CAPTURE, { recursive: true });
writeFileSync(join(process.env.FAKE_CODEX_CAPTURE, chunk.padStart(6, "0") + ".json"), JSON.stringify({ args, cwd: process.cwd(), input }));
if (process.env.FAKE_CODEX_FAIL_CHUNK === chunk) {
  process.stderr.write(process.env.FAKE_CODEX_STDERR || "fake codex failure\\n");
  process.exit(Number(process.env.FAKE_CODEX_EXIT || "1"));
}
const outputIndex = args.indexOf("--output-last-message");
if (outputIndex >= 0 && !process.env.FAKE_CODEX_SKIP_OUTPUT) {
  writeFileSync(args[outputIndex + 1], process.env.FAKE_CODEX_OUTPUT);
}
process.stdout.write('{"type":"thread.completed"}\\n');
process.exit(process.env.FAKE_CODEX_FAIL_CHUNK ? 0 : Number(process.env.FAKE_CODEX_EXIT || "0"));
`;

function makeFakes(root: string) {
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const claude = join(binDir, "claude");
  const codex = join(binDir, "codex");
  writeFileSync(claude, FAKE_CLAUDE);
  writeFileSync(codex, FAKE_CODEX);
  chmodSync(claude, 0o755);
  chmodSync(codex, 0o755);
  return {
    claude,
    codex,
    claudeCapture: join(root, "claude-capture.json"),
    codexCapture: join(root, "codex-capture.json"),
  };
}

function claudeEnvelope(findings: unknown[]) {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: { findings },
  });
}

function finding(severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW") {
  return {
    severity,
    file: "app.ts",
    line: 1,
    rule: "correctness",
    message: `${severity} finding`,
  };
}

function runGate(
  fixture: ReturnType<typeof makeFixture>,
  base: string | undefined,
  overrides: Record<string, string> = {},
) {
  const fakes = makeFakes(fixture.root);
  const traceFile = process.env.BOBY_CROSS_REVIEW_TRACE_FILE;
  const traceFd = traceFile ? openSync(traceFile, "a") : undefined;
  const args = traceFile ? ["-x", SCRIPT] : [SCRIPT];
  if (base !== undefined) args.push("--base", base);
  try {
    const result = spawnSync("bash", args, {
      cwd: fixture.repo,
      stdio: traceFd === undefined ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "pipe", traceFd],
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        CROSS_REVIEW_CLAUDE_BIN: fakes.claude,
        CROSS_REVIEW_CODEX_BIN: fakes.codex,
        CROSS_REVIEW_CLAUDE_MODEL: "claude-test-model",
        CROSS_REVIEW_CODEX_MODEL: "codex-test-model",
        CROSS_REVIEW_TIMEOUT: "5s",
        FAKE_CLAUDE_CAPTURE: fakes.claudeCapture,
        FAKE_CODEX_CAPTURE: fakes.codexCapture,
        FAKE_CLAUDE_OUTPUT: claudeEnvelope([]),
        FAKE_CODEX_OUTPUT: JSON.stringify({ findings: [] }),
        ...overrides,
      },
    });
    return { result, fakes };
  } finally {
    if (traceFd !== undefined) closeSync(traceFd);
  }
}

function parseReport(stdout: string) {
  return JSON.parse(stdout);
}

function readCaptures(path: string) {
  return readdirSync(path)
    .sort()
    .map((name) => JSON.parse(readFileSync(join(path, name), "utf8")));
}

function extractDiffChunk(prompt: string): string {
  const begin = "BEGIN_UNTRUSTED_GIT_DIFF_CHUNK\n";
  const end = "END_UNTRUSTED_GIT_DIFF_CHUNK\n";
  const start = prompt.indexOf(begin);
  assert.notEqual(start, -1);
  assert.equal(prompt.endsWith(end), true);
  return prompt.slice(start + begin.length, -end.length);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

test("exige une base SHA40 explicite", () => {
  const fixture = makeFixture();
  const missing = runGate(fixture, undefined);
  assert.equal(missing.result.status, 2);
  assert.equal(existsSync(missing.fakes.claudeCapture), false);
  assert.equal(existsSync(missing.fakes.codexCapture), false);

  const symbolic = runGate(fixture, "HEAD");
  assert.equal(symbolic.result.status, 2);
  assert.equal(existsSync(symbolic.fakes.claudeCapture), false);
  assert.equal(existsSync(symbolic.fakes.codexCapture), false);
});

test("envoie le diff staged non commité et le même prompt aux deux CLIs confinées", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  const statusBefore = runGit(fixture.repo, ["status", "--porcelain=v1"]);
  const { result, fakes } = runGate(fixture, fixture.base);
  assert.equal(result.status, 0, result.stderr);

  const report = parseReport(result.stdout);
  assert.equal(report.verdict, "PASS");
  assert.equal(report.base_sha, fixture.base);
  assert.equal(report.head_sha, fixture.base);
  assert.equal(report.reviewers.claude.status, "COMPLETED");
  assert.equal(report.reviewers.codex.status, "COMPLETED");
  assert.equal(report.reviewers.claude.cli_version, "fake-claude 1.0.0");
  assert.equal(report.reviewers.codex.cli_version, "fake-codex 1.0.0");

  assert.equal(report.chunk_count, 1);
  assert.equal(report.chunks.length, 1);
  const [claude] = readCaptures(fakes.claudeCapture);
  const [codex] = readCaptures(fakes.codexCapture);
  assert.equal(claude.input, codex.input);
  assert.match(claude.input, /diff --git a\/app\.ts b\/app\.ts/);
  assert.match(claude.input, /export const mode = "staged";/);
  assert.notEqual(claude.cwd, fixture.repo);
  assert.notEqual(codex.cwd, fixture.repo);

  assert.ok(claude.args.includes("--safe-mode"));
  assert.ok(claude.args.includes("--no-session-persistence"));
  assert.equal(claude.args[claude.args.indexOf("--tools") + 1], "");
  assert.equal(claude.args[claude.args.indexOf("--permission-mode") + 1], "plan");
  assert.equal(codex.args[codex.args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(codex.args.includes("--ephemeral"));
  assert.ok(codex.args.includes("--ignore-user-config"));
  assert.ok(codex.args.includes("--ignore-rules"));
  assert.ok(codex.args.includes("--output-schema"));
  assert.equal(codex.args[codex.args.indexOf("-c") + 1], 'model_reasoning_effort="high"');
  assert.equal(codex.args.at(-1), "-");
  assert.equal(runGit(fixture.repo, ["status", "--porcelain=v1"]), statusBefore);
});

test("utilise les modèles du contrat du dépôt lorsque les overrides sont absents", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  const { result, fakes } = runGate(fixture, fixture.base, {
    CROSS_REVIEW_CLAUDE_MODEL: "", CROSS_REVIEW_CODEX_MODEL: "",
  });
  assert.equal(result.status, 0, result.stderr);
  const [claude] = readCaptures(fakes.claudeCapture);
  const [codex] = readCaptures(fakes.codexCapture);
  assert.equal(claude.args[claude.args.indexOf("--model") + 1], "claude-opus-5");
  assert.equal(codex.args[codex.args.indexOf("--model") + 1], "gpt-6-astra");
  assert.equal(codex.args[codex.args.indexOf("-c") + 1], 'model_reasoning_effort="high"');
});

test("préserve un NUL historique au-delà du préfixe de détection binaire Git", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  // Git classifies this source as text: its NUL is beyond the initial 8 KiB.
  const padding = "// fixture padding without content\n".repeat(400);
  writeFileSync(join(fixture.repo, "historical.ts"), padding + 'export const hostile = "\0..";\n');
  runGit(fixture.repo, ["add", "historical.ts"]);
  runGit(fixture.repo, ["commit", "--no-gpg-sign", "-q", "-m", "historical text fixture"]);
  const base = runGit(fixture.repo, ["rev-parse", "HEAD"]);
  writeFileSync(join(fixture.repo, "historical.ts"), padding + 'export const hostile = "\\u0000..";\n');
  runGit(fixture.repo, ["add", "historical.ts"]);
  const expected = runGitRaw(fixture.repo, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", base, "--"]);
  assert.ok(expected.includes("\0"));
  const { result, fakes } = runGate(fixture, base);
  assert.equal(result.status, 0, result.stderr);
  const [claude] = readCaptures(fakes.claudeCapture);
  const [codex] = readCaptures(fakes.codexCapture);
  assert.equal(extractDiffChunk(claude.input), expected);
  assert.equal(claude.input, codex.input);
  assert.equal(parseReport(result.stdout).diff_sha256, createHash("sha256").update(expected).digest("hex"));
});

test("bloque sur HIGH ou CRITICAL mais pas sur MEDIUM ou LOW", LINUX_TIMEOUT, () => {
  const highFixture = makeFixture();
  const high = runGate(highFixture, highFixture.base, {
    FAKE_CLAUDE_OUTPUT: claudeEnvelope([finding("HIGH"), finding("CRITICAL")]),
    FAKE_CODEX_OUTPUT: JSON.stringify({ findings: [finding("LOW")] }),
  });
  assert.equal(high.result.status, 1, high.result.stderr);
  const highReport = parseReport(high.result.stdout);
  assert.equal(highReport.verdict, "FAIL");
  assert.equal(highReport.counts.HIGH, 1);
  assert.equal(highReport.counts.CRITICAL, 1);

  const mediumFixture = makeFixture();
  const medium = runGate(mediumFixture, mediumFixture.base, {
    FAKE_CLAUDE_OUTPUT: claudeEnvelope([finding("MEDIUM")]),
    FAKE_CODEX_OUTPUT: JSON.stringify({ findings: [finding("LOW")] }),
  });
  assert.equal(medium.result.status, 0, medium.result.stderr);
  assert.equal(parseReport(medium.result.stdout).verdict, "PASS");
});

test("marque NOT_RUN sur erreur ou JSON invalide et exécute quand même l'autre CLI", LINUX_TIMEOUT, () => {
  const failedFixture = makeFixture();
  const failed = runGate(failedFixture, failedFixture.base, {
    FAKE_CLAUDE_EXIT: "42",
  });
  assert.equal(failed.result.status, 2);
  assert.equal(existsSync(failed.fakes.codexCapture), true);
  const failedReport = parseReport(failed.result.stdout);
  assert.equal(failedReport.verdict, "NOT_RUN");
  assert.equal(failedReport.reviewers.claude.status, "NOT_RUN");
  assert.equal(failedReport.reviewers.codex.status, "COMPLETED");
  assert.equal(failedReport.reviewers.claude.reason, "exit_42");

  const invalidFixture = makeFixture();
  const invalid = runGate(invalidFixture, invalidFixture.base, {
    FAKE_CODEX_OUTPUT: "not-json",
  });
  assert.equal(invalid.result.status, 2);
  assert.equal(parseReport(invalid.result.stdout).reviewers.codex.reason, "invalid_output");

  const missingOutputFixture = makeFixture();
  const missingOutput = runGate(missingOutputFixture, missingOutputFixture.base, {
    FAKE_CODEX_SKIP_OUTPUT: "1",
  });
  assert.equal(missingOutput.result.status, 2);
  assert.equal(parseReport(missingOutput.result.stdout).reviewers.codex.reason, "invalid_output");

  const oversizedFixture = makeFixture();
  const oversized = runGate(oversizedFixture, oversizedFixture.base, {
    FAKE_CODEX_FAIL_CHUNK: "1",
    FAKE_CODEX_EXIT: "1",
    FAKE_CODEX_STDERR: "Input exceeds maximum 1048576 characters\\n",
  });
  assert.equal(oversized.result.status, 2);
  assert.equal(parseReport(oversized.result.stdout).reviewers.codex.reason, "input_too_large");
});

test("refuse les fichiers non suivis avant de lancer les reviewers", () => {
  const fixture = makeFixture();
  writeFileSync(join(fixture.repo, "untracked.ts"), "untracked\n");
  const { result, fakes } = runGate(fixture, fixture.base);
  assert.equal(result.status, 2);
  assert.equal(existsSync(fakes.claudeCapture), false);
  assert.equal(existsSync(fakes.codexCapture), false);
});

test("refuse un diff binaire avant de lancer les reviewers", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  writeFileSync(join(fixture.repo, "binary.dat"), Buffer.from([0x00, 0x01, 0x02, 0xff]));
  runGit(fixture.repo, ["add", "--", "binary.dat"]);
  const { result, fakes } = runGate(fixture, fixture.base);
  assert.equal(result.status, 2);
  assert.equal(parseReport(result.stdout).reason, "binary_diff_present");
  assert.equal(existsSync(fakes.claudeCapture), false);
  assert.equal(existsSync(fakes.codexCapture), false);
});

test("reviewe intégralement un diff supérieur à 1 MiB via des chunks prompt-safe", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  stageLargeMultiFileDiff(fixture);
  const { result, fakes } = runGate(fixture, fixture.base);
  assert.equal(result.status, 0, result.stderr);

  const report = parseReport(result.stdout);
  const claude = readCaptures(fakes.claudeCapture);
  const codex = readCaptures(fakes.codexCapture);
  assert.ok(report.chunk_count > 1);
  assert.equal(report.chunks.length, report.chunk_count);
  assert.equal(claude.length, report.chunk_count);
  assert.equal(codex.length, report.chunk_count);

  for (let index = 0; index < report.chunk_count; index += 1) {
    assert.equal(claude[index].input, codex[index].input);
    assert.ok(Buffer.byteLength(claude[index].input) <= 900_000);
    const chunk = extractDiffChunk(claude[index].input);
    assert.equal(chunk.startsWith("diff --git "), true);
    assert.equal(sha256(chunk), report.chunks[index].diff_sha256);
    assert.equal(sha256(claude[index].input), report.chunks[index].prompt_sha256);
    assert.equal(report.chunks[index].reviewers.claude.status, "COMPLETED");
    assert.equal(report.chunks[index].reviewers.codex.status, "COMPLETED");
  }

  const reconstructed = claude.map(({ input }) => extractDiffChunk(input)).join("");
  const expected = runGitRaw(fixture.repo, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    fixture.base,
    "--",
  ]);
  assert.equal(reconstructed, expected);
  assert.equal(sha256(reconstructed), report.diff_sha256);
  assert.equal(report.reconstruction_sha256, report.diff_sha256);
});

test("exécute les deux CLIs sur tous les chunks malgré l'échec d'un chunk", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  stageLargeMultiFileDiff(fixture);
  const { result, fakes } = runGate(fixture, fixture.base, {
    FAKE_CODEX_FAIL_CHUNK: "1",
    FAKE_CODEX_EXIT: "1",
    FAKE_CODEX_STDERR: "Input exceeds maximum 1048576 characters\\n",
  });
  assert.equal(result.status, 2);
  const report = parseReport(result.stdout);
  assert.ok(report.chunk_count > 1);
  assert.equal(readCaptures(fakes.claudeCapture).length, report.chunk_count);
  assert.equal(readCaptures(fakes.codexCapture).length, report.chunk_count);
  assert.equal(report.chunks[0].reviewers.codex.reason, "input_too_large");
  assert.equal(report.chunks[1].reviewers.codex.status, "COMPLETED");
  assert.equal(report.reviewers.codex.reason, "input_too_large");
});

test("refuse un diff de fichier individuel supérieur à la capacité d'un chunk", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  const line = `${"x".repeat(999)}\n`;
  writeFileSync(join(fixture.repo, "app.ts"), line.repeat(900));
  runGit(fixture.repo, ["add", "--", "app.ts"]);
  const { result, fakes } = runGate(fixture, fixture.base);
  assert.equal(result.status, 2);
  assert.equal(parseReport(result.stdout).reason, "diff_file_too_large");
  assert.equal(existsSync(fakes.claudeCapture), false);
  assert.equal(existsSync(fakes.codexCapture), false);
});

test("marque NOT_RUN si la version d'un CLI ne peut pas être attestée", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  const { result, fakes } = runGate(fixture, fixture.base, {
    FAKE_CLAUDE_VERSION_EXIT: "7",
  });
  assert.equal(result.status, 2);
  assert.equal(existsSync(fakes.claudeCapture), true);
  assert.equal(existsSync(fakes.codexCapture), true);
  const report = parseReport(result.stdout);
  assert.equal(report.reviewers.claude.status, "NOT_RUN");
  assert.equal(report.reviewers.claude.reason, "version_unavailable");
  assert.equal(report.reviewers.codex.status, "COMPLETED");
});

test("échoue si HEAD, statut ou diff tracked change pendant la review", LINUX_TIMEOUT, () => {
  const fixture = makeFixture();
  const { result, fakes } = runGate(fixture, fixture.base, {
    FAKE_MUTATE_REPO: join(fixture.repo, "app.ts"),
  });
  assert.equal(result.status, 2);
  assert.equal(existsSync(fakes.codexCapture), true);
  const report = parseReport(result.stdout);
  assert.equal(report.verdict, "NOT_RUN");
  assert.equal(report.postconditions.git_unchanged, false);
});


test("un découpeur en erreur interdit les deux revues", LINUX_TIMEOUT, () => {
  const fixture=makeFixture();
  const shim=join(fixture.root,"splitter-failure-bin");mkdirSync(shim);
  writeFileSync(join(shim,"python3"),"#!/bin/sh\nexit 73\n",{mode:0o700});
  const {result,fakes}=runGate(fixture,fixture.base,{PATH:shim+":"+process.env.PATH});
  assert.notEqual(result.status,0);
  assert.equal(parseReport(result.stdout).reason,"diff_format_invalid");
  assert.equal(existsSync(fakes.claudeCapture),false);
  assert.equal(existsSync(fakes.codexCapture),false);
});
