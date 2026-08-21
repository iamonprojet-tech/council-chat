import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  EXECUTOR_CAGE_LIFECYCLE_WIRED,
  preflightExecutorCage,
  probeExecutorCage,
} from "./executor_cage.ts";

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

test("probeExecutorCage refuse tout exécutant, sans injection ni dépendance", () => {
  for (const executor of ["claude-code", "codex"] as const) {
    const probe = probeExecutorCage(executor);
    assert.equal(probe.ok, false);
    assert.equal(probe.code, "lifecycle_unwired");
    assert.equal(probe.executor, executor);
    assert.match(probe.reason, /frontière Docker lifecycle non migrée/);
  }
  // Aucun point d'injection : un second argument ne peut pas ouvrir la cage.
  assert.equal(probeExecutorCage.length, 1);
});

test("preflightExecutorCage reste fermé et nomme l'exécutant refusé", () => {
  const result = preflightExecutorCage("claude-code");
  assert.equal(result.ok, false);
  assert.deepEqual(result.probes.map((probe) => probe.code), ["lifecycle_unwired"]);
  assert.match(result.error, /^claude-code : cage WorkOrder désactivée/);
  assert.equal(preflightExecutorCage.length, 1);
  // Le drapeau de release reste faux : la cage est reportée à un lot futur.
  assert.equal(EXECUTOR_CAGE_LIFECYCLE_WIRED, false);
});

test("l'implémentation dormante de la cage a disparu du module, sans chemin Docker résiduel", () => {
  const cage = source("src/server/sandbox/executor_cage.ts");
  // Retrait prouvé : plus aucun symbole de l'implémentation Docker rootless.
  for (const removed of [
    "runExecutorInCage",
    "assertWorktreeWithinBudget",
    "captureGitPointer",
    "assertGitPointerUnchanged",
    "ExecutorCageIntegrityError",
    "EXECUTOR_CAGE_IMAGES",
    "reviewerFor",
  ]) {
    assert.doesNotMatch(cage, new RegExp(removed), `symbole dormant encore présent : ${removed}`);
  }
  // Fail-closed structurel : aucun moyen d'atteindre Docker depuis ce module.
  for (const forbidden of [
    /spawn(?:Sync)?\s*\(/,
    /child_process/,
    /"docker"/,
    /runInSandbox/,
    /docker-sandbox/,
    /sandbox_gateway/,
    /agent-builder/,
  ]) {
    assert.doesNotMatch(cage, forbidden, `chemin Docker résiduel : ${forbidden}`);
  }
  // Le refus est inconditionnel : aucune branche dans le probe.
  const probe = cage.slice(cage.indexOf("export function probeExecutorCage"));
  const body = probe.slice(0, probe.indexOf("\n}"));
  assert.doesNotMatch(body, /\bif\b|\?|&&|\|\|/, "le refus doit rester inconditionnel");
  assert.match(body, /code: "lifecycle_unwired"/);
});

test("le chemin produit executor n'appelle plus aucune cage et refuse l'isolation sandbox", () => {
  const executor = source("src/server/executor.ts");
  assert.doesNotMatch(executor, /runExecutorInCage/);
  assert.doesNotMatch(executor, /preflightSandboxProject/);
  assert.doesNotMatch(executor, /createSandboxWorktree/);
  // La garde preflight reste dans le chemin produit et refuse sans condition.
  const gate = executor.indexOf('if (isolation === "sandbox") {');
  assert.ok(gate >= 0, "la garde d'isolation doit exister dans le chemin produit");
  const gateBody = executor.slice(gate, gate + 700);
  assert.match(gateBody, /preflightExecutorCage\(wo\.executor\)/);
  assert.match(gateBody, /security\.executor_cage_blocked/);
  assert.match(gateBody, /Cage WorkOrder indisponible avant consommation de l'approbation/);
  // La consommation one-shot du work order vient APRÈS le refus : une
  // approbation n'est jamais brûlée par un run sandbox impossible.
  assert.ok(executor.indexOf("consumeAndCreateRun(") > gate);
});

test("les capacités actives du module executor restent exportées", () => {
  const executor = source("src/server/executor.ts");
  for (const kept of [
    "export function decideSandboxRun",
    "export function getSandboxState",
    "export function verificationPath",
    "export function resolveIsolation",
    "export async function startExecution",
    "export function cancelExecution",
    "export interface SandboxRunState",
  ]) {
    assert.ok(executor.includes(kept), `capacité active perdue : ${kept}`);
  }
  // Le tri d'un run sandbox déjà en base (héritage) reste servi par l'API HTTP.
  const app = source("src/server/app.ts");
  assert.match(app, /decideSandboxRun/);
  assert.match(app, /getSandboxState/);
});
