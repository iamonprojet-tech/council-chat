#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PROTOCOL_VERSION = "boby.release-v329f.30-pairs.v2";
export const BASE_REVISION = "997505e3a2bca6701b8fb21474a05a4349895ad1";
export const AUTHORITY_FILES = Object.freeze([
  "PROTOCOL.md",
  "criteria.v2.json",
  "learning.v2.jsonl",
  "pairs.v2.jsonl",
  "runner.mjs",
  "runner.test.mjs",
]);

const PROTOCOL_DIR = dirname(fileURLToPath(import.meta.url));
const REPOSITORY_ROOT = resolve(PROTOCOL_DIR, "../..");
const SHA256_RE = /^[a-f0-9]{64}$/u;
const REVISION_RE = /^[a-f0-9]{40}$/u;
const CAMPAIGN_RE = /^v329f-v2-[a-z0-9][a-z0-9-]{2,47}$/u;
const COMMAND_SCHEMA = "boby.release-v329f.command.v2";
const APPROVAL_SCHEMA = "boby.release-v329f.human-approval.v2";
const APPROVAL_IDENTITY = "boby-v329f-release-approver";
const APPROVAL_NAMESPACE = "boby-release-v329f-30-pairs-v2";
const APPROVAL_TRUST_ANCHOR = "/etc/boby/evals/v329f-30-pairs-v2.allowed_signers";
const APPROVAL_ACTION = "boby.release-v329f.30-pairs.v2.run";
const APPROVAL_USER_RE = /^[A-Za-z0-9._-]{2,64}$/u;
const CONSUMED_ROOT = "/var/lib/boby/evals/v329f-30-pairs-v2/consumed";
const SSH_KEYGEN_PATH = "/usr/bin/ssh-keygen";
const BWRAP_PATH = "/usr/bin/bwrap";
const TAR_PATH = "/usr/bin/tar";
const AUTHORITY_RELATIVE_DIR = "evals/release_v329f_30_pairs_v2";
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SIGNATURE_BYTES = 64 * 1024;
const TEST_ONLY_TOKEN = Symbol("boby-30-pairs-v2-test-only");
const RESERVED_CHILD_ENV = new Set([
  "BOBY_EVAL_ARM",
  "BOBY_EVAL_PAIR_ID",
  "BOBY_EVAL_PROTOCOL",
  "BOBY_EVAL_REVISION",
  "HOME",
  "PATH",
  "PWD",
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function secureRegularFile(path, { expectedUid, maxBytes, label }) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    throw new Error(`${label}: fichier absent ou inaccessible`);
  }
  invariant(!stat.isSymbolicLink(), `${label}: symlink interdit`);
  invariant(stat.isFile(), `${label}: fichier régulier requis`);
  if (expectedUid !== null) {
    invariant(stat.uid === expectedUid, `${label}: propriétaire uid=${expectedUid} requis`);
  }
  invariant((stat.mode & 0o022) === 0, `${label}: écriture groupe/autres interdite`);
  invariant(stat.size > 0 && stat.size <= maxBytes, `${label}: taille invalide`);
  return stat;
}

function realpathUnsymlinked(pathValue, label) {
  // Même garde que evidence.ts / proof-pack.ts : realpath === resolve.
  const resolved = resolve(pathValue);
  let real;
  try {
    real = realpathSync.native(resolved);
  } catch {
    throw new Error(`${label}: chemin réel inaccessible`);
  }
  invariant(real === resolved, `${label}: parent symlinké interdit`);
  return real;
}

function isRealInside(parent, candidate) {
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return candidate === parent || candidate.startsWith(prefix);
}

function assertDestinationOutsideRepository(destination, repositoryRoot, label) {
  invariant(isAbsolute(destination), `${label}: chemin absolu requis`);
  const resolvedDestination = resolve(destination);
  const realParent = realpathUnsymlinked(dirname(resolvedDestination), `${label} parent`);
  const realRepo = realpathSync.native(resolve(repositoryRoot));
  invariant(
    !isRealInside(realRepo, realParent) && !isRealInside(realRepo, resolvedDestination),
    `${label}: doit rester hors du dépôt`,
  );
  return { resolvedDestination, realParent, realRepo };
}

function secureDirectoryChain(rootPath, filePath, expectedUid) {
  invariant(isAbsolute(rootPath) && isAbsolute(filePath), "trust anchor: chemins absolus requis");
  const root = resolve(rootPath);
  const parent = dirname(resolve(filePath));
  invariant(isInside(root, parent), "trust anchor: chemin hors racine de confiance");
  const relativeParent = relative(root, parent);
  const components = relativeParent === "" ? [] : relativeParent.split("/");
  let current = root;
  for (const component of ["", ...components]) {
    if (component !== "") current = resolve(current, component);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      throw new Error("trust anchor: répertoire parent absent ou inaccessible");
    }
    invariant(!stat.isSymbolicLink(), "trust anchor: symlink parent interdit");
    invariant(stat.isDirectory(), "trust anchor: parent non répertoire");
    invariant(stat.uid === expectedUid, `trust anchor: parent uid=${expectedUid} requis`);
    invariant((stat.mode & 0o022) === 0, "trust anchor: parent writable groupe/autres");
  }
  const realRoot = realpathUnsymlinked(root, "trust anchor");
  const realParent = realpathUnsymlinked(parent, "trust anchor");
  invariant(isRealInside(realRoot, realParent), "trust anchor: chemin hors racine de confiance");
}

