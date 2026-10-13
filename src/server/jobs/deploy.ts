// Deploy gate boby v3 — fige un reçu local exact avant contrôle humain.
//
// La livraison distante reste volontairement désactivée tant que les gates
// de release ne sont pas toutes prouvées et qu'aucune destination GitHub
// explicite n'a été autorisée. Une approval ne produit donc aucun effet
// réseau : elle conserve un reçu durable puis place le job en FROZEN.
//
// Convention de message commit :
//   "boby: {intent_summary}\n\nJob: {jobId}"
//
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertTrustedHostGitMutationBoundary } from "./sealed_workspace.ts";

export interface DeployJobInput {
  jobId: string;
  worktreePath: string;
  branch: string;
  intent: unknown;
  expectedBaseSha: string;
  expectedCommitSha: string;
  expectedTreeSha: string;
  expectedDiffSha256: string;
  expectedDiffBytes: number;
}

export interface FrozenPatch {
  receiptVersion: 2;
  baseSha: string;
  commitSha: string;
  treeSha: string;
  diffSha256: string;
  diffBytes: number;
  diff: string;
}

export interface DeployResult {
  prUrl: string;
  commitSha: string;
  branch: string;
}

const COMMIT_MSG_MAX = 200;
const PATCH_MAX_BYTES = 10 * 1024 * 1024;
const GIT = "/usr/bin/git";
const COMMAND_TIMEOUT_MS = 30_000;

function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin",
    HOME: "/nonexistent-boby-git-home",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
  };
}

function hardenedGitArgs(args: string[]): string[] {
  return [
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "commit.gpgSign=false",
    "-c", "merge.gpgSign=false",
    "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always",
    "-c", "push.followTags=false",
    ...args,
  ];
}

function assertTrustedWorktree(worktreePath: string): void {
  if (!existsSync(worktreePath)) throw new Error(`Worktree absent : ${worktreePath}`);
  assertTrustedHostGitMutationBoundary(worktreePath);
  const expected = realpathSync(worktreePath);
  const top = realpathSync(runGit(["rev-parse", "--show-toplevel"], worktreePath).trim());
  if (top !== expected) throw new Error(`Worktree Git hors chemin attendu : ${top}`);
  const head = runGit(["rev-parse", "HEAD"], worktreePath).trim();
  if (!/^[0-9a-f]{40,64}$/.test(head)) throw new Error("HEAD Git invalide");
  // `cat-file`, `diff` et `rev-parse` suivent un objet loose régulier même
  // lorsqu'il a été placé sous un OID mensonger. Seul fsck re-hashe ici tout
  // le graphe approuvé avant/après commit et à chaque relecture du reçu.
  runGit(["fsck", "--strict", "--full", "--no-dangling", "--no-reflogs", head], worktreePath);
  const replaceRef = runGit(
    ["for-each-ref", "--format=%(refname)", "refs/replace/"],
    worktreePath,
  ).trim();
  if (replaceRef) throw new Error("Refs Git de remplacement interdites");
  const indexFlags = runGit(["ls-files", "-v", "-z"], worktreePath)
    .split("\0").filter(Boolean);
  if (indexFlags.some((entry) => !entry.startsWith("H "))) {
    throw new Error("Drapeaux assume-unchanged/skip-worktree interdits");
  }
  const localNames = runGit(["config", "--local", "--name-only", "--list"], worktreePath, true)
    .split("\n")
    .filter(Boolean);
  const configNames = [...localNames];
  if (localNames.some((name) => name.toLowerCase() === "extensions.worktreeconfig")) {
    configNames.push(...runGit(["config", "--worktree", "--name-only", "--list"], worktreePath, true)
      .split("\n").filter(Boolean));
  }
  const dangerous = configNames.find((name) =>
    /^core\.worktree$/i.test(name) ||
    /^core\.(?:sshcommand|askpass)$/i.test(name) ||
    /^credential\./i.test(name) ||
    /^http\./i.test(name) ||
    /^url\./i.test(name) ||
    /^protocol\./i.test(name) ||
    /^push\./i.test(name) ||
    /^i18n\.(?:commitencoding|logoutputencoding)$/i.test(name) ||
    /^remote\..+\.(?:pushurl|receivepack|uploadpack|vcs|proxy)$/i.test(name) ||
    /^include(?:if\..+)?\.path$/i.test(name) ||
    /^filter\..+\.(?:clean|smudge|process)$/i.test(name) ||
    /^merge\..+\.driver$/i.test(name) ||
    /^diff\..+\.(?:command|textconv)$/i.test(name));
  if (dangerous) throw new Error(`Configuration Git locale interdite : ${dangerous}`);

  const rawPaths = runGit(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], worktreePath);
  const paths = [...new Set(rawPaths.split("\0").filter(Boolean))];
  if (paths.length === 0) return;
  const attrs = runGit(
    ["check-attr", "--cached", "-z", "--all", "--stdin"],
    worktreePath,
    false,
    `${paths.join("\0")}\0`,
  ).split("\0");
  if (attrs.at(-1) === "") attrs.pop();
  if (attrs.length % 3 !== 0) throw new Error("Réponse Git check-attr invalide");
  for (let index = 0; index + 2 < attrs.length; index += 3) {
    const [path, attribute, value] = attrs.slice(index, index + 3);
    if (/^(?:filter|ident|working-tree-encoding|text|eol|crlf|export-ignore|export-subst)$/i.test(attribute!)) {
      throw new Error(`Attribut Git externe interdit pour ${path}: ${attribute}=${value}`);
    }
  }
}

