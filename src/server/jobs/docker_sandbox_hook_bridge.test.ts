// Spec 008 — `buildDockerArgs({ hookBridge })` : exactement deux `-v` de plus, sinon argv inchangé.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  HOOK_BRIDGE_CAGE_SHIM_DIR,
  HOOK_BRIDGE_CAGE_SOCKET,
  buildDockerArgs,
  type SandboxRunOptions,
} from "./docker-sandbox.ts";

const ROOT = mkdtempSync(join(tmpdir(), "boby-hook-mounts-"));
const WORKTREE = join(ROOT, "worktree");
mkdirSync(WORKTREE);
after(() => rmSync(ROOT, { recursive: true, force: true }));

function baseOpts(over: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: WORKTREE,
    workspaceMode: "ro",
    command: "claude",
    args: ["--print"],
    imageTag: "boby/sandbox-agent-claude:v1",
    user: "rootless",
    ...over,
  };
}

const bridge = { socketPath: join(ROOT, "cli-hooks", "bridge.sock"), shimDir: join(ROOT, "cli-hooks", "runs", "run-1") };

test("hookBridge : ajoute exactement `-v <sock>:/run/boby/hooks.sock` et `-v <shimDir>:/run/boby/shim:ro`, le reste est identique", () => {
  const without = buildDockerArgs(baseOpts());
  const withBridge = buildDockerArgs(baseOpts({ hookBridge: bridge }));
  assert.equal(withBridge.length, without.length + 4);
  const added = withBridge.filter((a) => !without.includes(a));
  assert.deepEqual(added, [
    `${bridge.socketPath}:${HOOK_BRIDGE_CAGE_SOCKET}`,
    `${bridge.shimDir}:${HOOK_BRIDGE_CAGE_SHIM_DIR}:ro`,
  ]);
  for (const mount of added) {
    const i = withBridge.indexOf(mount);
    assert.equal(withBridge[i - 1], "-v", mount);
  }
  // Les deux montages précèdent l'image et la commande, après les montages existants.
  assert.ok(withBridge.indexOf(added[0]) < withBridge.indexOf("boby/sandbox-agent-claude:v1"));
  // Sans l'option : snapshot inchangé (aucun chemin /run/boby).
  assert.equal(without.some((a) => a.includes("/run/boby")), false);
  assert.deepEqual(buildDockerArgs(baseOpts()), without);
});

test("hookBridge : chemins relatifs, avec `:` ou caractères de contrôle refusés", () => {
  assert.throws(() => buildDockerArgs(baseOpts({ hookBridge: { ...bridge, socketPath: "relative/b.sock" } })), /hookBridge\.socketPath invalide/);
  assert.throws(() => buildDockerArgs(baseOpts({ hookBridge: { ...bridge, shimDir: "/tmp/a:b" } })), /hookBridge\.shimDir invalide/);
  assert.throws(() => buildDockerArgs(baseOpts({ hookBridge: { ...bridge, shimDir: "/tmp/a\nb" } })), /hookBridge\.shimDir invalide/);
  assert.throws(() => buildDockerArgs(baseOpts({ hookBridge: { ...bridge, socketPath: "/tmp/../etc/sock" } })), /hookBridge\.socketPath invalide/);
});

test("BOBY_HOOK_TOKEN passe en `-e BOBY_HOOK_TOKEN` sans valeur (jeton hors argv docker), les autres BOBY_HOOK_* avec valeur", () => {
  // Valeur de fixture volontairement basse-entropie (hygiène gitleaks) : seule sa présence compte.
  const fixtureToken = "x".repeat(32);
  const args = buildDockerArgs(baseOpts({
    hookBridge: bridge,
    env: { BOBY_HOOK_SOCK: HOOK_BRIDGE_CAGE_SOCKET, BOBY_HOOK_RUN: "run-1", BOBY_HOOK_TOKEN: fixtureToken },
  }));
  assert.ok(args.includes("BOBY_HOOK_TOKEN"));
  assert.equal(args.some((a) => a.includes(fixtureToken)), false, "le jeton ne doit pas apparaître dans l'argv");
  assert.ok(args.includes(`BOBY_HOOK_SOCK=${HOOK_BRIDGE_CAGE_SOCKET}`));
  assert.ok(args.includes("BOBY_HOOK_RUN=run-1"));
});