function gitEnvironment() {
  return {
    PATH: process.env.PATH ?? "",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

function runGit(args, cwd, label) {
  const result = spawnSync("git", args, {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
    shell: false,
  });
  invariant(result.status === 0, `${label}: git exit=${result.status ?? "null"}`);
  return result.stdout.trim();
}

function runFixedExecutable(executable, args, cwd, label) {
  const result = spawnSync(executable, args, {
    cwd,
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    shell: false,
  });
  invariant(result.status === 0, `${label}: exit=${result.status ?? "null"}`);
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}: JSON invalide`);
  }
}

function parseJsonLines(text, label) {
  const normalized = text.trimEnd();
  invariant(normalized.length > 0, `${label}: fichier vide`);
  return normalized.split("\n").map((line, index) => {
    invariant(line.trim().length > 0, `${label}:${index + 1}: ligne vide interdite`);
    return parseJson(line, `${label}:${index + 1}`);
  });
}

function assertPlainObject(value, label) {
  invariant(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${label}: objet attendu`,
  );
}

function assertExactKeys(value, expected, label) {
  assertPlainObject(value, label);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  invariant(
    JSON.stringify(actual) === JSON.stringify(wanted),
    `${label}: champs inattendus ou manquants`,
  );
}

export function verifyManifest(protocolDir = PROTOCOL_DIR) {
  const manifestPath = resolve(protocolDir, "MANIFEST.sha256");
  const manifestBytes = readFileSync(manifestPath);
  const lines = manifestBytes.toString("utf8").trimEnd().split("\n");
  invariant(lines.length === AUTHORITY_FILES.length, "manifeste: cardinalité invalide");

  const entries = new Map();
  for (const [index, line] of lines.entries()) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/u.exec(line);
    invariant(match !== null, `manifeste:${index + 1}: format invalide`);
    const [, expectedHash, filename] = match;
    invariant(!entries.has(filename), `manifeste: doublon ${filename}`);
    entries.set(filename, expectedHash);
  }

  invariant(
    JSON.stringify([...entries.keys()].sort()) === JSON.stringify([...AUTHORITY_FILES].sort()),
    "manifeste: liste d'autorité différente",
  );

  for (const filename of AUTHORITY_FILES) {
    const actualHash = sha256(readFileSync(resolve(protocolDir, filename)));
    invariant(actualHash === entries.get(filename), `manifeste: hash invalide pour ${filename}`);
  }

  return { manifest_sha256: sha256(manifestBytes), entries: Object.fromEntries(entries) };
}

export function validateAuthority({ criteria, cases, learning }) {
  assertPlainObject(criteria, "critères");
  invariant(criteria.protocol_version === PROTOCOL_VERSION, "critères: version invalide");
  invariant(criteria.status_before_human_validation === "NOT_RUN", "critères: statut initial invalide");
  invariant(criteria.pass_credit_before_run === 0, "critères: crédit initial invalide");
  invariant(criteria.arms?.BASE?.revision === BASE_REVISION, "critères: révision BASE invalide");
  invariant(criteria.arms?.FINAL?.revision_rule === "HUMAN_APPROVED_DESCENDANT_OF_BASE", "critères: règle FINAL invalide");
  invariant(criteria.execution?.pair_count === 30, "critères: 30 paires requises");
  invariant(criteria.execution?.learning_active_count === 18, "critères: 18 paires learning_active requises");
  invariant(criteria.execution?.order === "COUNTERBALANCED_ODD_BASE_FIRST", "critères: ordre non gelé");
  invariant(criteria.execution?.checkout_mode === "LOCAL_CLONE_NO_HARDLINKS", "critères: isolation Git non gelée");
  invariant(criteria.execution?.checkout_head_and_clean_each_call === true, "critères: attestation checkout absente");
  invariant(criteria.execution?.execution_sandbox === "BWRAP_BLINDED_EXPORT", "critères: sandbox aveuglé absent");
  invariant(criteria.execution?.authority_visible_to_arms === false, "critères: autorité visible aux bras");
  invariant(criteria.execution?.command_semantics === "IDENTICAL_EXCEPT_ARM_REVISION", "critères: équivalence commandes absente");
  invariant(
    criteria.execution?.arm_revision_environment_visible_to_process === false,
    "critères: arm/révision exposés au process",
  );
  invariant(criteria.execution?.source_repository_mutation_allowed === false, "critères: mutation du dépôt source autorisée");

  invariant(Array.isArray(cases) && cases.length === 30, "dataset: exactement 30 paires requises");
  const allowedCaseKeys = [
    "schema_version",
    "pair_id",
    "ordinal",
    "category",
    "condition",
    "training_id",
    "prompt",
    "must_cover",
    "hard_fail",
  ];
  const pairIds = new Set();
  const trainingRefs = new Set();
  const categoryCounts = new Map();
  let activeCount = 0;

  for (const [index, entry] of cases.entries()) {
    const label = `dataset:${index + 1}`;
    assertExactKeys(entry, allowedCaseKeys, label);
    invariant(entry.schema_version === `${PROTOCOL_VERSION}.case`, `${label}: version invalide`);
    invariant(entry.ordinal === index + 1, `${label}: ordinal non canonique`);
    const expectedPrefix = String(index + 1).padStart(2, "0");
    invariant(entry.pair_id === `v329f-v2-${expectedPrefix}`, `${label}: pair_id non canonique`);
    invariant(!pairIds.has(entry.pair_id), `${label}: pair_id dupliqué`);
    pairIds.add(entry.pair_id);
    invariant(["code", "research_analysis", "planning"].includes(entry.category), `${label}: catégorie invalide`);
    categoryCounts.set(entry.category, (categoryCounts.get(entry.category) ?? 0) + 1);
    invariant(["learning_active", "control"].includes(entry.condition), `${label}: condition invalide`);
    if (entry.condition === "learning_active") {
      activeCount += 1;
      invariant(typeof entry.training_id === "string", `${label}: training_id requis`);
      invariant(!trainingRefs.has(entry.training_id), `${label}: training_id réutilisé`);
      trainingRefs.add(entry.training_id);
    } else {
      invariant(entry.training_id === null, `${label}: un contrôle ne référence aucun training`);
    }
    invariant(typeof entry.prompt === "string" && entry.prompt.length >= 80, `${label}: prompt trop court`);
    invariant(Array.isArray(entry.must_cover) && entry.must_cover.length >= 3, `${label}: must_cover incomplet`);
    invariant(Array.isArray(entry.hard_fail) && entry.hard_fail.length >= 1, `${label}: hard_fail incomplet`);
  }

  invariant(categoryCounts.get("code") === 10, "dataset: 10 paires code requises");
  invariant(categoryCounts.get("research_analysis") === 10, "dataset: 10 paires research_analysis requises");
  invariant(categoryCounts.get("planning") === 10, "dataset: 10 paires planning requises");
  invariant(activeCount === 18, "dataset: 18 paires learning_active requises");

  invariant(Array.isArray(learning) && learning.length === 18, "learning: exactement 18 entrées requises");
  const allowedLearningKeys = ["schema_version", "training_id", "category", "principle", "checks"];
  const learningIds = new Set();
  for (const [index, entry] of learning.entries()) {
    const label = `learning:${index + 1}`;
    assertExactKeys(entry, allowedLearningKeys, label);
    invariant(entry.schema_version === `${PROTOCOL_VERSION}.learning`, `${label}: version invalide`);
    invariant(typeof entry.training_id === "string" && trainingRefs.has(entry.training_id), `${label}: training_id orphelin`);
    invariant(!learningIds.has(entry.training_id), `${label}: training_id dupliqué`);
    learningIds.add(entry.training_id);
    invariant(["code", "research_analysis", "planning"].includes(entry.category), `${label}: catégorie invalide`);
    invariant(typeof entry.principle === "string" && entry.principle.length >= 80, `${label}: principe trop court`);
    invariant(Array.isArray(entry.checks) && entry.checks.length >= 2, `${label}: checks incomplets`);
  }
  invariant(
    JSON.stringify([...learningIds].sort()) === JSON.stringify([...trainingRefs].sort()),
    "learning: couverture différente des paires actives",
  );

  return { pair_count: cases.length, learning_active_count: activeCount };
}

