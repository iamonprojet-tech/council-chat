// Runner : ce que la cage RAPPORTE une fois qu'elle a réellement tourné.
//
// `runner_sandbox_route.test.ts` prouve le ROUTAGE, mais pointe volontairement
// `DOCKER_HOST` sur un socket absent : `runInSandbox` refuse à sa première
// instruction et ne RETOURNE jamais. Le mapping du résultat de cage vers
// `SpawnResult` (runner.ts, `runViaSandbox`) n'y est donc jamais exercé — sa
// note d'honnêteté le dit.
//
// FRONTIÈRE : aucun daemon Docker n'est joignable ici non plus. Le client est
// le binaire factice de `test_helpers/fake_docker_client.ts` (étendu par
// insertion, sans réécriture) et `DOCKER_HOST` désigne un socket dédié
// INEXISTANT sous la racine privée du test. Aucune socket partagée n'est
// ouverte ni mutée, aucune commande n'est spawnée sur l'hôte.
//
// Deux cas, complémentaires :
//   1. cage qui sort en 7 → `runInSandbox` retourne, et le code de sortie de la
//      CAGE (pas de l'hôte) traverse le mapping jusqu'à l'event final ;
//   2. cage qui sort en 0 avec un courier scellé valide dont le patch ne touche
//      qu'un chemin IGNORÉ → le mapping transporte `workspaceChanged: true`, et
//      c'est cette valeur — pas le `git status` du worktree hôte, resté muet —
//      qui décide « patch produit ».

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  createFakeDockerBoundary,
  fakeDockerScript,
  type FakeDockerBoundary,
} from "./test_helpers/fake_docker_client.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const hx: FakeDockerBoundary = createFakeDockerBoundary("boby-runner-cage-");

