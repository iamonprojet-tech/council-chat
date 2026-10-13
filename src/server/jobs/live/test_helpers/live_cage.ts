// Fixtures partagées des suites LIVE de la cage Docker (hors dénominateur de
// couverture : chemin `test_helpers/`).

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SandboxRunOptions } from "../../docker-sandbox.ts";

const GIT = "/usr/bin/git";

export const DOCKER_BIN = process.env.BOBY_EXECUTOR_DOCKER_BIN?.trim() || "docker";

/** Vrai seulement quand le runner a prouvé la frontière daemon éphémère. */
export const LIVE = process.env.BOBY_DOCKER_REQUIRE_DEDICATED === "1" &&
  (process.env.BOBY_DOCKER_SOCKET_PATH ?? "").includes("/boby-build-test/");

export interface LiveFixture {
  root: string;
  repo: string;
  cleanup(): void;
}

function git(cwd: string, args: readonly string[]): void {
  const result = spawnSync(GIT, args, {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: join(cwd, ".test-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** Racines runtime privées, aux noms exigés par la frontière lifecycle. */
export function liveFixture(): LiveFixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sandbox-live-")));
  chmodSync(root, 0o700);
  for (const [key, name] of [
    ["BOBY_SANDBOX_RESULT_DIR", "sandbox-results"],
    ["BOBY_SANDBOX_GATEWAY_KEY_DIR", "sandbox-gw-tmp"],
    ["BOBY_SANDBOX_RUNTIME_DIR", "sandbox-runtime"],
  ] as const) {
    const path = join(root, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    process.env[key] = path;
  }
  const repo = join(root, "repo");
  mkdirSync(repo, { mode: 0o755 });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Live"]);
  git(repo, ["config", "user.email", "boby-live@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "avant\n");
  writeFileSync(join(repo, "supprime.txt"), "a supprimer\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base live"]);
  return { root, repo, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Recommit l'état courant : une suite live enchaîne plusieurs cages RW. */
export function commitAll(repo: string, message: string): void {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
}

export function cageOptions(repo: string, overrides: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: repo,
    workspaceMode: "ro",
    command: "/bin/sh",
    args: ["-c", "echo boby-live-ok"],
    dockerBin: DOCKER_BIN,
    noSudo: true,
    timeoutMs: 120_000,
    ...overrides,
  } as SandboxRunOptions;
}