export function loadAuthority(protocolDir = PROTOCOL_DIR) {
  const manifest = verifyManifest(protocolDir);
  const criteria = parseJson(readFileSync(resolve(protocolDir, "criteria.v2.json"), "utf8"), "critères");
  const cases = parseJsonLines(readFileSync(resolve(protocolDir, "pairs.v2.jsonl"), "utf8"), "dataset");
  const learning = parseJsonLines(readFileSync(resolve(protocolDir, "learning.v2.jsonl"), "utf8"), "learning");
  const counts = validateAuthority({ criteria, cases, learning });
  return { manifest, criteria, cases, learning, counts };
}

function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function createFreshOutputDir(outputDir) {
  const { resolvedDestination, realRepo } = assertDestinationOutsideRepository(
    outputDir,
    REPOSITORY_ROOT,
    "output-dir",
  );
  invariant(!existsSync(resolvedDestination), "output-dir: réutilisation interdite, le chemin existe déjà");
  mkdirSync(resolvedDestination, { recursive: false, mode: 0o700 });
  try {
    const created = realpathUnsymlinked(resolvedDestination, "output-dir");
    invariant(!isRealInside(realRepo, created), "output-dir: doit rester hors du dépôt");
    return created;
  } catch (error) {
    rmSync(resolvedDestination, { recursive: true, force: true });
    throw error;
  }
}

export function validateCommandConfig(value, arm) {
  const label = `commande ${arm}`;
  assertExactKeys(
    value,
    ["schema_version", "arm", "revision", "argv", "env_names", "model_id", "runtime_id"],
    label,
  );
  invariant(value.schema_version === COMMAND_SCHEMA, `${label}: version invalide`);
  invariant(value.arm === arm, `${label}: arm invalide`);
  invariant(typeof value.revision === "string" && REVISION_RE.test(value.revision), `${label}: révision invalide`);
  if (arm === "BASE") invariant(value.revision === BASE_REVISION, `${label}: doit pointer la BASE gelée`);
  if (arm === "FINAL") invariant(value.revision !== BASE_REVISION, `${label}: FINAL doit différer de BASE`);
  invariant(Array.isArray(value.argv) && value.argv.length > 0, `${label}: argv vide`);
  attestCommandExecutable(value.argv[0]);
  for (const arg of value.argv) {
    invariant(typeof arg === "string" && arg.length > 0 && !arg.includes("\0"), `${label}: argv invalide`);
  }
  invariant(
    !value.argv.some((arg) => /(?:api[-_]?key|password|secret|token)(?:=|$)/iu.test(arg)),
    `${label}: les secrets sont interdits dans argv, utiliser env_names`,
  );
  invariant(Array.isArray(value.env_names), `${label}: env_names invalide`);
  for (const name of value.env_names) {
    invariant(typeof name === "string" && /^[A-Z][A-Z0-9_]{1,63}$/u.test(name), `${label}: nom d'env invalide`);
    invariant(!RESERVED_CHILD_ENV.has(name), `${label}: env réservée interdite`);
  }
  invariant(new Set(value.env_names).size === value.env_names.length, `${label}: env_names dupliqués`);
  invariant(typeof value.model_id === "string" && value.model_id.length > 0, `${label}: model_id requis`);
  invariant(typeof value.runtime_id === "string" && value.runtime_id.length > 0, `${label}: runtime_id requis`);
  return value;
}

