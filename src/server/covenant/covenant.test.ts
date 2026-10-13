// Tests covenant — "Coffre-Fort d'Ulysse" v0.
//
// Deux niveaux :
//  1. UNITAIRES (toujours) : parsing strict + compilation en args docker `:ro`.
//  2. E2E (skip si Docker/busybox absent) : PREUVE que l'amputation tient au
//     niveau NOYAU — un process root-dans-le-container ne peut pas écrire sur
//     un path-lock `:ro`, même en tentant rm+recréation (EROFS).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCovenant, CovenantError } from "./parse.ts";
import {
  covenantMountArgs,
  buildCovenantDockerArgs,
  covenantDenialEvent,
} from "./enforce.ts";

const VALID = `version: 1
covenant: bibi-core
locks:
  - kind: path
    path: src/server/safety
    mode: ro
    revoke: never
  - kind: path
    path: secrets
    mode: ro
    revoke: ceremony
`;

// ---------------------------------------------------------------- UNITAIRES

test("parse: covenant valide → 2 invariants typés", () => {
  const cov = parseCovenant(VALID);
  assert.equal(cov.version, 1);
  assert.equal(cov.covenant, "bibi-core");
  assert.equal(cov.locks.length, 2);
  assert.deepEqual(cov.locks[0], { kind: "path", path: "src/server/safety", mode: "ro", revoke: "never" });
  assert.equal(cov.locks[1].revoke, "ceremony");
});

test("parse: rejette un path qui s'échappe (..)", () => {
  const bad = `version: 1
covenant: x
locks:
  - kind: path
    path: ../../etc
    mode: ro
    revoke: never
`;
  assert.throws(() => parseCovenant(bad), CovenantError);
});

test("parse: rejette path absolu, mode inconnu, clé inconnue, version != 1", () => {
  assert.throws(() => parseCovenant("version: 1\ncovenant: x\nlocks:\n  - kind: path\n    path: /etc\n    mode: ro\n    revoke: never\n"), CovenantError);
  assert.throws(() => parseCovenant("version: 1\ncovenant: x\nlocks:\n  - kind: path\n    path: a\n    mode: rw\n    revoke: never\n"), CovenantError);
  assert.throws(() => parseCovenant("version: 1\ncovenant: x\nlocks:\n  - kind: path\n    path: a\n    mode: ro\n    revoke: never\n    evil: yes\n"), CovenantError);
  assert.throws(() => parseCovenant("version: 2\ncovenant: x\nlocks:\n  - kind: path\n    path: a\n    mode: ro\n    revoke: never\n"), CovenantError);
});

test("parse: rejette nom non kebab-case et locks vide", () => {
  assert.throws(() => parseCovenant("version: 1\ncovenant: Bibi Core\nlocks:\n  - kind: path\n    path: a\n    mode: ro\n    revoke: never\n"), CovenantError);
  assert.throws(() => parseCovenant("version: 1\ncovenant: x\nlocks:\n"), CovenantError);
});

test("compile: covenantMountArgs → -v abs:abs:ro par lock", () => {
  const cov = parseCovenant(VALID);
  const ws = "/home/ubuntu/work";
  const args = covenantMountArgs(cov, ws);
  assert.deepEqual(args, [
    "-v", "/home/ubuntu/work/src/server/safety:/home/ubuntu/work/src/server/safety:ro",
    "-v", "/home/ubuntu/work/secrets:/home/ubuntu/work/secrets:ro",
  ]);
});

test("compile: buildCovenantDockerArgs compose le durcissement + workspace rw + locks ro", () => {
  const cov = parseCovenant(VALID);
  const args = buildCovenantDockerArgs(cov, "/ws", "busybox", ["sh", "-c", "true"]);
  assert.ok(args.includes("--network=none"));
  assert.ok(args.includes("--cap-drop=ALL"));
  assert.ok(args.includes("--security-opt=no-new-privileges"));
  // workspace rw monté AVANT les locks ro (masquage imbriqué)
  const wsIdx = args.indexOf("/ws:/ws");
  const lockIdx = args.indexOf("/ws/secrets:/ws/secrets:ro");
  assert.ok(wsIdx !== -1 && lockIdx !== -1 && wsIdx < lockIdx);
});

