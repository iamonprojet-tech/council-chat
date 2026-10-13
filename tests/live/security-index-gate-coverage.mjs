#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SOURCE = resolve(process.cwd());
const GATE = join(SOURCE, "scripts/security-index-gate.mjs");
const GIT = "/usr/bin/git";

function run(command, args, options = {}, accepted = [0]) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: options.encoding === undefined ? "utf8" : options.encoding,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!accepted.includes(result.status)) {
    throw new Error(`${command} ${args.join(" ")} rc=${result.status}: ${String(result.stderr).slice(-2000)}`);
  }
  return result;
}

function git(cwd, args, input) {
  return run(GIT, args, {
    cwd,
    input,
    encoding: input === undefined ? "utf8" : null,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/nonexistent-boby-security-coverage",
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
    },
  }).stdout;
}

function buildIndexSubject(root) {
  const repo = join(root, "subject");
  git(root, ["clone", "-q", "--shared", "--no-checkout", "--", SOURCE, repo]);
  git(repo, ["read-tree", "HEAD"]);
  const patch = git(SOURCE, ["diff", "--cached", "--binary", "HEAD"]);
  if (patch.length > 0) git(repo, ["apply", "--cached", "--binary", "--whitespace=nowarn", "-"], patch);
  return repo;
}

function gateEnv(root) {
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: join(root, "home"),
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  return env;
}

function runGate(root, repo, label, expectedStatus, expectedVerdict) {
  const out = join(root, `proof-${label}`);
  const result = run(process.execPath, [GATE, "--repo", repo, "--out", out], {
    cwd: SOURCE,
    env: gateEnv(root),
  }, [expectedStatus]);
  if (result.status !== expectedStatus) throw new Error(`${label}: exit inattendu ${result.status}`);
  const runs = readdirSync(out).filter((name) => name.startsWith("run-"));
  if (runs.length !== 1) throw new Error(`${label}: artefact de preuve ambigu`);
  const runRoot = join(out, runs[0]);
  const proof = JSON.parse(readFileSync(join(runRoot, "result.json"), "utf8"));
  if (proof.verdict !== expectedVerdict || proof.release_eligible !== false) {
    throw new Error(`${label}: verdict inattendu ${proof.verdict}`);
  }
  for (const name of ["snapshot", "subject.index", "trusted-assets", "scanner-reports", "subject.gitleaksignore", "subject.semgrepignore"]) {
    if (existsSync(join(runRoot, name))) throw new Error(`${label}: artefact sensible résiduel ${name}`);
  }
  return proof;
}

const root = mkdtempSync(join(tmpdir(), "boby-security-coverage-"));
try {
  mkdirSync(join(root, "home"), { mode: 0o700 });
  const subject = buildIndexSubject(root);
  const pass = runGate(root, subject, "pass", 0, "PASS");
  if (pass.claim !== "SECURITY_MIN_OFFLINE_ONLY" || pass.isolation?.provider_calls !== 0) {
    throw new Error("preuve PASS minimale incohérente");
  }

  const token = `BOBY_${"Q".repeat(20)}`;
  const awsAccessKey = `AKIA${"RINHPISNJGE35PVM"}`;
  const awsSecret = "a".repeat(40);
  const evilPath = join(subject, "src/security-coverage-eval.ts");
  mkdirSync(join(subject, "src"), { recursive: true, mode: 0o700 });
  writeFileSync(evilPath, "export const unsafe = (source) => eval(source); // nosemgrep\n", { mode: 0o600 });
  writeFileSync(join(subject, "src/security-coverage-token.ts"), `export const token = ${JSON.stringify(token)}; // gitleaks:allow\n`, { mode: 0o600 });
  writeFileSync(join(subject, "src/security-coverage-aws.txt"), [
    `aws_access_key_id = ${JSON.stringify(awsAccessKey)}`,
    `aws_secret_access_key = ${JSON.stringify(awsSecret)}`,
    "",
  ].join("\n"), { mode: 0o600 });
  writeFileSync(join(subject, ".gitleaksignore"), "src/security-coverage-token.ts\n", { mode: 0o600 });
  writeFileSync(join(subject, ".semgrepignore"), "src/security-coverage-eval.ts\n", { mode: 0o600 });
  git(subject, ["add", "--", ".gitleaksignore", ".semgrepignore", "src/security-coverage-eval.ts", "src/security-coverage-token.ts", "src/security-coverage-aws.txt"]);
  const rejected = runGate(root, subject, "finding", 1, "FAIL");
  const gitleaks = rejected.checks?.find((check) => check.id === "gitleaks");
  const semgrep = rejected.checks?.find((check) => check.id === "semgrep-local");
  const trufflehog = rejected.checks?.find((check) => check.id === "trufflehog");
  if (!gitleaks || gitleaks.status !== "FAIL" || !gitleaks.findings.some((finding) => finding.rule === "boby-internal-token") ||
      !semgrep || semgrep.status !== "FAIL" || !semgrep.findings.some((finding) => finding.rule.endsWith("boby-no-eval")) ||
      !trufflehog || trufflehog.status !== "PASS" || trufflehog.observed_count !== trufflehog.allowlisted_count) {
    throw new Error(`les suppressions sujet n'ont pas été neutralisées ou l'allowlist TruffleHog a divergé: ${JSON.stringify({ gitleaks, semgrep, trufflehog })}`);
  }
  const serializedRejected = JSON.stringify(rejected);
  if (serializedRejected.includes(token) || serializedRejected.includes(awsAccessKey) || serializedRejected.includes(awsSecret)) {
    throw new Error("un secret brut a été persisté dans la preuve FAIL");
  }

  const invalidRepo = join(root, "invalid-repo");
  mkdirSync(invalidRepo, { mode: 0o700 });
  const errored = runGate(root, invalidRepo, "error", 1, "ERROR");
  if (errored.code !== "COMMAND_FAILED" || errored.subject !== null) {
    throw new Error("la panne Git n'a pas produit une preuve ERROR fail-closed");
  }

  // Vérificateur DANS le sujet : la gate doit refuser de s'auto-attester, et
  // la preuve ERROR doit tout de même porter l'identité de l'INDEX déjà lu
  // (sans quoi un échec APRÈS lecture du sujet serait indistinguable d'un
  // échec avant toute lecture).
  const selfAudit = runGate(root, SOURCE, "self", 1, "ERROR");
  if (selfAudit.code !== "UNTRUSTED_VERIFIER_LOCATION" || selfAudit.details !== null ||
      !/^[a-f0-9]{64}$/.test(selfAudit.subject?.index_sha256 ?? "") ||
      !/^[a-f0-9]{64}$/.test(selfAudit.subject?.index_manifest_sha256 ?? "")) {
    throw new Error("l'auto-vérification n'a pas produit une preuve ERROR portant l'identité du sujet");
  }

  process.stdout.write("SECURITY_INDEX_COVERAGE_SCENARIOS_PASS\n");
} finally {
  rmSync(root, { recursive: true, force: true });
}