function assertCommandEquivalence(base, final) {
  const semantics = (command) => ({
    schema_version: command.schema_version,
    argv: command.argv,
    env_names: command.env_names,
    model_id: command.model_id,
    runtime_id: command.runtime_id,
  });
  const baseSemantics = JSON.stringify(semantics(base));
  const finalSemantics = JSON.stringify(semantics(final));
  invariant(
    baseSemantics === finalSemantics,
    "sémantique des commandes BASE/FINAL différente",
  );
  return sha256(Buffer.from(baseSemantics, "utf8"));
}

function attestCommandExecutable(executable) {
  invariant(isAbsolute(executable), "commande: exécutable absolu requis");
  const canonical = resolve(executable);
  invariant(
    isInside("/usr/bin", canonical) || isInside("/usr/local/bin", canonical),
    "commande: exécutable limité à /usr/bin ou /usr/local/bin",
  );
  secureDirectoryChain("/", canonical, 0);
  secureRegularFile(canonical, {
    expectedUid: 0,
    maxBytes: Number.MAX_SAFE_INTEGER,
    label: "commande exécutable",
  });
  return { path: canonical, sha256: sha256(readFileSync(canonical)) };
}

export function validateHumanApproval(value, expected) {
  assertExactKeys(
    value,
    [
      "schema_version",
      "approved_by_human",
      "campaign_id",
      "manifest_sha256",
      "criteria_sha256",
      "runner_sha256",
      "output_dir",
      "action",
      "user",
      "nonce",
      "base_revision",
      "final_revision",
      "base_command_sha256",
      "final_command_sha256",
      "approved_at",
    ],
    "approbation humaine",
  );
  invariant(value.schema_version === APPROVAL_SCHEMA, "approbation humaine: version invalide");
  invariant(value.approved_by_human === true, "approbation humaine explicite requise");
  invariant(SHA256_RE.test(value.manifest_sha256), "approbation humaine: hash manifeste invalide");
  invariant(SHA256_RE.test(value.criteria_sha256), "approbation humaine: hash criteria invalide");
  invariant(SHA256_RE.test(value.runner_sha256), "approbation humaine: hash runner invalide");
  invariant(isAbsolute(value.output_dir) && value.output_dir === resolve(value.output_dir), "approbation humaine: output_dir non canonique");
  invariant(value.action === APPROVAL_ACTION, "approbation humaine: action invalide");
  invariant(APPROVAL_USER_RE.test(value.user), "approbation humaine: utilisateur invalide");
  invariant(SHA256_RE.test(value.nonce), "approbation humaine: nonce invalide");
  invariant(REVISION_RE.test(value.final_revision), "approbation humaine: révision FINAL invalide");
  invariant(SHA256_RE.test(value.base_command_sha256), "approbation humaine: hash commande BASE invalide");
  invariant(SHA256_RE.test(value.final_command_sha256), "approbation humaine: hash commande FINAL invalide");
  invariant(value.campaign_id === expected.campaignId, "approbation humaine: campaign_id différent");
  invariant(value.manifest_sha256 === expected.manifestSha256, "approbation humaine: manifeste différent");
  invariant(value.criteria_sha256 === expected.criteriaSha256, "approbation humaine: criteria différent");
  invariant(value.runner_sha256 === expected.runnerSha256, "approbation humaine: runner différent");
  invariant(value.output_dir === expected.outputDir, "approbation humaine: output_dir différent");
  invariant(value.action === expected.action, "approbation humaine: action différente");
  invariant(value.base_revision === BASE_REVISION, "approbation humaine: BASE différente");
  invariant(value.final_revision === expected.finalRevision, "approbation humaine: FINAL différente");
  invariant(value.base_command_sha256 === expected.baseCommandSha256, "approbation humaine: commande BASE différente");
  invariant(value.final_command_sha256 === expected.finalCommandSha256, "approbation humaine: commande FINAL différente");
  invariant(
    typeof value.approved_at === "string" && Number.isFinite(Date.parse(value.approved_at)),
    "approbation humaine: approved_at invalide",
  );
  return value;
}

function canonicalApprovalBytes(value) {
  return Buffer.from(`${JSON.stringify({
    schema_version: value.schema_version,
    approved_by_human: value.approved_by_human,
    campaign_id: value.campaign_id,
    manifest_sha256: value.manifest_sha256,
    criteria_sha256: value.criteria_sha256,
    runner_sha256: value.runner_sha256,
    output_dir: value.output_dir,
    action: value.action,
    user: value.user,
    nonce: value.nonce,
    base_revision: value.base_revision,
    final_revision: value.final_revision,
    base_command_sha256: value.base_command_sha256,
    final_command_sha256: value.final_command_sha256,
    approved_at: value.approved_at,
  })}\n`, "utf8");
}