function exactCommitDiff(worktreePath: string, baseSha: string, commitSha: string): string {
  return runGit([
    "diff", "--binary", "--no-ext-diff", "--no-textconv", baseSha, commitSha,
  ], worktreePath);
}

function hashDiff(diff: string): string {
  return createHash("sha256").update(diff, "utf8").digest("hex");
}

function assertTrustedFrozenCommitObject(
  worktreePath: string,
  commitSha: string,
  baseSha: string,
  expectedMessage: string,
): void {
  const raw = runGit(["cat-file", "commit", commitSha], worktreePath);
  const separator = raw.indexOf("\n\n");
  if (separator < 0) throw new Error("Objet commit figé invalide");
  const headers = raw.slice(0, separator).split("\n");
  const message = raw.slice(separator + 2);
  const treeSha = runGit(["rev-parse", `${commitSha}^{tree}`], worktreePath).trim();
  if (headers.length !== 4 || headers[0] !== `tree ${treeSha}` ||
      headers[1] !== `parent ${baseSha}` || message !== expectedMessage) {
    throw new Error("Objet commit figé contient des métadonnées non approuvées");
  }
  const author = /^author boby <boby@council-chat\.local> ([0-9]+) ([+-][0-9]{4})$/.exec(headers[2]!);
  const committer = /^committer boby <boby@council-chat\.local> ([0-9]+) ([+-][0-9]{4})$/.exec(headers[3]!);
  if (!author || !committer || author[1] !== committer[1] || author[2] !== committer[2]) {
    throw new Error("Identité ou horodatage du commit figé non trusted");
  }
}

interface FreezeHostState {
  head: string;
  symbolicHead: string;
  logicalBranchSha: string;
  indexSha256: string;
}

interface TemporaryTreeSnapshot {
  treeSha: string;
  diff: string;
  diffBytes: number;
}

function freezeHostState(worktreePath: string, branch: string): FreezeHostState {
  const indexPath = runGit(
    ["rev-parse", "--path-format=absolute", "--git-path", "index"],
    worktreePath,
  ).trim();
  return {
    head: runGit(["rev-parse", "HEAD"], worktreePath).trim(),
    symbolicHead: runGit(["symbolic-ref", "-q", "HEAD"], worktreePath, true).trim(),
    logicalBranchSha: runGit(
      ["rev-parse", "--verify", `refs/heads/${branch}`],
      worktreePath,
      true,
    ).trim(),
    indexSha256: createHash("sha256").update(readFileSync(indexPath)).digest("hex"),
  };
}