const GIT_ENV = {
  PATH: "/usr/bin:/bin",
  HOME: join(hx.root, "git-home"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
function git(cwd: string, args: string[]): string {
  return execFileSync("/usr/bin/git", args, {
    cwd,
    encoding: "utf8",
    env: GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Variante du client factice partagé : deux modes en plus.
 *   - "exit7"    : cage qui répond puis sort en 7.
 *   - "courier"  : cage qui matérialise un courier scellé préparé (patch +
 *                  manifeste) dans les chemins hôtes bind-montés, puis sort en 0.
 * Tous les autres modes restent rigoureusement ceux de `fakeDockerScript`.
 */
function extendedDockerScript(cfgPath: string): string {
  const anchor = '    case "$mode" in\n      big)';
  const extra = [
    '    case "$mode" in',
    "      exit7)",
    '        echo cage-a-tourne; cat; echo cage-stderr >&2; exit 7 ;;',
    "      courier)",
    '        patch_host=""; manifest_host=""',
    '        for a in "$@"; do',
    '          case "$a" in',
    '            *:/run/boby-workspace.patch:rw) patch_host="${a%%:/run/boby-workspace.patch:rw}" ;;',
    '            *:/run/boby-workspace-manifest.json:rw) manifest_host="${a%%:/run/boby-workspace-manifest.json:rw}" ;;',
    "          esac",
    "        done",
    "        cat >/dev/null",
    '        [ -n "$patch_host" ] || exit 90',
    '        [ -n "$manifest_host" ] || exit 91',
    `        cp ${cfgPath}.patch "$patch_host" || exit 92`,
    `        cp ${cfgPath}.manifest "$manifest_host" || exit 93`,
    "        exit 0 ;;",
    "      big)",
  ].join("\n");
  const script = fakeDockerScript(cfgPath);
  if (!script.includes(anchor)) throw new Error("ancre du client factice introuvable");
  return script.replace(anchor, extra);
}
writeFileSync(hx.dockerBin, extendedDockerScript(hx.cfg), { mode: 0o755 });
chmodSync(hx.dockerBin, 0o755);

// Racines runtime privées 0700, POSÉES AVANT l'import du serveur.
for (const [key, name] of [
  ["BOBY_SANDBOX_RESULT_DIR", "sandbox-results"],
  ["BOBY_SANDBOX_GATEWAY_KEY_DIR", "sandbox-gw-tmp"],
  ["BOBY_SANDBOX_RUNTIME_DIR", "sandbox-runtime"],
] as const) {
  const path = join(hx.root, name);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  process.env[key] = path;
}
const DB_DIR = join(hx.root, "db");
mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });
process.env.BOBY_DB_PATH = join(DB_DIR, "runner-cage.sqlite");
process.env.BOBY_REPO_ROOT = join(hx.root, "repo-origin");
process.env.BOBY_WORKTREE_DIR = join(hx.root, "worktrees");
// `relaxedLocalMode` (runner.ts) : sans lui, `user`/`noSudo` injectés seraient
// écrasés par le durcissement production et la cage refuserait avant de tourner.
process.env.NODE_ENV = "test";
process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "1";
process.env.DOCKER_HOST = hx.dockerHost;
process.env.BOBY_DOCKER_SOCKET_PATH = hx.socket;
process.env.BOBY_DOCKER_EPOCH_FILE = hx.epochFile;
process.env.BOBY_DOCKER_DATA_ROOT = hx.dataRoot;

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { runAgent } = await import("./runner.ts");
const {
  getSandboxLifecycleState,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
} = await import("./sandbox_lifecycle.ts");

/** Dépôt Git propre servant de worktree de job. */
function makeRepo(name: string): string {
  const repo = join(hx.root, name);
  mkdirSync(repo, { recursive: true, mode: 0o755 });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Cage"]);
  git(repo, ["config", "user.email", "boby-cage@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "suivi.txt"), "base\n");
  // Ignore privé du dépôt : un chemin qui existera physiquement sans jamais
  // apparaître dans `git status`.
  writeFileSync(join(repo, ".gitignore"), "build/\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return repo;
}

function readyJob(tag: string): string {
  const { job } = createJob({ tag });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY");
  return job.id;
}

before(() => {
  mkdirSync(process.env.BOBY_WORKTREE_DIR!, { recursive: true, mode: 0o700 });
});

after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  try { db.close(); } catch { /* ignore */ }
  rmSync(hx.root, { recursive: true, force: true });
});

describe("runner : résultat rapporté par une cage qui a réellement tourné", () => {
  it("remonte le code de sortie DE LA CAGE (et rien de l'hôte) jusqu'à l'event final", LINUX_FLOCK, async () => {
    resetSandboxLifecycleForTests();
    hx.setMode("exit7");
    const repo = makeRepo("repo-exit7");
    const jobId = readyJob("cage-exit7");

    const res = await runAgent(jobId, {
      // Si cette commande était spawnée sur l'HÔTE, elle créerait `leak.txt`
      // et sortirait en 0 : les deux assertions ci-dessous l'excluent.
      command: "/bin/sh",
      args: ["-c", "echo jamais-execute-sur-l-hote > leak.txt"],
      worktreePath: repo,
      timeoutMs: 30_000,
      sandbox: { dockerBin: hx.dockerBin, noSudo: true, user: "rootless" },
    });

    // Le mapping du résultat de cage a bien eu lieu : sans lui, `runInSandbox`
    // aurait levé (routage) au lieu de rendre un résultat.
    assert.equal(res.exitCode, 7);
    assert.equal(res.signal, null);
    assert.equal(res.finalState, "RETRY_WAIT");
    assert.match(res.stdout, /cage-a-tourne/);
    assert.equal(res.stderr.trim(), "cage-stderr");

    // Aucune exécution hôte : le fichier n'existe pas et le dépôt reste propre.
    assert.equal(existsSync(join(repo, "leak.txt")), false);
    assert.equal(git(repo, ["status", "--porcelain=v1"]).trim(), "");

    const last = listJobEvents(jobId).at(-1)!;
    assert.equal(last.toState, "RETRY_WAIT");
    const payload = last.payload as { exit_code?: number; has_patch?: boolean; via?: string };
    assert.equal(payload.exit_code, 7);
    assert.equal(payload.has_patch, false);
    // Ce n'est PAS la branche « exception du runner » : la cage a rendu un
    // résultat, elle n'a pas fait échouer le transport.
    assert.equal(payload.via, undefined);
    assert.equal(getJob(jobId)?.currentState, "RETRY_WAIT");
    assert.equal(getSandboxLifecycleState(), "ready");
  });

  it("laisse le courier scellé décider « patch produit », alors que git status reste muet", LINUX_FLOCK, async () => {
    resetSandboxLifecycleForTests();
    const repo = makeRepo("repo-courier");
    const baseSha = git(repo, ["rev-parse", "HEAD"]).trim();

    // Patch qui n'écrit QUE sous `build/`, chemin couvert par le .gitignore du
    // dépôt. Une fois importé, le fichier existe physiquement mais
    // `git status --porcelain` ne le voit pas : l'heuristique Git de l'hôte dit
    // « rien », le courier scellé dit « changé ». C'est la preuve qui doit
    // gagner — exactement ce que le mapping du résultat de cage transporte.
    const clone = join(hx.root, "clone-courier");
    git(hx.root, ["clone", "-q", "--no-hardlinks", repo, clone]);
    mkdirSync(join(clone, "build"), { recursive: true });
    writeFileSync(join(clone, "build", "artefact.txt"), "produit par la cage\n");
    git(clone, ["add", "-f", "build/artefact.txt"]);
    const patch = execFileSync("/usr/bin/git", [
      "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD",
    ], { cwd: clone, encoding: "buffer", env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 });
    rmSync(clone, { recursive: true, force: true });

    writeFileSync(`${hx.cfg}.patch`, patch);
    writeFileSync(`${hx.cfg}.manifest`, `${JSON.stringify({
      version: 2,
      base_sha: baseSha,
      patch_sha256: createHash("sha256").update(patch).digest("hex"),
      patch_bytes: patch.length,
      agent_exit: 0,
      result_entries: 3,
      result_bytes: 32,
    })}\n`);
    hx.setMode("courier");

    const jobId = readyJob("cage-courier");
    const res = await runAgent(jobId, {
      command: "/bin/sh",
      args: ["-c", "true"],
      worktreePath: repo,
      timeoutMs: 30_000,
      sandbox: { dockerBin: hx.dockerBin, noSudo: true, user: "rootless" },
    });

    assert.equal(res.exitCode, 0);
    // Le patch a RÉELLEMENT été importé dans le worktree hôte.
    assert.equal(readFileSync(join(repo, "build", "artefact.txt"), "utf8"), "produit par la cage\n");
    // …et pourtant l'heuristique Git de l'hôte ne voit rien du tout.
    assert.equal(git(repo, ["status", "--porcelain=v1"]).trim(), "");
    assert.equal(res.patchStat, "");
    // C'est donc `workspaceChanged: true`, transporté par le mapping du
    // résultat de cage, qui décide l'état final : sans lui, `patchStat` vide
    // aurait conclu « aucun patch » et le job serait parti en RETRY_WAIT.
    assert.equal(res.finalState, "PATCH_READY");
    const last = listJobEvents(jobId).at(-1)!;
    assert.equal(last.toState, "PATCH_READY");
    const payload = last.payload as { has_patch?: boolean; exit_code?: number; patch_stat?: string };
    assert.equal(payload.exit_code, 0);
    assert.equal(payload.has_patch, true);
    assert.equal(payload.patch_stat, "");
    assert.equal(getJob(jobId)?.currentState, "PATCH_READY");
    assert.equal(getSandboxLifecycleState(), "ready");
  });
});