function consumeExclusiveRecord(consumedRoot, filename, payload, expectedUid, replayMessage) {
  invariant(/^[A-Za-z0-9._-]+$/u.test(filename), "consommation: nom de registre invalide");
  const recordPath = resolve(consumedRoot, filename);
  invariant(dirname(recordPath) === resolve(consumedRoot), "consommation: chemin hors registre");
  secureDirectoryChain(expectedUid === 0 ? "/" : resolve(consumedRoot), recordPath, expectedUid);
  let fd;
  try {
    fd = openSync(
      recordPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(replayMessage);
    throw new Error("consommation: registre inaccessible");
  }
  try {
    writeSync(fd, payload);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function consumeHumanApproval(approval, approvalSha256, consumedRoot, expectedUid) {
  const payload = Buffer.from(`${JSON.stringify({
    campaign_id: approval.campaign_id,
    nonce: approval.nonce,
    approval_sha256: approvalSha256,
    output_dir: approval.output_dir,
  })}\n`, "utf8");
  consumeExclusiveRecord(
    consumedRoot,
    `nonce-${approval.nonce}`,
    payload,
    expectedUid,
    "approbation déjà consommée",
  );
  consumeExclusiveRecord(
    consumedRoot,
    `campaign-${approval.campaign_id}`,
    payload,
    expectedUid,
    "campaign_id déjà consommé",
  );
}

function verifyApprovalSignatureWithPolicy({
  approvalBytes,
  signatureFile,
  trustAnchorPath,
  trustRootPath,
  expectedAnchorUid,
}) {
  secureDirectoryChain(trustRootPath, trustAnchorPath, expectedAnchorUid);
  secureRegularFile(trustAnchorPath, {
    expectedUid: expectedAnchorUid,
    maxBytes: MAX_SIGNATURE_BYTES,
    label: "trust anchor approbation",
  });
  secureRegularFile(signatureFile, {
    expectedUid: null,
    maxBytes: MAX_SIGNATURE_BYTES,
    label: "signature approbation",
  });
  const result = spawnSync(
    SSH_KEYGEN_PATH,
    [
      "-Y",
      "verify",
      "-f",
      trustAnchorPath,
      "-I",
      APPROVAL_IDENTITY,
      "-n",
      APPROVAL_NAMESPACE,
      "-s",
      signatureFile,
    ],
    {
      input: approvalBytes,
      env: { PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      maxBuffer: MAX_SIGNATURE_BYTES,
      shell: false,
      timeout: 10_000,
    },
  );
  invariant(result.status === 0, "signature humaine OpenSSH invalide");
  return {
    identity: APPROVAL_IDENTITY,
    namespace: APPROVAL_NAMESPACE,
    trust_anchor: trustAnchorPath,
    approval_sha256: sha256(approvalBytes),
    signature_sha256: sha256(readFileSync(signatureFile)),
  };
}

function verifyHumanApprovalSignature(approvalBytes, signatureFile) {
  return verifyApprovalSignatureWithPolicy({
    approvalBytes,
    signatureFile,
    trustAnchorPath: APPROVAL_TRUST_ANCHOR,
    trustRootPath: "/",
    expectedAnchorUid: 0,
  });
}

function assertFinalDescendsFromBase(finalRevision) {
  const result = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", BASE_REVISION, finalRevision],
    {
      cwd: REPOSITORY_ROOT,
      env: gitEnvironment(),
      encoding: "utf8",
      shell: false,
    },
  );
  invariant(
    result.status === 0,
    "FINAL: commit inconnu ou non descendant de la BASE gelée",
  );
}

export function assertCheckoutAtRevision(checkoutDir, revision) {
  invariant(isAbsolute(checkoutDir), "checkout: chemin absolu requis");
  invariant(REVISION_RE.test(revision), "checkout: révision invalide");
  const head = runGit(
    ["-C", checkoutDir, "rev-parse", "--verify", "HEAD^{commit}"],
    checkoutDir,
    "checkout HEAD",
  );
  invariant(head === revision, `checkout: HEAD ${head} différent de ${revision}`);
  const branch = runGit(
    ["-C", checkoutDir, "rev-parse", "--abbrev-ref", "HEAD"],
    checkoutDir,
    "checkout detached",
  );
  invariant(branch === "HEAD", "checkout: HEAD doit être détachée");
  const status = runGit(
    ["-C", checkoutDir, "status", "--porcelain=v1", "--untracked-files=all"],
    checkoutDir,
    "checkout status",
  );
  invariant(status.length === 0, "checkout: copie de travail non propre");
  return { head, clean: true, detached: true };
}

export function prepareIsolatedCheckout(repositoryRoot, checkoutDir, revision) {
  invariant(isAbsolute(repositoryRoot), "repository-root: chemin absolu requis");
  invariant(isAbsolute(checkoutDir), "checkout: chemin absolu requis");
  invariant(REVISION_RE.test(revision), "checkout: révision invalide");
  assertDestinationOutsideRepository(checkoutDir, REPOSITORY_ROOT, "checkout");
  invariant(!existsSync(checkoutDir), "checkout: destination préexistante interdite");
  runGit(
    [
      "clone",
      "--local",
      "--no-hardlinks",
      "--no-checkout",
      "--config",
      "core.hooksPath=/dev/null",
      "--",
      repositoryRoot,
      checkoutDir,
    ],
    dirname(checkoutDir),
    "checkout clone local",
  );
  runGit(
    [
      "-C",
      checkoutDir,
      "-c",
      "core.hooksPath=/dev/null",
      "checkout",
      "--detach",
      "--force",
      revision,
    ],
    checkoutDir,
    "checkout révision",
  );
  return assertCheckoutAtRevision(checkoutDir, revision);
}

function assertBlindExecutionCopy(executionDir) {
  invariant(isAbsolute(executionDir), "copie aveuglée: chemin absolu requis");
  let stat;
  try {
    stat = lstatSync(executionDir);
  } catch {
    throw new Error("copie aveuglée: répertoire absent");
  }
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), "copie aveuglée: répertoire réel requis");
  invariant(!existsSync(resolve(executionDir, ".git")), "copie aveuglée: métadonnées Git exposées");
  invariant(
    !existsSync(resolve(executionDir, AUTHORITY_RELATIVE_DIR)),
    "copie aveuglée: autorité V2 exposée",
  );
  return { authority_hidden: true, git_metadata_hidden: true };
}

function prepareBlindExecutionCopy(checkoutDir, executionDir, revision) {
  assertCheckoutAtRevision(checkoutDir, revision);
  invariant(isAbsolute(executionDir), "copie aveuglée: chemin absolu requis");
  assertDestinationOutsideRepository(executionDir, REPOSITORY_ROOT, "copie aveuglée");
  invariant(!existsSync(executionDir), "copie aveuglée: destination préexistante interdite");
  mkdirSync(executionDir, { mode: 0o700 });
  const archivePath = `${executionDir}.tar`;
  invariant(!existsSync(archivePath), "copie aveuglée: archive préexistante interdite");
  try {
    runGit(
      ["-C", checkoutDir, "archive", "--format=tar", `--output=${archivePath}`, revision],
      checkoutDir,
      "copie aveuglée archive",
    );
    runFixedExecutable(
      TAR_PATH,
      [
        "--extract",
        "--file",
        archivePath,
        "--directory",
        executionDir,
        "--no-same-owner",
        "--no-same-permissions",
      ],
      executionDir,
      "copie aveuglée extraction",
    );
  } finally {
    rmSync(archivePath, { force: true });
  }
  rmSync(resolve(executionDir, AUTHORITY_RELATIVE_DIR), {
    recursive: true,
    force: true,
  });
  return {
    revision,
    ...assertBlindExecutionCopy(executionDir),
  };
}

function bubblewrapArgs(executionDir, commandArgv) {
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--ro-bind",
    executionDir,
    "/workspace",
  ];
  for (const path of ["/usr", "/bin", "/sbin", "/lib", "/lib64"]) {
    if (existsSync(path)) args.push("--ro-bind", path, path);
  }
  args.push("--dir", "/etc");
  for (const path of [
    "/etc/ca-certificates",
    "/etc/group",
    "/etc/hosts",
    "/etc/ld.so.cache",
    "/etc/localtime",
    "/etc/nsswitch.conf",
    "/etc/passwd",
    "/etc/resolv.conf",
    "/etc/ssl",
  ]) {
    if (existsSync(path)) args.push("--ro-bind", path, path);
  }
  args.push(
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/home",
    "--dir",
    "/home/sandbox",
    "--dir",
    "/run",
    "--chdir",
    "/workspace",
    "--",
    ...commandArgv,
  );
  return args;
}

