// Moteur — étape VERIFY : détection de commande + exécution (pass/fail/skip).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-verify-")), "test.sqlite");

const { detectVerifyCommand, runWorkspaceVerify, isVerifyEnabled } = await import("./verify_step.ts");

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "boby-verify-ws-"));
}

test("detectVerifyCommand : package.json test > build > lint", () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
  assert.deepEqual(detectVerifyCommand(d), ["npm", "test", "--silent"]);

  const d2 = tmp();
  writeFileSync(join(d2, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
  assert.deepEqual(detectVerifyCommand(d2), ["npm", "run", "build", "--silent"]);

  const d3 = tmp();
  writeFileSync(join(d3, "package.json"), JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } }));
  assert.equal(detectVerifyCommand(d3), null, "placeholder npm init test ignoré");
});

test("detectVerifyCommand : Makefile:test et pytest", () => {
  const dm = tmp();
  writeFileSync(join(dm, "Makefile"), "test:\n\t@echo ok\n");
  assert.deepEqual(detectVerifyCommand(dm), ["make", "test"]);

  const dp = tmp();
  mkdirSync(join(dp, "tests"));
  assert.deepEqual(detectVerifyCommand(dp), ["python3", "-m", "pytest", "-q"]);
});

test("detectVerifyCommand : rien détecté → null", () => {
  assert.equal(detectVerifyCommand(tmp()), null);
});

test("runWorkspaceVerify : skip propre si aucune commande", async () => {
  const r = await runWorkspaceVerify(tmp());
  assert.equal(r.ran, false);
  assert.equal(r.ok, true);
  assert.match(r.summary, /aucun test/i);
});

test("runWorkspaceVerify : PASS quand le test sort 0", async () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"process.exit(0)\"" } }));
  const r = await runWorkspaceVerify(d);
  assert.equal(r.ran, true);
  assert.equal(r.ok, true, `attendu PASS, sortie: ${r.summary}`);
  assert.equal(r.command, "npm test --silent");
});

test("runWorkspaceVerify : ÉCHEC quand le test sort 1", async () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"process.exit(1)\"" } }));
  const r = await runWorkspaceVerify(d);
  assert.equal(r.ran, true);
  assert.equal(r.ok, false, "attendu ÉCHEC");
});

test("isVerifyEnabled : défaut true", () => {
  assert.equal(isVerifyEnabled(), true);
});