function assertFreezeHostStateUnchanged(
  worktreePath: string,
  branch: string,
  expected: FreezeHostState,
): void {
  const actual = freezeHostState(worktreePath, branch);
  if (actual.head !== expected.head || actual.symbolicHead !== expected.symbolicHead ||
      actual.logicalBranchSha !== expected.logicalBranchSha ||
      actual.indexSha256 !== expected.indexSha256) {
    throw new Error("Le gel détaché a modifié HEAD, une ref ou l'index réel");
  }
}

function temporaryTreeSnapshot(
  worktreePath: string,
  baseSha: string,
  isolateObjectWrites: boolean,
): TemporaryTreeSnapshot {
  const tempRoot = mkdtempSync(join(tmpdir(), "boby-freeze-index-"));
  const indexPath = join(tempRoot, "index");
  const indexEnv: NodeJS.ProcessEnv = { GIT_INDEX_FILE: indexPath };
  try {
    if (isolateObjectWrites) {
      const objects = join(tempRoot, "objects");
      mkdirSync(objects, { mode: 0o700 });
      const commonDir = runGit(["rev-parse", "--git-common-dir"], worktreePath).trim();
      indexEnv.GIT_OBJECT_DIRECTORY = objects;
      indexEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES = realpathSync(resolve(worktreePath, commonDir, "objects"));
    }
    runGit(["read-tree", baseSha], worktreePath, false, undefined, indexEnv);
    runGit(["add", "-A"], worktreePath, false, undefined, indexEnv);
    const diff = runGit([
      "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", baseSha,
    ], worktreePath, false, undefined, indexEnv);
    const treeSha = runGit(["write-tree"], worktreePath, false, undefined, indexEnv).trim();
    if (!/^[0-9a-f]{40,64}$/.test(treeSha)) {
      throw new Error("Tree temporaire du patch invalide");
    }
    return { treeSha, diff, diffBytes: Buffer.byteLength(diff, "utf8") };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Collecte un diff complet (fichiers non suivis inclus) sans toucher à HEAD,
 * à la branche ni à l'index réel. Ce chemin réutilise les invariants du gel
 * de livraison, mais ne crée pas de commit détaché : il sert au moteur avant
 * la création d'une proposition de patch.
 */
export function collectTrustedWorkspaceDiff(
  worktreePath: string,
  expectedBaseSha: string,
): string {
  if (!/^[0-9a-f]{40,64}$/.test(expectedBaseSha)) {
    throw new Error("SHA de base du workspace invalide");
  }
  assertTrustedWorktree(worktreePath);
  const symbolicHead = runGit(["symbolic-ref", "-q", "HEAD"], worktreePath, true).trim();
  const prefix = "refs/heads/";
  if (!symbolicHead.startsWith(prefix) || symbolicHead.length === prefix.length) {
    throw new Error("Workspace moteur en HEAD détachée ou branche invalide");
  }
  const branch = symbolicHead.slice(prefix.length);
  const before = freezeHostState(worktreePath, branch);
  if (before.head !== expectedBaseSha || before.logicalBranchSha !== expectedBaseSha) {
    throw new Error("Workspace moteur a divergé de sa base immuable");
  }
  const cached = runGit(["diff", "--cached", "--name-only", expectedBaseSha], worktreePath);
  if (cached.length !== 0) throw new Error("Index réel du workspace moteur modifié");
  const snapshot = temporaryTreeSnapshot(worktreePath, expectedBaseSha, true);
  if (snapshot.diffBytes > PATCH_MAX_BYTES) {
    throw new Error(`Taille du patch refusée : ${snapshot.diffBytes} octets`);
  }
  assertFreezeHostStateUnchanged(worktreePath, branch, before);
  assertTrustedWorktree(worktreePath);
  return snapshot.diff;
}

function createDeterministicDetachedCommit(
  worktreePath: string,
  treeSha: string,
  baseSha: string,
  jobId: string,
): { commitSha: string; message: string } {
  const baseTimestamp = runGit(["show", "-s", "--format=%ct", baseSha], worktreePath).trim();
  if (!/^[0-9]+$/.test(baseTimestamp)) throw new Error("Horodatage de base Git invalide");
  const trustedDate = `${baseTimestamp} +0000`;
  // Le message fait partie de l'objet durable mais pas du diff présenté. Il
  // est donc strictement dérivable du job, sans texte agent/intention caché.
  const message = buildCommitMessage("frozen patch", jobId);
  const commitSha = runGit(
    ["commit-tree", treeSha, "-p", baseSha],
    worktreePath,
    false,
    message,
    {
      GIT_AUTHOR_NAME: "boby",
      GIT_AUTHOR_EMAIL: "boby@council-chat.local",
      GIT_AUTHOR_DATE: trustedDate,
      GIT_COMMITTER_NAME: "boby",
      GIT_COMMITTER_EMAIL: "boby@council-chat.local",
      GIT_COMMITTER_DATE: trustedDate,
    },
  ).trim();
  if (!/^[0-9a-f]{40,64}$/.test(commitSha)) throw new Error("Commit détaché invalide");
  return { commitSha, message };
}

/**
 * Fige le patch complet dans un commit détaché. Ni HEAD, ni la branche
 * logique, ni l'index réel ne sont modifiés : un git-dir aliasé hors du
 * registre ne peut donc jamais voir son worktree devenir incohérent.
 */
export function freezePatchForApproval(input: Omit<DeployJobInput,
  "expectedCommitSha" | "expectedTreeSha" | "expectedDiffSha256" | "expectedDiffBytes">): FrozenPatch {
  const { worktreePath, branch, jobId, intent, expectedBaseSha: baseSha } = input;
  if (branch !== `feat/job-${jobId}` || !/^[0-9a-f]{40,64}$/.test(baseSha)) {
    throw new Error("Branche ou SHA de base du job incohérent");
  }
  assertTrustedWorktree(worktreePath);
  const before = freezeHostState(worktreePath, branch);
  if (before.head !== baseSha) {
    throw new Error("Historique intermédiaire hors reçu : HEAD doit rester sur la base immuable");
  }
  const expectedRef = `refs/heads/${branch}`;
  if (before.symbolicHead !== "" && before.symbolicHead !== expectedRef) {
    throw new Error(`Branche active inattendue : ${before.symbolicHead}`);
  }
  if (before.logicalBranchSha !== "" && before.logicalBranchSha !== baseSha) {
    throw new Error("La branche logique du job ne pointe pas sur la base immuable");
  }
  const cached = runGit(["diff", "--cached", "--name-only", baseSha], worktreePath);
  if (cached.length !== 0) throw new Error("L'index réel doit rester identique à la base");
  void intent;
  let primaryError: unknown = null;
  try {
    const staged = temporaryTreeSnapshot(worktreePath, baseSha, false);
    if (staged.diffBytes === 0 || staged.diffBytes > PATCH_MAX_BYTES) {
      throw new Error(`Taille du patch figé refusée : ${staged.diffBytes} octets`);
    }
    const detached = createDeterministicDetachedCommit(
      worktreePath,
      staged.treeSha,
      baseSha,
      jobId,
    );
    const commitSha = detached.commitSha;
    const commitParents = runGit(["rev-list", "--parents", "-n", "1", commitSha], worktreePath)
      .trim().split(/\s+/);
    if (commitParents.length !== 2 || commitParents[1] !== baseSha) {
      throw new Error("Le commit approuvé doit avoir la base immuable comme parent direct");
    }
    assertTrustedFrozenCommitObject(
      worktreePath,
      commitSha,
      baseSha,
      detached.message,
    );
    const treeSha = runGit(["rev-parse", `${commitSha}^{tree}`], worktreePath).trim();
    if (treeSha !== staged.treeSha) throw new Error("Tree du commit détaché inattendu");
    const diff = exactCommitDiff(worktreePath, baseSha, commitSha);
    const diffBytes = Buffer.byteLength(diff, "utf8");
    if (diff !== staged.diff || diffBytes !== staged.diffBytes) {
      throw new Error("Le commit figé diffère du patch validé avant commit");
    }
    runGit(["fsck", "--strict", "--full", "--no-dangling", "--no-reflogs", commitSha], worktreePath);
    assertFreezeHostStateUnchanged(worktreePath, branch, before);
    assertTrustedWorktree(worktreePath);
    return {
      receiptVersion: 2,
      baseSha,
      commitSha,
      treeSha,
      diffSha256: hashDiff(diff),
      diffBytes,
      diff,
    };
  } catch (error) {
    primaryError = error;
    try {
      assertFreezeHostStateUnchanged(worktreePath, branch, before);
    } catch (stateError) {
      let stateDetail = String(stateError);
      if (stateError instanceof Error) stateDetail = stateError.message;
      throw new Error(
        `Gel détaché échoué et invariants hôte non prouvés : ${stateDetail}`,
        { cause: primaryError },
      );
    }
    throw error;
  }
}

export interface FrozenPatchReceipt {
  baseSha: string;
  commitSha: string;
  treeSha: string;
  diffSha256: string;
  diffBytes: number;
}

export function frozenPatchReceiptFromPayload(payload: unknown): FrozenPatchReceipt | null {
  const value = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (value.receipt_version !== 2 || typeof value.base_sha !== "string" ||
      typeof value.commit_sha !== "string" || typeof value.tree_sha !== "string" ||
      typeof value.diff_sha256 !== "string" || typeof value.diff_bytes !== "number") {
    return null;
  }
  const receipt: FrozenPatchReceipt = {
    baseSha: value.base_sha,
    commitSha: value.commit_sha,
    treeSha: value.tree_sha,
    diffSha256: value.diff_sha256,
    diffBytes: value.diff_bytes,
  };
  if (![receipt.baseSha, receipt.commitSha, receipt.treeSha].every((sha) =>
    /^[0-9a-f]{40,64}$/.test(sha)) || !/^[0-9a-f]{64}$/.test(receipt.diffSha256) ||
      !Number.isSafeInteger(receipt.diffBytes) || receipt.diffBytes < 1 ||
      receipt.diffBytes > PATCH_MAX_BYTES) return null;
  return receipt;
}

/** Relit et revalide un reçu durable sans toucher l'index ni une ref. */
export function readFrozenPatch(
  worktreePath: string,
  branch: string,
  receipt: FrozenPatchReceipt,
): FrozenPatch {
  if (![receipt.baseSha, receipt.commitSha, receipt.treeSha].every((sha) =>
    /^[0-9a-f]{40,64}$/.test(sha)) || !/^[0-9a-f]{64}$/.test(receipt.diffSha256) ||
      !Number.isSafeInteger(receipt.diffBytes) || receipt.diffBytes < 1 ||
      receipt.diffBytes > PATCH_MAX_BYTES) {
    throw new Error("Reçu de patch figé invalide");
  }
  const branchMatch = /^feat\/job-([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(branch);
  if (!branchMatch) throw new Error("Branche logique du reçu invalide");
  assertTrustedWorktree(worktreePath);
  const before = freezeHostState(worktreePath, branch);
  const expectedRef = `refs/heads/${branch}`;
  if (before.head !== receipt.baseSha ||
      (before.symbolicHead !== "" && before.symbolicHead !== expectedRef) ||
      (before.logicalBranchSha !== "" && before.logicalBranchSha !== receipt.baseSha)) {
    throw new Error("Le worktree a changé après l'approbation : livraison refusée");
  }
  // Recrée blobs/tree/commit à partir des octets approuvés. Le commit est
  // volontairement dangling pour ne jamais avancer une ref ; cette étape le
  // réhydrate de façon déterministe si un `git gc` l'a supprimé entre-temps.
  const currentTree = temporaryTreeSnapshot(worktreePath, receipt.baseSha, false);
  if (currentTree.treeSha !== receipt.treeSha) {
    throw new Error("Le worktree a changé après l'approbation : tree hors reçu");
  }
  const detached = createDeterministicDetachedCommit(
    worktreePath,
    currentTree.treeSha,
    receipt.baseSha,
    branchMatch[1]!,
  );
  if (detached.commitSha !== receipt.commitSha) {
    throw new Error("Le commit déterministe ne correspond plus au reçu approuvé");
  }
  assertTrustedFrozenCommitObject(
    worktreePath,
    receipt.commitSha,
    receipt.baseSha,
    detached.message,
  );
  const treeSha = runGit(["rev-parse", `${receipt.commitSha}^{tree}`], worktreePath).trim();
  if (treeSha !== receipt.treeSha) throw new Error("Tree du reçu détaché incohérent");
  const parents = runGit(["rev-list", "--parents", "-n", "1", receipt.commitSha], worktreePath)
    .trim().split(/\s+/);
  if (parents.length !== 2 || parents[1] !== receipt.baseSha) {
    throw new Error("Historique du reçu non linéaire ou enrichi");
  }
  runGit([
    "fsck", "--strict", "--full", "--no-dangling", "--no-reflogs", receipt.commitSha,
  ], worktreePath);
  const diff = exactCommitDiff(worktreePath, receipt.baseSha, receipt.commitSha);
  if (Buffer.byteLength(diff, "utf8") !== receipt.diffBytes || hashDiff(diff) !== receipt.diffSha256) {
    throw new Error("Le diff complet ne correspond plus au reçu approuvé");
  }
  if (currentTree.treeSha !== receipt.treeSha || currentTree.diff !== diff ||
      currentTree.diffBytes !== receipt.diffBytes) {
    throw new Error("Le worktree a changé après l'approbation : octets hors reçu");
  }
  assertFreezeHostStateUnchanged(worktreePath, branch, before);
  return { receiptVersion: 2, ...receipt, diff };
}

export function deployApprovalId(
  jobId: string,
  receipt: FrozenPatchReceipt,
  generation?: number,
): string {
  if (generation === undefined) generation = 1;
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("Génération d'approval deploy invalide");
  }
  const fields = [
    jobId,
    receipt.baseSha,
    receipt.commitSha,
    receipt.treeSha,
    receipt.diffSha256,
  ];
  if (generation > 1) fields.push(`generation:${generation}`);
  const digest = createHash("sha256")
    .update(fields.join("\0"))
    .digest("hex");
  return `deploy_${digest.slice(0, 40)}`;
}

/**
 * Lit le diff complet du worktree (vs HEAD). Inclut les fichiers
 * untracked via `git diff HEAD` + `git ls-files --others`. Limité à
 * `maxBytes` (défaut 32 KB) pour ne pas saturer Telegram (qui cap à
 * ~4 KB par message).
 */
export function readJobDiff(
  worktreePath: string,
  maxBytes = 32 * 1024,
): string {
  assertTrustedWorktree(worktreePath);
  // Untracked: on les ajoute virtuellement via intent-to-add pour qu'ils
  // apparaissent dans le diff. Pas de side-effect : on retire ensuite
  // (git reset --N).
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], worktreePath, true);
  if (untracked.trim().length > 0) {
    runGit(["add", "--intent-to-add", "--", ...untracked.trim().split("\n")], worktreePath, true);
  }
  const diff = runGit(["diff", "HEAD"], worktreePath, true);
  // Cleanup intent-to-add markers
  if (untracked.trim().length > 0) {
    runGit(["reset", "--", ...untracked.trim().split("\n")], worktreePath, true);
  }
  if (diff.length <= maxBytes) return diff;
  return diff.slice(0, maxBytes) + `\n…(tronqué, ${diff.length - maxBytes} bytes de plus)\n`;
}

/**
 * Point d'extension conservé pour compatibilité avec le pipeline historique.
 * Il revalide d'abord le reçu exact, puis refuse systématiquement tout effet
 * distant jusqu'à autorisation explicite après les gates de release.
 */
export function pushAndOpenPR(input: DeployJobInput): DeployResult {
  const {
    worktreePath,
    branch,
    jobId,
    intent,
    expectedBaseSha,
    expectedCommitSha,
    expectedTreeSha,
    expectedDiffSha256,
    expectedDiffBytes,
  } = input;
  const summary = summarizeIntent(intent);
  if (branch !== `feat/job-${jobId}` ||
      ![expectedBaseSha, expectedCommitSha, expectedTreeSha].every((sha) =>
        /^[0-9a-f]{40,64}$/.test(sha)) ||
      !/^[0-9a-f]{64}$/.test(expectedDiffSha256) ||
      !Number.isSafeInteger(expectedDiffBytes) || expectedDiffBytes < 1) {
    throw new Error("Preuve d'approbation de patch invalide");
  }
  readFrozenPatch(worktreePath, branch, {
    baseSha: expectedBaseSha,
    commitSha: expectedCommitSha,
    treeSha: expectedTreeSha,
    diffSha256: expectedDiffSha256,
    diffBytes: expectedDiffBytes,
  });
  void summary;
  throw new Error(
    "Livraison distante désactivée : aucune destination GitHub n'est autorisée avant la fin des gates",
  );
}

// --- Helpers --------------------------------------------------------------

function runGit(
  args: string[],
  cwd: string,
  allowFail?: boolean,
  input?: string,
  extraEnv?: NodeJS.ProcessEnv,
): string {
  if (allowFail === undefined) allowFail = false;
  if (extraEnv === undefined) extraEnv = {};
  const res = spawnSync(GIT, hardenedGitArgs(args), {
    cwd,
    input: input === undefined ? undefined : Buffer.from(input, "utf8"),
    env: { ...safeGitEnv(), ...extraEnv },
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: PATCH_MAX_BYTES + 1024 * 1024,
  });
  const stdout = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "", "utf8");
  const stderr = Buffer.isBuffer(res.stderr) ? res.stderr.toString("utf8") : (res.stderr ?? "");
  if (res.status !== 0) {
    if (allowFail) return decodeGitUtf8(stdout, args);
    throw new Error(
      `git ${args.join(" ")} a échoué (cwd=${cwd}, status=${res.status}):\n${stderr}`,
    );
  }
  return decodeGitUtf8(stdout, args);
}