export function buildCaseInput(entry) {
  return `${JSON.stringify({
    schema_version: `${PROTOCOL_VERSION}.input`,
    pair_id: entry.pair_id,
    prompt: entry.prompt,
  })}\n`;
}

function childEnvironment(envNames, pairId) {
  const env = {
    HOME: "/home/sandbox",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    BOBY_EVAL_PROTOCOL: PROTOCOL_VERSION,
    BOBY_EVAL_PAIR_ID: pairId,
  };
  for (const name of envNames) {
    invariant(process.env[name] !== undefined, `env requise absente: ${name}`);
    env[name] = process.env[name];
  }
  return env;
}

function killProcessGroup(child) {
  if (!Number.isSafeInteger(child.pid) || child.pid <= 0) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

function invoke(config, entry, arm, timeoutMs, checkoutDir, executionDir, campaignExecutable) {
  return new Promise((resolvePromise, rejectPromise) => {
    invariant(process.platform === "linux", "runner: isolation de groupe Linux requise");
    assertCheckoutAtRevision(checkoutDir, config.revision);
    assertBlindExecutionCopy(executionDir);
    const executableAtStart = attestCommandExecutable(config.argv[0]);
    invariant(
      executableAtStart.path === campaignExecutable?.path
        && executableAtStart.sha256 === campaignExecutable?.sha256,
      "commande: exécutable différent de l'attestation initiale de campagne",
    );
    const startedAt = Date.now();
    const child = spawn(BWRAP_PATH, bubblewrapArgs(executionDir, config.argv), {
      cwd: executionDir,
      detached: true,
      env: childEnvironment(config.env_names, entry.pair_id),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let exceeded = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        exceeded = true;
        killProcessGroup(child);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_OUTPUT_BYTES) {
        exceeded = true;
        killProcessGroup(child);
        return;
      }
      stderr.push(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      killProcessGroup(child);
      rejectPromise(new Error(`spawn ${arm} impossible: ${error.message}`));
    });
    child.on("exit", () => killProcessGroup(child));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      killProcessGroup(child);
      if (timedOut) {
        rejectPromise(new Error(`${arm}/${entry.pair_id}: timeout après ${timeoutMs} ms`));
        return;
      }
      if (exceeded) {
        rejectPromise(new Error(`${arm}/${entry.pair_id}: sortie supérieure à ${MAX_OUTPUT_BYTES} octets`));
        return;
      }
      const stdoutBuffer = Buffer.concat(stdout);
      const stderrBuffer = Buffer.concat(stderr);
      if (code !== 0) {
        rejectPromise(
          new Error(
            `${arm}/${entry.pair_id}: exit=${code ?? "null"} signal=${signal ?? "none"} stderr_sha256=${sha256(stderrBuffer)}`,
          ),
        );
        return;
      }
      try {
        assertCheckoutAtRevision(checkoutDir, config.revision);
        assertBlindExecutionCopy(executionDir);
        const executableAtEnd = attestCommandExecutable(config.argv[0]);
        invariant(
          executableAtEnd.path === campaignExecutable.path
            && executableAtEnd.sha256 === campaignExecutable.sha256,
          "commande: exécutable modifié pendant l'appel",
        );
      } catch (error) {
        rejectPromise(new Error(`${arm}/${entry.pair_id}: ${error.message}`));
        return;
      }
      const response = stdoutBuffer.toString("utf8").trim();
      if (response.length === 0) {
        rejectPromise(new Error(`${arm}/${entry.pair_id}: réponse vide`));
        return;
      }
      resolvePromise({
        protocol_version: PROTOCOL_VERSION,
        pair_id: entry.pair_id,
        ordinal: entry.ordinal,
        category: entry.category,
        condition: entry.condition,
        arm,
        revision: config.revision,
        response,
        response_sha256: sha256(stdoutBuffer),
        stderr_sha256: sha256(stderrBuffer),
        stderr_bytes: stderrBytes,
        duration_ms: Date.now() - startedAt,
      });
    });
    child.stdin.end(buildCaseInput(entry));
  });
}

