// Poste sans cage (app Mac, `BOBY_SANDBOX_ABSENT=1`) : la cage est déclarée absente pour
// toute la vie du processus, et chaque porte qui l'exige refuse avec le même message, avant
// la moindre commande Docker. Le VPS (daemon dédié exigé) ne peut pas entrer dans ce mode.

import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-sandbox-absent-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_SANDBOX_RUNTIME_DIR = join(TMP, "sandbox-runtime");
process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR = join(TMP, "sandbox-gw-tmp");
process.env.BOBY_SANDBOX_RESULT_DIR = join(TMP, "sandbox-results");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const lifecycle = await import("./sandbox_lifecycle.ts");
const { runInSandbox } = await import("./docker-sandbox.ts");
const { probeExecutorCage } = await import("../sandbox/executor_cage.ts");
const { assertWriteAllowed, WriteRefusedError } = await import("../projects/guards.ts");
const { ensureRepoExists } = await import("../projects/workspace.ts");
const { db } = await import("../db.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

const MESSAGE = lifecycle.SANDBOX_ABSENT_MESSAGE;
const refusesWithMessage = (e: unknown): boolean => e instanceof Error && e.message.includes(MESSAGE);

test("le mode sans cage exige le drapeau explicite et n'existe jamais avec le daemon dédié (VPS)", () => {
  const ask = lifecycle.sandboxAbsentRequested;
  assert.equal(ask({}), false);
  assert.equal(ask({ BOBY_SANDBOX_ABSENT: "true" }), false);
  assert.equal(ask({ BOBY_SANDBOX_ABSENT: "0" }), false);
  assert.equal(ask({ BOBY_SANDBOX_ABSENT: "1" }), true);
  assert.equal(ask({ BOBY_SANDBOX_ABSENT: "1", BOBY_DOCKER_REQUIRE_DEDICATED: "1" }), false);
  assert.equal(ask({ BOBY_DOCKER_REQUIRE_DEDICATED: "1" }), false);
});

test("l'absence ne se déclare pas pendant qu'une exécution confinée tient une lease", () => {
  const lease = lifecycle.acquireSandboxLifecycleLease();
  try {
    assert.throws(() => lifecycle.markSandboxLifecycleAbsent(), /absence déclarée après initialisation/);
    assert.equal(lifecycle.isSandboxLifecycleAbsent(), false);
  } finally {
    lease.release();
  }
});

test("cage absente : aucune lease, aucune initialisation, aucun retour à « ready »", async () => {
  lifecycle.markSandboxLifecycleAbsent();
  assert.equal(lifecycle.isSandboxLifecycleAbsent(), true);
  assert.equal(lifecycle.getSandboxLifecycleState(), "degraded");
  assert.equal(lifecycle.isSandboxLifecycleReady(), false);
  assert.throws(() => lifecycle.acquireSandboxLifecycleLease(), refusesWithMessage);
  await assert.rejects(lifecycle.initializeSandboxLifecycleRuntime({
    journalRoot: process.env.BOBY_SANDBOX_RUNTIME_DIR!,
    keyRoot: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR!,
    resultRoot: process.env.BOBY_SANDBOX_RESULT_DIR!,
  }), refusesWithMessage);
  assert.equal(existsSync(process.env.BOBY_SANDBOX_RUNTIME_DIR!), false, "aucune racine runtime créée");
  // L'arrêt n'a rien à prouver (aucun conteneur n'a pu naître) et ne rouvre pas les admissions.
  assert.deepEqual(lifecycle.probeSandboxLifecycleResidues({
    keyRoot: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR!,
    resultRoot: process.env.BOBY_SANDBOX_RESULT_DIR!,
  }), { clean: true });
  assert.equal(lifecycle.getSandboxLifecycleState(), "degraded");
  assert.throws(() => lifecycle.acquireSandboxLifecycleLease(), refusesWithMessage);
  // Une seconde déclaration est sans effet de bord.
  lifecycle.markSandboxLifecycleAbsent();
  assert.equal(lifecycle.isSandboxLifecycleReady(), false);
});

test("cage absente : runInSandbox refuse sans lancer une seule commande Docker", async () => {
  const calls = join(TMP, "docker-calls.log");
  const fakeDocker = join(TMP, "docker-fake.sh");
  // Un daemon qui répondrait à tout : le refus ne doit pas dépendre de son absence.
  writeFileSync(fakeDocker, `#!/bin/sh\necho "$@" >> '${calls}'\nprintf '28.0.0\\n'\nexit 0\n`, { mode: 0o700 });
  chmodSync(fakeDocker, 0o700);
  await assert.rejects(runInSandbox({
    worktreePath: TMP,
    command: "sh",
    args: ["-c", "touch /workspace/escaped"],
    dockerBin: fakeDocker,
    noSudo: true,
  }), refusesWithMessage);
  assert.equal(existsSync(calls) ? readFileSync(calls, "utf8") : "", "", "aucun appel Docker");
  assert.equal(existsSync(join(TMP, "escaped")), false);
});

test("cage absente : le préflight des WorkOrders confinés refuse avant tout le reste", () => {
  const probe = probeExecutorCage("claude-code", {
    env: { ANTHROPIC_API_KEY: "cle-de-test" },
    daemonBoundaryReady: () => ({ ok: true }),
    lifecycleState: () => "ready",
    dockerAvailability: () => ({ available: true, binary: "docker", useSudo: false }),
    dockerRootless: () => true,
    inspectImage: () => true,
  });
  assert.equal(probe.ok, false);
  assert.equal(probe.code, "lifecycle_unavailable");
  assert.equal(probe.reason, MESSAGE);
});

test("cage absente : l'écriture dans un projet est refusée avec le message du poste", async () => {
  const repo = await ensureRepoExists("poste-sans-cage");
  const saved = process.env.BOBY_SANDBOX_ACTIVE;
  process.env.BOBY_SANDBOX_ACTIVE = "true";
  try {
    assert.throws(
      () => assertWriteAllowed({ project: { id: "p1", repo_path: repo, slug: "poste-sans-cage" } }),
      (e: unknown) => e instanceof WriteRefusedError && e.reason === MESSAGE,
    );
  } finally {
    if (saved === undefined) delete process.env.BOBY_SANDBOX_ACTIVE;
    else process.env.BOBY_SANDBOX_ACTIVE = saved;
  }
});