function decodeGitUtf8(raw: Buffer, args: readonly string[]): string {
  const text = raw.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(raw)) {
    let label = args[0];
    if (label === undefined) label = "commande inconnue";
    throw new Error(`Sortie Git non UTF-8 refusée (${label})`);
  }
  return text;
}

function summarizeIntent(intent: unknown): string {
  if (typeof intent === "string") return intent.slice(0, COMMIT_MSG_MAX);
  if (intent && typeof intent === "object") {
    const obj = intent as Record<string, unknown>;
    if (typeof obj.intent === "string") return obj.intent.slice(0, COMMIT_MSG_MAX);
    if (typeof obj.prompt === "string") return obj.prompt.slice(0, COMMIT_MSG_MAX);
    if (typeof obj.text === "string") return obj.text.slice(0, COMMIT_MSG_MAX);
  }
  try {
    return JSON.stringify(intent).slice(0, COMMIT_MSG_MAX);
  } catch {
    return "(intent non-sérialisable)";
  }
}

function buildCommitMessage(summary: string, jobId: string): string {
  // Single-line subject + trailer. Trailers servent à tracer le job
  // dans le git log (git log --grep="Boby-Job:").
  const subject = summary.length > COMMIT_MSG_MAX - 10
    ? summary.slice(0, COMMIT_MSG_MAX - 13) + "..."
    : summary;
  return `boby: ${subject.replace(/\n+/g, " ")}\n\nBoby-Job: ${jobId}\n`;
}