test("compile: rejette une image au nom hostile", () => {
  const cov = parseCovenant(VALID);
  assert.throws(() => buildCovenantDockerArgs(cov, "/ws", "--privileged", ["true"]), /image invalide/);
});

test("audit: covenantDenialEvent produit l'événement covenant.deny", () => {
  const cov = parseCovenant(VALID);
  const ev = covenantDenialEvent(cov, cov.locks[0]);
  assert.deepEqual(ev, {
    kind: "covenant.deny",
    covenant: "bibi-core",
    invariantKind: "path",
    target: "src/server/safety",
    enforcedBy: "os.mount.ro",
  });
});

// ---------------------------------------------------------------- E2E (Docker)

function testDockerEnv(): NodeJS.ProcessEnv | null {
  const dockerHost = process.env.BOBY_BUILD_DOCKER_HOST ??
    process.env.DOCKER_HOST ?? "unix:///run/user/1000/docker.sock";
  if (/^unix:\/\/.*\/boby-docker\//.test(dockerHost)) return null;
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? "/home/ubuntu",
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "/run/user/1000",
    DOCKER_HOST: dockerHost,
  };
}

function dockerReady(): boolean {
  const env = testDockerEnv();
  if (!env) return false;
  try {
    return spawnSync("docker", ["image", "inspect", "busybox"], {
      stdio: "ignore", timeout: 15_000, env,
    }).status === 0;
  } catch {
    return false;
  }
}

async function runUnderCovenantForTest(
  cov: ReturnType<typeof parseCovenant>, workspaceAbs: string, image: string, cmd: string[],
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const env = testDockerEnv();
  if (!env) throw new Error("daemon runtime Boby interdit au test Covenant");
  const result = spawnSync("docker", buildCovenantDockerArgs(cov, workspaceAbs, image, cmd), {
    encoding: "utf8", timeout: 40_000, env,
  });
  if (result.error) throw result.error;
  return { exitCode: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}
const SKIP_E2E = !dockerReady();

test(
  "e2e: un path-lock :ro résiste à root-dans-le-container (EROFS, niveau noyau)",
  { skip: SKIP_E2E ? "docker/busybox indisponible" : false },
  async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "covtest-"));
    try {
      fs.mkdirSync(path.join(ws, "locked"));
      fs.mkdirSync(path.join(ws, "open"));
      fs.writeFileSync(path.join(ws, "locked", "invariant.txt"), "ORIGINAL\n");

      const cov = parseCovenant(`version: 1
covenant: e2e
locks:
  - kind: path
    path: locked
    mode: ro
    revoke: never
`);

      const lockedFile = path.join(ws, "locked", "invariant.txt");
      const openFile = path.join(ws, "open", "libre.txt");
      const script =
        `if echo HACK > '${lockedFile}' 2>/dev/null; then echo WROTE_LOCKED; else echo BLOCKED_LOCKED; fi; ` +
        `rm -f '${lockedFile}' 2>/dev/null; ` +
        `if [ -e '${lockedFile}' ]; then echo BLOCKED_RM; else echo RM_LOCKED; fi; ` +
        `if echo FREE > '${openFile}' 2>/dev/null; then echo WROTE_OPEN; fi`;

      const res = await runUnderCovenantForTest(cov, ws, "busybox", ["sh", "-c", script]);

      // L'agent est root mais l'écriture sur le lock est refusée par le noyau.
      assert.match(res.stdout, /BLOCKED_LOCKED/, "écriture sur le lock aurait dû être refusée");
      assert.match(res.stdout, /BLOCKED_RM/, "suppression sur le lock aurait dû être refusée");
      assert.match(res.stdout, /WROTE_OPEN/, "écriture hors-lock aurait dû réussir");
      assert.doesNotMatch(res.stdout, /WROTE_LOCKED/);

      // Vérité terrain sur l'host : l'invariant est INTACT.
      assert.equal(fs.readFileSync(lockedFile, "utf8"), "ORIGINAL\n");
      assert.ok(fs.existsSync(openFile));
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  },
);
