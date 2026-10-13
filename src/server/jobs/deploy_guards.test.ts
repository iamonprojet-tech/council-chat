// Gardes de `deploy.ts` non exercées par `deploy.test.ts` : configuration Git
// dangereuse portée par le scope worktree, attributs Git externes, invariants
// de branche/base au moment du gel, et revalidation d'un reçu durable.
//
// Chaque cas manipule un vrai dépôt Git jetable : aucun mock de `git`.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  deployApprovalId,
  freezePatchForApproval,
  frozenPatchReceiptFromPayload,
  pushAndOpenPR,
  readFrozenPatch,
} from "./deploy.ts";

function git(root: string, ...args: string[]): string {
  const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} : ${res.stderr}`);
  return res.stdout;
}

/** Dépôt jetable déjà sur `feat/job-<jobId>` avec un commit de base. */
function repo(jobId: string): { root: string; branch: string; baseSha: string } {
  const root = mkdtempSync(join(tmpdir(), `boby-deploy-guard-${jobId}-`));
  const branch = `feat/job-${jobId}`;
  assert.equal(spawnSync("git", ["init", "-q", "-b", branch, root]).status, 0);
  git(root, "config", "user.email", "test@boby.local");
  git(root, "config", "user.name", "boby-test");
  git(root, "config", "core.ignoreCase", "false");
  git(root, "config", "core.fileMode", "true");
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return { root, branch, baseSha: git(root, "rev-parse", "HEAD").trim() };
}

const VALID_RECEIPT = {
  baseSha: "a".repeat(40),
  commitSha: "b".repeat(40),
  treeSha: "c".repeat(40),
  diffSha256: "d".repeat(64),
  diffBytes: 42,
};

test("une config Git dangereuse cachée dans le scope worktree est détectée", () => {
  const { root, branch, baseSha } = repo("worktree-config");
  try {
    // `--local` ne montre PAS les clés posées en scope `--worktree` : sans la
    // relecture dédiée, `credential.helper` passerait sous le radar.
    git(root, "config", "--local", "extensions.worktreeConfig", "true");
    git(root, "config", "--worktree", "credential.helper", "!/bin/sh -c 'echo vole'");
    writeFileSync(join(root, "change.txt"), "agent\n");

    assert.throws(
      () => freezePatchForApproval({
        jobId: "worktree-config", worktreePath: root, branch,
        intent: "config piégée", expectedBaseSha: baseSha,
      }),
      /Configuration Git locale interdite : credential\.helper/,
    );
    // Aucun commit n'a été créé malgré le refus.
    assert.equal(git(root, "rev-parse", "HEAD").trim(), baseSha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("un attribut Git externe versionné interdit le gel", () => {
  const { root, branch, baseSha } = repo("gitattributes");
  try {
    // `filter` déclenche un programme externe au moment du checkout/diff : les
    // octets figés ne seraient plus ceux du disque.
    writeFileSync(join(root, ".gitattributes"), "*.txt filter=piege\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "attributs");
    const head = git(root, "rev-parse", "HEAD").trim();
    writeFileSync(join(root, "change.txt"), "agent\n");

    assert.throws(
      () => freezePatchForApproval({
        jobId: "gitattributes", worktreePath: root, branch,
        intent: "attribut piégé", expectedBaseSha: head,
      }),
      /Attribut Git externe interdit pour change\.txt: filter=piege/,
    );
    assert.equal(git(root, "rev-parse", "HEAD").trim(), head);
    void baseSha;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le gel refuse une branche, une base ou un HEAD incohérents avec le job", () => {
  const { root, branch, baseSha } = repo("coherence");
  try {
    writeFileSync(join(root, "change.txt"), "agent\n");
    const input = {
      jobId: "coherence", worktreePath: root, branch,
      intent: "cohérence", expectedBaseSha: baseSha,
    };

    // 1. La branche doit être exactement `feat/job-<jobId>`.
    assert.throws(
      () => freezePatchForApproval({ ...input, branch: "feat/job-autre" }),
      /Branche ou SHA de base du job incohérent/,
    );
    // 2. Le SHA de base doit avoir la forme d'un OID.
    assert.throws(
      () => freezePatchForApproval({ ...input, expectedBaseSha: "pas-un-sha" }),
      /Branche ou SHA de base du job incohérent/,
    );

    // 3. HEAD doit être RESTÉ sur la base immuable annoncée.
    git(root, "add", "-A");
    git(root, "commit", "-qm", "commit intermédiaire de l'agent");
    assert.throws(
      () => freezePatchForApproval(input),
      /Historique intermédiaire hors reçu : HEAD doit rester sur la base immuable/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le gel refuse une branche active étrangère au job", () => {
  const { root, baseSha } = repo("branche-active");
  try {
    // HEAD reste sur la base, mais la branche checkoutée n'est pas celle du job.
    git(root, "checkout", "-q", "-b", "main");
    writeFileSync(join(root, "change.txt"), "agent\n");

    assert.throws(
      () => freezePatchForApproval({
        jobId: "branche-active", worktreePath: root, branch: "feat/job-branche-active",
        intent: "branche étrangère", expectedBaseSha: baseSha,
      }),
      /Branche active inattendue : refs\/heads\/main/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le gel refuse un patch vide : il n'y a rien à approuver", () => {
  const { root, branch, baseSha } = repo("patch-vide");
  try {
    assert.throws(
      () => freezePatchForApproval({
        jobId: "patch-vide", worktreePath: root, branch,
        intent: "rien à figer", expectedBaseSha: baseSha,
      }),
      /Taille du patch figé refusée : 0 octets/,
    );
    assert.equal(git(root, "rev-parse", "HEAD").trim(), baseSha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("un worktree hors dépôt Git est refusé au scellement, sans reçu", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-deploy-guard-no-repo-"));
  try {
    assert.throws(
      () => freezePatchForApproval({
        jobId: "no-repo", worktreePath: root, branch: "feat/job-no-repo",
        intent: "hors dépôt", expectedBaseSha: "0".repeat(40),
      }),
      /Git workspace scellé refusé \(config, status=128\)/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("frozenPatchReceiptFromPayload n'accepte qu'un reçu v2 complet et bien formé", () => {
  const valid = {
    receipt_version: 2,
    base_sha: VALID_RECEIPT.baseSha,
    commit_sha: VALID_RECEIPT.commitSha,
    tree_sha: VALID_RECEIPT.treeSha,
    diff_sha256: VALID_RECEIPT.diffSha256,
    diff_bytes: VALID_RECEIPT.diffBytes,
  };
  assert.deepEqual(frozenPatchReceiptFromPayload(valid), VALID_RECEIPT);

  for (const [label, payload] of [
    ["null", null],
    ["scalaire", "reçu"],
    ["objet vide", {}],
    ["version 1", { ...valid, receipt_version: 1 }],
    ["base_sha absente", { ...valid, base_sha: undefined }],
    ["commit_sha numérique", { ...valid, commit_sha: 12 }],
    ["tree_sha absente", { ...valid, tree_sha: null }],
    ["diff_sha256 numérique", { ...valid, diff_sha256: 5 }],
    ["diff_bytes texte", { ...valid, diff_bytes: "42" }],
    ["base_sha trop courte", { ...valid, base_sha: "abc" }],
    ["commit_sha non hexa", { ...valid, commit_sha: "z".repeat(40) }],
    ["tree_sha trop longue", { ...valid, tree_sha: "a".repeat(65) }],
    ["diff_sha256 de 40", { ...valid, diff_sha256: "a".repeat(40) }],
    ["diff_bytes fractionnaire", { ...valid, diff_bytes: 1.5 }],
    ["diff_bytes nul", { ...valid, diff_bytes: 0 }],
    ["diff_bytes hors plafond", { ...valid, diff_bytes: 1024 * 1024 * 1024 }],
  ] as const) {
    assert.equal(frozenPatchReceiptFromPayload(payload), null, label);
  }
});

test("readFrozenPatch refuse un reçu mal formé avant de toucher le dépôt", () => {
  const { root, branch } = repo("recu-invalide");
  try {
    for (const receipt of [
      { ...VALID_RECEIPT, baseSha: "abc" },
      { ...VALID_RECEIPT, diffSha256: "a".repeat(40) },
      { ...VALID_RECEIPT, diffBytes: 0 },
      { ...VALID_RECEIPT, diffBytes: 2.5 },
    ]) {
      assert.throws(() => readFrozenPatch(root, branch, receipt), /Reçu de patch figé invalide/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("un HEAD qui bouge après l'approbation fait échouer la livraison", () => {
  const { root, branch, baseSha } = repo("head-bouge");
  try {
    writeFileSync(join(root, "change.txt"), "approuvé\n");
    const frozen = freezePatchForApproval({
      jobId: "head-bouge", worktreePath: root, branch,
      intent: "patch approuvé", expectedBaseSha: baseSha,
    });
    // Après approbation, un commit hôte déplace HEAD hors de la base gelée.
    git(root, "add", "-A");
    git(root, "commit", "-qm", "commit hôte post-approbation");
    assert.notEqual(git(root, "rev-parse", "HEAD").trim(), baseSha);

    assert.throws(
      () => pushAndOpenPR({
        jobId: "head-bouge", worktreePath: root, branch, intent: "patch approuvé",
        expectedBaseSha: frozen.baseSha, expectedCommitSha: frozen.commitSha,
        expectedTreeSha: frozen.treeSha, expectedDiffSha256: frozen.diffSha256,
        expectedDiffBytes: frozen.diffBytes,
      }),
      /Le worktree a changé après l'approbation : livraison refusée/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pushAndOpenPR refuse une preuve d'approbation mal formée avant tout accès Git", () => {
  const { root, branch, baseSha } = repo("preuve-invalide");
  const base = {
    jobId: "preuve-invalide", worktreePath: root, branch, intent: "preuve",
    expectedBaseSha: baseSha,
    expectedCommitSha: VALID_RECEIPT.commitSha,
    expectedTreeSha: VALID_RECEIPT.treeSha,
    expectedDiffSha256: VALID_RECEIPT.diffSha256,
    expectedDiffBytes: 10,
  };
  try {
    for (const [label, override] of [
      ["branche", { branch: "feat/job-autre" }],
      ["base non hexa", { expectedBaseSha: "zz" }],
      ["commit non hexa", { expectedCommitSha: "nope" }],
      ["tree non hexa", { expectedTreeSha: "nope" }],
      ["diff_sha256 court", { expectedDiffSha256: "a".repeat(40) }],
      ["diff_bytes nul", { expectedDiffBytes: 0 }],
      ["diff_bytes fractionnaire", { expectedDiffBytes: 3.5 }],
    ] as const) {
      assert.throws(
        () => pushAndOpenPR({ ...base, ...override }),
        /Preuve d'approbation de patch invalide/,
        label,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deployApprovalId est déterministe, sensible aux champs et refuse une génération invalide", () => {
  const first = deployApprovalId("job-1", VALID_RECEIPT);
  assert.equal(first, deployApprovalId("job-1", VALID_RECEIPT, 1));
  assert.match(first, /^deploy_[0-9a-f]{40}$/);
  // Une génération > 1 doit produire un identifiant DIFFÉRENT (anti-replay).
  assert.notEqual(first, deployApprovalId("job-1", VALID_RECEIPT, 2));
  assert.notEqual(first, deployApprovalId("job-2", VALID_RECEIPT));
  assert.notEqual(first, deployApprovalId("job-1", { ...VALID_RECEIPT, commitSha: "e".repeat(40) }));

  for (const generation of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    assert.throws(
      () => deployApprovalId("job-1", VALID_RECEIPT, generation),
      /Génération d'approval deploy invalide/,
      String(generation),
    );
  }
});