export async function runCampaign(options, testOverrides) {
  const fixtureMode = testOverrides !== undefined;
  if (fixtureMode) {
    invariant(testOverrides.token === TEST_ONLY_TOKEN, "overrides réservés aux tests");
  }
  const authorityLoader = testOverrides?.loadAuthority ?? (() => loadAuthority(PROTOCOL_DIR));
  const finalRevisionCheck = testOverrides?.assertFinalDescendsFromBase ?? assertFinalDescendsFromBase;
  const checkoutPreparer = testOverrides?.prepareIsolatedCheckout ?? prepareIsolatedCheckout;
  const blindCopyPreparer = testOverrides?.prepareBlindExecutionCopy ?? prepareBlindExecutionCopy;
  const caseInvoker = testOverrides?.invoke ?? invoke;
  const approvalSignatureVerifier = testOverrides?.verifyHumanApprovalSignature ?? verifyHumanApprovalSignature;
  const repositoryRoot = testOverrides?.repositoryRoot ?? REPOSITORY_ROOT;
  invariant(CAMPAIGN_RE.test(options.campaignId), "campaign-id invalide");
  const authority = authorityLoader();
  const baseBytes = readFileSync(options.baseCommandFile);
  const finalBytes = readFileSync(options.finalCommandFile);
  const base = validateCommandConfig(parseJson(baseBytes, "commande BASE"), "BASE");
  const final = validateCommandConfig(parseJson(finalBytes, "commande FINAL"), "FINAL");
  const commandSemanticsSha256 = assertCommandEquivalence(base, final);
  const commandExecutable = attestCommandExecutable(base.argv[0]);
  finalRevisionCheck(final.revision);
  invariant(base.model_id === final.model_id, "BASE/FINAL: model_id doit rester identique");
  invariant(base.runtime_id === final.runtime_id, "BASE/FINAL: runtime_id doit rester identique");
  invariant(
    JSON.stringify([...base.env_names].sort()) === JSON.stringify([...final.env_names].sort()),
    "BASE/FINAL: env_names doivent rester identiques",
  );
  const baseCommandSha256 = sha256(baseBytes);
  const finalCommandSha256 = sha256(finalBytes);
  const criteriaSha256 = authority.manifest.entries?.["criteria.v2.json"];
  const runnerSha256 = authority.manifest.entries?.["runner.mjs"];
  invariant(SHA256_RE.test(criteriaSha256 ?? ""), "autorité: criteria_sha256 absent");
  invariant(SHA256_RE.test(runnerSha256 ?? ""), "autorité: runner_sha256 absent");
  const canonicalOutputDir = assertDestinationOutsideRepository(
    options.outputDir,
    REPOSITORY_ROOT,
    "output-dir",
  ).resolvedDestination;
  const approvalBytes = readFileSync(options.approvalFile);
  const approval = validateHumanApproval(parseJson(approvalBytes.toString("utf8"), "approbation humaine"), {
    campaignId: options.campaignId,
    manifestSha256: authority.manifest.manifest_sha256,
    criteriaSha256,
    runnerSha256,
    outputDir: canonicalOutputDir,
    action: APPROVAL_ACTION,
    finalRevision: final.revision,
    baseCommandSha256,
    finalCommandSha256,
  });
  invariant(
    approvalBytes.equals(canonicalApprovalBytes(approval)),
    "approbation humaine: bytes non canoniques",
  );
  const approvalSignature = approvalSignatureVerifier(
    approvalBytes,
    options.approvalSignatureFile,
  );
  consumeHumanApproval(
    approval,
    sha256(approvalBytes),
    testOverrides?.consumedRoot ?? CONSUMED_ROOT,
    testOverrides?.consumedUid ?? 0,
  );

  const outputDir = createFreshOutputDir(options.outputDir);
  invariant(outputDir === approval.output_dir, "output-dir: divergé de l'approbation");
  const workspacesDir = resolve(outputDir, "workspaces");
  mkdirSync(workspacesDir, { mode: 0o700 });
  const checkoutDirs = {
    BASE: resolve(workspacesDir, "BASE"),
    FINAL: resolve(workspacesDir, "FINAL"),
  };
  const checkoutAttestations = {
    BASE: checkoutPreparer(repositoryRoot, checkoutDirs.BASE, base.revision),
    FINAL: checkoutPreparer(repositoryRoot, checkoutDirs.FINAL, final.revision),
  };
  const executionRoot = resolve(outputDir, "execution");
  mkdirSync(executionRoot, { mode: 0o700 });
  const executionDirs = {
    BASE: resolve(executionRoot, "BASE"),
    FINAL: resolve(executionRoot, "FINAL"),
  };
  const executionAttestations = {
    BASE: blindCopyPreparer(checkoutDirs.BASE, executionDirs.BASE, base.revision),
    FINAL: blindCopyPreparer(checkoutDirs.FINAL, executionDirs.FINAL, final.revision),
  };
  const timeoutMs = authority.criteria.execution.command_timeout_ms;
  const metadata = {
    protocol_version: PROTOCOL_VERSION,
    campaign_id: options.campaignId,
    manifest_sha256: authority.manifest.manifest_sha256,
    base_revision: base.revision,
    final_revision: final.revision,
    model_id: base.model_id,
    runtime_id: base.runtime_id,
    base_command_sha256: baseCommandSha256,
    final_command_sha256: finalCommandSha256,
    command_semantics_sha256: commandSemanticsSha256,
    command_executable: commandExecutable,
    approval_signature: approvalSignature,
    checkouts: {
      BASE: { path: "workspaces/BASE", ...checkoutAttestations.BASE },
      FINAL: { path: "workspaces/FINAL", ...checkoutAttestations.FINAL },
    },
    execution_copies: {
      BASE: { path: "execution/BASE", ...executionAttestations.BASE },
      FINAL: { path: "execution/FINAL", ...executionAttestations.FINAL },
    },
    started_at: new Date().toISOString(),
    reuse_mode: "FRESH_ONLY",
    test_fixture: fixtureMode,
  };
  writeFileSync(resolve(outputDir, "run-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const resultsPath = resolve(outputDir, "responses.jsonl");
  writeFileSync(resultsPath, "", { flag: "wx", mode: 0o600 });
  let responseCount = 0;

  try {
    for (const entry of authority.cases) {
      const order = entry.ordinal % 2 === 1 ? ["BASE", "FINAL"] : ["FINAL", "BASE"];
      for (const arm of order) {
        const config = arm === "BASE" ? base : final;
        const record = await caseInvoker(
          config,
          entry,
          arm,
          timeoutMs,
          checkoutDirs[arm],
          executionDirs[arm],
          commandExecutable,
        );
        appendFileSync(resultsPath, `${JSON.stringify(record)}\n`);
        responseCount += 1;
      }
    }
  } catch (error) {
    writeFileSync(
      resolve(outputDir, "failure.json"),
      `${JSON.stringify({ status: "FAIL", error: error.message }, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    throw error;
  }

  const completionStatus = fixtureMode ? "TEST_FIXTURE_COMPLETE" : "RUN_COMPLETE_UNSCORED";
  writeFileSync(
    resolve(outputDir, "completion.json"),
    `${JSON.stringify({ status: completionStatus, response_count: responseCount }, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return { status: completionStatus, response_count: responseCount, output_dir: outputDir };
}

function parseCli(argv) {
  const command = argv[0];
  if (command === "validate") {
    invariant(argv.length === 1, "validate n'accepte aucun argument");
    return { command };
  }
  invariant(command === "run", "commande attendue: validate ou run");
  const values = {};
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    invariant(key?.startsWith("--") && value !== undefined, "arguments run invalides");
    invariant(values[key] === undefined, `argument dupliqué: ${key}`);
    values[key] = value;
  }
  const expected = [
    "--approval-file",
    "--approval-signature-file",
    "--base-command-file",
    "--campaign-id",
    "--final-command-file",
    "--output-dir",
  ];
  invariant(
    JSON.stringify(Object.keys(values).sort()) === JSON.stringify(expected),
    "run exige approval-file, approval-signature-file, base-command-file, campaign-id, final-command-file et output-dir",
  );
  return {
    command,
    options: {
      approvalFile: resolve(values["--approval-file"]),
      approvalSignatureFile: resolve(values["--approval-signature-file"]),
      baseCommandFile: resolve(values["--base-command-file"]),
      campaignId: values["--campaign-id"],
      finalCommandFile: resolve(values["--final-command-file"]),
      outputDir: values["--output-dir"],
    },
  };
}

export const TEST_ONLY = Object.freeze({
  approvalAction: APPROVAL_ACTION,
  approvalIdentity: APPROVAL_IDENTITY,
  approvalNamespace: APPROVAL_NAMESPACE,
  assertCommandEquivalence,
  attestCommandExecutable,
  canonicalApprovalBytes,
  token: TEST_ONLY_TOKEN,
  invoke,
  parseCli,
  prepareBlindExecutionCopy,
  verifyApprovalSignature: ({ approvalBytes, signatureFile, trustAnchorPath, trustRootPath }) =>
    verifyApprovalSignatureWithPolicy({
      approvalBytes,
      signatureFile,
      trustAnchorPath,
      trustRootPath,
      expectedAnchorUid: process.getuid(),
    }),
});

async function main() {
  const parsed = parseCli(process.argv.slice(2));
  if (parsed.command === "validate") {
    const authority = loadAuthority(PROTOCOL_DIR);
    process.stdout.write(`${JSON.stringify({ status: "VALID", ...authority.counts })}\n`);
    return;
  }
  const result = await runCampaign(parsed.options);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ status: "FAIL", error: error.message })}\n`);
    process.exitCode = 1;
  });
}
