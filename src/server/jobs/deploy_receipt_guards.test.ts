// Deploy gate : refus de gel sur branche logique dérivée, et refus de
// relecture d'un reçu figé incohérent.
//
// Les suites existantes couvrent le chemin nominal et la falsification d'un
// blob. Manquent trois refus : la branche `feat/job-*` qui a avancé hors de la
// base immuable, un reçu dont le commit_sha vient d'ailleurs, et un reçu dont
// la taille de diff ne correspond plus aux octets réels.
//
// Aucun réseau, aucun remote : tout se passe dans des dépôts jetables.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  freezePatchForApproval,
  readFrozenPatch,
} from "./deploy.ts";

const ROOTS: string[] = [];

after(() => {
  for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} : ${res.stderr}`);
  return res.stdout;
}

/**
 * Dépôt jetable sur la branche logique du job : deux commits (pour disposer de
 * deux SHA distincts) puis une modification non commitée = le patch à figer.
 */
function makeJobRepo(jobId: string): {
  root: string;
  branch: string;
  firstSha: string;
  headSha: string;
} {
  const branch = `feat/job-${jobId}`;
  const root = mkdtempSync(join(tmpdir(), "boby-deploy-guard-"));
  ROOTS.push(root);
  git(root, "init", "-q", "-b", branch, ".");
  git(root, "config", "user.email", "test@boby.local");
  git(root, "config", "user.name", "boby-test");
  git(root, "config", "core.ignoreCase", "false");
  git(root, "config", "core.fileMode", "true");
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "base");
  const firstSha = git(root, "rev-parse", "HEAD").trim();
  writeFileSync(join(root, "README.md"), "base 2\n");
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "base2");
  const headSha = git(root, "rev-parse", "HEAD").trim();
  writeFileSync(join(root, "change.txt"), "contenu approuvé\n");
  return { root, branch, firstSha, headSha };
}

describe("deploy.freezePatchForApproval — branche logique", () => {
  it("refuse de figer quand refs/heads/feat/job-* a quitté la base immuable", () => {
    const { root, branch, firstSha, headSha } = makeJobRepo("branch-drift");
    // HEAD détaché sur la base immuable annoncée, mais la branche logique du
    // job pointe ailleurs : le reçu ne pourrait plus être rejoué de façon sûre.
    git(root, "checkout", "-q", "--detach", firstSha);
    git(root, "branch", "-q", "-f", branch, headSha);
    assert.equal(git(root, "rev-parse", "HEAD").trim(), firstSha);

    assert.throws(
      () => freezePatchForApproval({
        jobId: "branch-drift",
        worktreePath: root,
        branch,
        intent: "patch",
        expectedBaseSha: firstSha,
      }),
      /branche logique du job ne pointe pas sur la base immuable/,
    );
    // Refus sans effet de bord : la branche n'a pas été déplacée.
    assert.equal(git(root, "rev-parse", branch).trim(), headSha);
  });
});

describe("deploy.readFrozenPatch — reçu incohérent", () => {
  it("refuse un reçu dont le commit ne correspond plus au tree approuvé", () => {
    const { root, branch, headSha } = makeJobRepo("receipt-commit");
    const frozen = freezePatchForApproval({
      jobId: "receipt-commit",
      worktreePath: root,
      branch,
      intent: "patch",
      expectedBaseSha: headSha,
    });
    // Reçu bien formé (SHA valides) mais dont le commit_sha vient d'ailleurs :
    // le commit déterministe recalculé ne peut pas correspondre.
    assert.throws(
      () => readFrozenPatch(root, branch, {
        baseSha: frozen.baseSha,
        commitSha: headSha,
        treeSha: frozen.treeSha,
        diffSha256: frozen.diffSha256,
        diffBytes: frozen.diffBytes,
      }),
      /commit déterministe ne correspond plus au reçu approuvé/,
    );
    // Le reçu authentique se relit et rend exactement les mêmes octets.
    const reread = readFrozenPatch(root, branch, {
      baseSha: frozen.baseSha,
      commitSha: frozen.commitSha,
      treeSha: frozen.treeSha,
      diffSha256: frozen.diffSha256,
      diffBytes: frozen.diffBytes,
    });
    assert.equal(reread.diff, frozen.diff);
    assert.equal(reread.commitSha, frozen.commitSha);
  });

  it("refuse un reçu dont la taille de diff ne correspond plus aux octets réels", () => {
    const { root, branch, headSha } = makeJobRepo("receipt-bytes");
    const frozen = freezePatchForApproval({
      jobId: "receipt-bytes",
      worktreePath: root,
      branch,
      intent: "patch",
      expectedBaseSha: headSha,
    });
    assert.throws(
      () => readFrozenPatch(root, branch, {
        baseSha: frozen.baseSha,
        commitSha: frozen.commitSha,
        treeSha: frozen.treeSha,
        diffSha256: frozen.diffSha256,
        diffBytes: frozen.diffBytes + 1,
      }),
      /diff complet ne correspond plus au reçu approuvé/,
    );
  });
});

// Réécriture d'historique SANS toucher un octet d'objet : `.git/shallow` et
// `.git/info/grafts` changent la parenté rendue par `git rev-list --parents`
// alors que l'objet commit brut, lui, porte toujours `parent <baseSha>`. Ni
// `git fsck --strict --full` ni l'interdiction des `refs/replace/` ne les
// voient. Les deux contrôles de parenté (gel et relecture du reçu) sont donc
// les seuls remparts, et ils doivent refuser.

describe("deploy.freezePatchForApproval — parenté réécrite", () => {
  it("refuse de figer quand une greffe locale masque la base immuable", () => {
    const { root, branch, headSha } = makeJobRepo("graft-parent");
    const input = {
      jobId: "graft-parent",
      worktreePath: root,
      branch,
      intent: "patch",
      expectedBaseSha: headSha,
    };
    const frozen = freezePatchForApproval(input);
    // Le commit figé est déterministe : le connaître d'avance suffit à le
    // désigner dans shallow/grafts, aucun mock n'est nécessaire.
    assert.equal(freezePatchForApproval(input).commitSha, frozen.commitSha);
    const indexBefore = git(root, "ls-files", "-s");

    // A. `.git/shallow` : le commit figé est déclaré sans parent.
    writeFileSync(join(root, ".git", "shallow"), `${frozen.commitSha}\n`);
    assert.equal(
      git(root, "rev-list", "--parents", "-n", "1", frozen.commitSha).trim(),
      frozen.commitSha,
    );
    assert.throws(
      () => freezePatchForApproval(input),
      /Le commit approuvé doit avoir la base immuable comme parent direct/,
    );
    // Refus sans effet de bord : ni HEAD, ni la branche, ni l'index réel.
    assert.equal(git(root, "rev-parse", "HEAD").trim(), headSha);
    assert.equal(git(root, "rev-parse", branch).trim(), headSha);
    assert.equal(git(root, "diff", "--cached", "--name-only"), "");
    assert.equal(git(root, "ls-files", "-s"), indexBefore);

    // B. `.git/info/grafts` : le commit figé se voit attribuer deux parents.
    rmSync(join(root, ".git", "shallow"));
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(
      join(root, ".git", "info", "grafts"),
      `${frozen.commitSha} ${headSha} ${headSha}\n`,
    );
    assert.equal(
      git(root, "rev-list", "--parents", "-n", "1", frozen.commitSha).trim().split(/\s+/).length,
      3,
    );
    assert.throws(
      () => freezePatchForApproval(input),
      /Le commit approuvé doit avoir la base immuable comme parent direct/,
    );
    assert.equal(git(root, "rev-parse", "HEAD").trim(), headSha);
    assert.equal(git(root, "ls-files", "-s"), indexBefore);

    // Contrôle positif : sans réécriture d'historique, le gel repasse et rend
    // exactement le même reçu — l'échec venait bien de la garde.
    rmSync(join(root, ".git", "info", "grafts"));
    const again = freezePatchForApproval(input);
    assert.equal(again.commitSha, frozen.commitSha);
    assert.equal(again.diff, frozen.diff);
  });
});

describe("deploy.readFrozenPatch — historique réécrit", () => {
  it("refuse un reçu dont l'historique a été réécrit par une greffe locale", () => {
    const { root, branch, headSha } = makeJobRepo("receipt-graft");
    const frozen = freezePatchForApproval({
      jobId: "receipt-graft",
      worktreePath: root,
      branch,
      intent: "patch",
      expectedBaseSha: headSha,
    });
    const receipt = {
      baseSha: frozen.baseSha,
      commitSha: frozen.commitSha,
      treeSha: frozen.treeSha,
      diffSha256: frozen.diffSha256,
      diffBytes: frozen.diffBytes,
    };

    // A. `.git/shallow` : parenté tronquée (un seul champ rendu).
    writeFileSync(join(root, ".git", "shallow"), `${frozen.commitSha}\n`);
    assert.throws(
      () => readFrozenPatch(root, branch, receipt),
      /Historique du reçu non linéaire ou enrichi/,
    );

    // B. `.git/info/grafts` : parenté enrichie (trois champs rendus).
    rmSync(join(root, ".git", "shallow"));
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(
      join(root, ".git", "info", "grafts"),
      `${frozen.commitSha} ${headSha} ${headSha}\n`,
    );
    assert.throws(
      () => readFrozenPatch(root, branch, receipt),
      /Historique du reçu non linéaire ou enrichi/,
    );
    assert.equal(git(root, "rev-parse", "HEAD").trim(), headSha);

    // Contrôle positif : greffe retirée, le reçu authentique se relit intact.
    rmSync(join(root, ".git", "info", "grafts"));
    const reread = readFrozenPatch(root, branch, receipt);
    assert.equal(reread.diff, frozen.diff);
    assert.equal(reread.diffBytes, frozen.diffBytes);
  });
});
