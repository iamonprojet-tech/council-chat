// Repli par défaut du runtime de cage : client « docker » du PATH et racines
// runtime déduites du répertoire de travail.
//
// FRONTIÈRE : le `docker` résolu ici est le client factice du test, placé en
// tête de PATH ; `DOCKER_HOST` désigne un socket dédié INEXISTANT sous la
// racine privée du test. Aucun daemon n'est contacté, aucune socket partagée
// n'est ouverte ni mutée. Le répertoire de travail est déplacé dans cette même
// racine privée : les racines de repli (`<cwd>/data/...`) ne peuvent donc rien
// écrire dans le dépôt.
//
// Ce cas est le seul qui prouve le chemin sans configuration explicite : c'est
// celui d'une instance fraîchement déployée, où `BOBY_SANDBOX_*` n'est pas
// encore posé et où le binaire n'est pas surchargé.
//
// BOBY-AUDIT-0009 : sous `node --test`, la racine de données par défaut est un
// répertoire jetable (fail-closed, cf src/server/data_root.ts) — sans quoi une
// suite lancée depuis le checkout de production écrirait dans ses données. Ce
// test pose donc EXPLICITEMENT `BOBY_DATA_ROOT=<cwd>/data`, c'est-à-dire la
// valeur que la production résout d'elle-même. La résolution `<cwd>/data` hors
// lanceur de tests est prouvée séparément par src/server/data_root.test.ts.

import { strict as assert } from "node:assert";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { runInSandbox } from "./docker-sandbox.ts";
import {
  getSandboxLifecycleState,
  releaseSandboxLifecycleRuntimeLock,
} from "./sandbox_lifecycle.ts";
import {
  createFakeDockerBoundary,
  FAKE_CAGE_MARKER,
  type FakeDockerBoundary,
  // BROUILLON : destination finale
  // src/server/jobs/test_helpers/fake_docker_client.ts (import relatif
  // "./test_helpers/fake_docker_client.ts").
} from "./test_helpers/fake_docker_client.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

let hx: FakeDockerBoundary;
let cwd: string;
let worktree: string;
const savedEnv = new Map<string, string | undefined>();
let savedCwd = "";

function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

before(() => {
  hx = createFakeDockerBoundary("boby-default-roots-");
  cwd = join(hx.root, "cwd");
  worktree = join(hx.root, "repo");
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(worktree, { mode: 0o755 });
  writeFileSync(join(worktree, "fichier.txt"), "contenu\n");
  // Le client par défaut est cherché sous le nom « docker » dans le PATH.
  const bin = join(hx.root, "bin");
  mkdirSync(bin, { mode: 0o700 });
  copyFileSync(hx.dockerBin, join(bin, "docker"));
  chmodSync(join(bin, "docker"), 0o755);
  setEnv("PATH", `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`);
  // Aucune racine runtime configurée : c'est le cœur du cas.
  setEnv("BOBY_SANDBOX_RESULT_DIR", undefined);
  setEnv("BOBY_SANDBOX_GATEWAY_KEY_DIR", undefined);
  setEnv("BOBY_SANDBOX_RUNTIME_DIR", undefined);
  setEnv("BOBY_DOCKER_REQUIRE_DEDICATED", "1");
  setEnv("DOCKER_HOST", hx.dockerHost);
  setEnv("BOBY_DOCKER_SOCKET_PATH", hx.socket);
  setEnv("BOBY_DOCKER_EPOCH_FILE", hx.epochFile);
  setEnv("BOBY_DOCKER_DATA_ROOT", hx.dataRoot);
  savedCwd = process.cwd();
  process.chdir(cwd);
  // Valeur identique à ce que la production déduit du cwd (voir en-tête).
  setEnv("BOBY_DATA_ROOT", join(cwd, "data"));
});

after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  if (savedCwd) process.chdir(savedCwd);
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (hx) rmSync(hx.root, { recursive: true, force: true });
});

describe("runInSandbox — configuration par défaut", () => {
  it("utilise le client docker du PATH et les racines runtime sous le cwd", LINUX_FLOCK, async () => {
    const result = await runInSandbox({
      worktreePath: worktree,
      workspaceMode: "ro",
      command: "/bin/sh",
      args: ["-c", "echo ok"],
      noSudo: true,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.trim(), FAKE_CAGE_MARKER);
    // Aucun binaire n'a été imposé : l'invocation auditée nomme « docker ».
    assert.match(result.invocation, /^docker run --cidfile /);

    // Les trois racines de repli ont bien été matérialisées sous le cwd, avec
    // l'identité persistante du propriétaire — c'est ce que le lifecycle
    // exigera au prochain démarrage pour réconcilier ses résidus.
    const journalRoot = join(cwd, "data", "sandbox-runtime");
    assert.equal(existsSync(journalRoot), true);
    assert.match(readFileSync(join(journalRoot, "owner-id"), "utf8").trim(), /^[a-f0-9]{32}$/);
    assert.equal(existsSync(join(journalRoot, "runtime.lock")), true);
    // Fin prouvée : le journal du run est retiré, la racine n'en garde aucun.
    assert.deepEqual(readdirSync(journalRoot).filter((name) => name.endsWith(".json")), []);
    assert.equal(getSandboxLifecycleState(), "ready");
  });
});
