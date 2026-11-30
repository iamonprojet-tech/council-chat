import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as realChildProcess from "node:child_process";
import { createHash } from "node:crypto";
import * as realFs from "node:fs";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mockModuleOptions } from "../../src/server/test_helpers/mock_module_exports.ts";
import { deflateSync } from "node:zlib";

const SCENARIO_ENV = "BOBY_COVERAGE_FAULT_SCENARIO";
const scenario = process.env[SCENARIO_ENV];

function scratch(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

async function loadReleaseModule(fsOverrides: Record<string, unknown>) {
  mock.module("node:fs", mockModuleOptions({ ...realFs, ...fsOverrides }));
  return import("../../scripts/build-web-release.mjs");
}

async function loadDeployModule(childProcessOverrides: Record<string, unknown>) {
  mock.module("node:child_process", {
    namedExports: { ...realChildProcess, ...childProcessOverrides },
  });
  return import("../../src/server/jobs/deploy.ts");
}

async function loadSealedModule(
  fsOverrides: Record<string, unknown>,
  childProcessOverrides: Record<string, unknown> = {},
) {
  mock.module("node:fs", mockModuleOptions({ ...realFs, ...fsOverrides }));
  mock.module("node:child_process", {
    namedExports: { ...realChildProcess, ...childProcessOverrides },
  });
  return import("../../src/server/jobs/sealed_workspace.ts");
}

async function loadWorktreeModule(
  childProcessOverrides: Record<string, unknown>,
  fsOverrides: Record<string, unknown> = {},
) {
  mock.module("node:fs", mockModuleOptions({ ...realFs, ...fsOverrides }));
  mock.module("node:child_process", {
    namedExports: { ...realChildProcess, ...childProcessOverrides },
  });
  return import("../../src/server/jobs/worktree.ts");
}

async function loadSecurityModule(fsOverrides: Record<string, unknown>) {
  mock.module("node:fs", mockModuleOptions({ ...realFs, ...fsOverrides }));
  return import("../../scripts/security-index-gate.mjs");
}

async function loadGitSandboxModule(childProcessOverrides: Record<string, unknown>) {
  mock.module("node:child_process", {
    namedExports: { ...realChildProcess, ...childProcessOverrides },
  });
  return import("../../src/server/sandbox/git_sandbox.ts");
}

async function loadDiffCoverageModule(childProcessOverrides: Record<string, unknown>) {
  mock.module("node:child_process", {
    namedExports: { ...realChildProcess, ...childProcessOverrides },
  });
  return import("../../scripts/diff-coverage-core.mjs");
}

async function runChildScenario(name: string): Promise<void> {
  const root = scratch(`boby-release-fault-${name}-`);
  let injections = 0;
  try {
    if (name === "copy-destination-corruption") {
      const source = join(root, "source");
      const destination = join(root, "copy");
      const sourceFile = join(source, "pkg.js");
      const destinationFile = join(destination, "pkg.js");
      mkdirSync(source, { mode: 0o700 });
      writeFileSync(sourceFile, "export const value = 1;\n", { mode: 0o600 });

      const release = await loadReleaseModule({
        copyFileSync(from: realFs.PathLike, to: realFs.PathLike, mode?: number) {
          const result = realFs.copyFileSync(from, to, mode);
          if (String(from) === sourceFile && String(to) === destinationFile) {
            injections += 1;
            realFs.writeFileSync(destinationFile, "corrupted after the real copy\n", { mode: 0o600 });
          }
          return result;
        },
      });
      assert.throws(
        () => release.copyDependencySnapshot(source, destination),
        (error: unknown) => error instanceof release.WebReleaseError &&
          error.code === "DEPENDENCY_CHANGED" &&
          /copie dépendance divergente/.test(error.message),
      );
      assert.equal(readFileSync(destinationFile, "utf8"), "corrupted after the real copy\n");
    } else if (name === "copy-source-toctou") {
      const source = join(root, "source");
      const destination = join(root, "copy");
      const sourceFile = join(source, "pkg.js");
      const destinationFile = join(destination, "pkg.js");
      const original = "export const value = 1;\n";
      const changed = "export const value = 2;\n";
      mkdirSync(source, { mode: 0o700 });
      writeFileSync(sourceFile, original, { mode: 0o600 });

      const release = await loadReleaseModule({
        readFileSync(path: realFs.PathOrFileDescriptor, options?: unknown) {
          const bytes = realFs.readFileSync(path, options as never);
          if (String(path) === destinationFile && injections === 0) {
            injections += 1;
            realFs.writeFileSync(sourceFile, changed, { mode: 0o600 });
          }
          return bytes;
        },
      });
      assert.throws(
        () => release.copyDependencySnapshot(source, destination),
        (error: unknown) => error instanceof release.WebReleaseError &&
          error.code === "DEPENDENCY_CHANGED" &&
          /node_modules modifié pendant sa copie/.test(error.message),
      );
      assert.equal(readFileSync(destinationFile, "utf8"), original);
      assert.equal(readFileSync(sourceFile, "utf8"), changed);
    } else if (name === "extraneous-recreated") {
      const dependencies = join(root, "node_modules");
      const target = join(dependencies, "extra");
      mkdirSync(target, { recursive: true, mode: 0o700 });
      writeFileSync(join(target, "package.json"), "{}\n", { mode: 0o600 });

      const release = await loadReleaseModule({
        rmSync(path: realFs.PathLike, options?: realFs.RmDirOptions) {
          const result = realFs.rmSync(path, options as never);
          if (String(path) === target) {
            injections += 1;
            realFs.mkdirSync(target, { mode: 0o700 });
            realFs.writeFileSync(join(target, "raced"), "real concurrent residue\n", { mode: 0o600 });
          }
          return result;
        },
      });
      assert.throws(
        () => release.removeExtraneousDependencies(dependencies, [
          "extraneous: extra@1.0.0 /tmp/workspace/node_modules/extra",
        ]),
        (error: unknown) => error instanceof release.WebReleaseError &&
          error.code === "INVALID_DEPENDENCY_TREE" &&
          /suppression extraneous non prouvée/.test(error.message),
      );
      assert.equal(readFileSync(join(target, "raced"), "utf8"), "real concurrent residue\n");
    } else if (name === "dangling-link-recreated") {
      const dependencies = join(root, "node_modules");
      const bin = join(dependencies, ".bin");
      const link = join(bin, "missing-cli");
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      symlinkSync("../missing/cli", link);

      const release = await loadReleaseModule({
        rmSync(path: realFs.PathLike, options?: realFs.RmDirOptions) {
          const result = realFs.rmSync(path, options as never);
          if (String(path) === link) {
            injections += 1;
            realFs.writeFileSync(link, "real concurrent replacement\n", { mode: 0o600 });
          }
          return result;
        },
      });
      assert.throws(
        () => release.removeDanglingInternalSymlinks(dependencies),
        (error: unknown) => error instanceof release.WebReleaseError &&
          error.code === "INVALID_BUILD_TREE" &&
          /suppression symlink pendant non prouvée/.test(error.message),
      );
      assert.equal(readFileSync(link, "utf8"), "real concurrent replacement\n");
    } else if (name === "deploy-index-race") {
      const jobId = "fault-index-race";
      const branch = `feat/job-${jobId}`;
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("git", ["-C", root, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "boby-test",
            GIT_AUTHOR_EMAIL: "test@boby.local",
            GIT_COMMITTER_NAME: "boby-test",
            GIT_COMMITTER_EMAIL: "test@boby.local",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", branch);
      git("config", "user.email", "test@boby.local");
      git("config", "user.name", "boby-test");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(root, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");
      const baseSha = git("rev-parse", "HEAD");
      writeFileSync(join(root, "change.txt"), "approved bytes\n", { mode: 0o600 });

      const deploy = await loadDeployModule({
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const result = realChildProcess.spawnSync(command, args, options as never);
          const fsckAt = args.indexOf("fsck");
          if (String(command) === "/usr/bin/git" && options.cwd === root &&
              result.status === 0 && fsckAt >= 0 && args.at(-1) !== baseSha && injections === 0) {
            const mutation = realChildProcess.spawnSync(
              "/usr/bin/git",
              ["-C", root, "add", "--", "change.txt"],
              { encoding: "utf8", env: { ...process.env } },
            );
            assert.equal(mutation.status, 0, mutation.stderr);
            injections += 1;
          }
          return result;
        },
      });
      let captured: unknown;
      assert.throws(
        () => deploy.freezePatchForApproval({
          jobId,
          worktreePath: root,
          branch,
          intent: "patch réellement muté après fsck",
          expectedBaseSha: baseSha,
        }),
        (error: unknown) => {
          captured = error;
          return error instanceof Error &&
            /Gel détaché échoué et invariants hôte non prouvés/.test(error.message);
        },
      );
      assert.ok(captured instanceof Error);
      assert.ok(captured.cause instanceof Error);
      assert.match(captured.cause.message, /gel détaché a modifié HEAD, une ref ou l'index réel/i);
      assert.equal(git("rev-parse", "HEAD"), baseSha);
      assert.equal(git("diff", "--cached", "--name-only"), "change.txt");
    } else if (name === "deploy-commit-encoding-race" ||
        name === "deploy-commit-identity-swap" ||
        name === "deploy-attributes-race" ||
        name === "deploy-receipt-attributes-race") {
      // Quatre fenêtres réelles du gel détaché : la config Git, l'objet commit
      // durable et les attributs de rendu sont relus à des instants distincts
      // de ceux où ils ont été prouvés.
      const jobId = name.replace(/^deploy-/, "fault-");
      const branch = `feat/job-${jobId}`;
      const gitRaw = (...args: string[]) => realChildProcess.spawnSync(
        "/usr/bin/git",
        ["-C", root, ...args],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "boby-test",
            GIT_AUTHOR_EMAIL: "test@boby.local",
            GIT_COMMITTER_NAME: "boby-test",
            GIT_COMMITTER_EMAIL: "test@boby.local",
          },
        },
      );
      const git = (...args: string[]) => {
        const result = gitRaw(...args);
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", branch);
      git("config", "user.email", "test@boby.local");
      git("config", "user.name", "boby-test");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(root, "README.md"), "base\n", { mode: 0o600 });
      if (name === "deploy-receipt-attributes-race") {
        // Ignoré par le commit de base : `git add -A` du snapshot temporaire ne
        // l'aspirera pas et `check-attr --cached` ne le verra jamais, alors que
        // `git diff` l'applique pleinement depuis le disque.
        writeFileSync(join(root, ".gitignore"), ".gitattributes\n", { mode: 0o600 });
      }
      git("add", "-A");
      git("commit", "-qm", "base");
      const baseSha = git("rev-parse", "HEAD");
      writeFileSync(join(root, "change.txt"), "approuve\nligne2\n", { mode: 0o600 });

      const attributesPath = join(root, ".gitattributes");
      let armed = false;
      const deploy = await loadDeployModule({
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          if (armed && injections === 0 && name === "deploy-commit-identity-swap" &&
              String(command) === "/usr/bin/git" && options.cwd === root &&
              args.includes("cat-file") && args.includes("commit")) {
            // Substitution d'objet dans la seule fenêtre exploitable : `cat-file`
            // suit un objet loose placé sous un OID mensonger, `rev-parse ^{tree}`
            // le re-hashe. L'objet honnête est donc remis avant la ligne 164.
            injections += 1;
            const oid = String(args.at(-1));
            const objectPath = join(root, ".git", "objects", oid.slice(0, 2), oid.slice(2));
            const honestObject = realFs.readFileSync(objectPath);
            const honest = realChildProcess.spawnSync(
              "/usr/bin/git",
              ["-C", root, "cat-file", "commit", oid],
              { env: { ...process.env } },
            );
            assert.equal(honest.status, 0, String(honest.stderr));
            const forgedBody = Buffer.from(
              Buffer.from(honest.stdout).toString("utf8").replace(
                "author boby <boby@council-chat.local>",
                "author evil <evil@evil.local>",
              ),
              "utf8",
            );
            realFs.chmodSync(objectPath, 0o600);
            realFs.writeFileSync(objectPath, deflateSync(Buffer.concat([
              Buffer.from(`commit ${forgedBody.length}\0`, "utf8"),
              forgedBody,
            ])));
            const swapped = realChildProcess.spawnSync(command, args, options as never);
            realFs.writeFileSync(objectPath, honestObject);
            realFs.chmodSync(objectPath, 0o444);
            return swapped;
          }
          const result = realChildProcess.spawnSync(command, args, options as never);
          const repoGit = armed && injections === 0 && String(command) === "/usr/bin/git" &&
            options.cwd === root && result.status === 0;
          if (repoGit && name === "deploy-commit-encoding-race" && args.includes("check-attr")) {
            const mutation = realChildProcess.spawnSync(
              "/usr/bin/git",
              ["-C", root, "config", "--local", "i18n.commitEncoding", "ISO-8859-1"],
              { encoding: "utf8", env: { ...process.env } },
            );
            assert.equal(mutation.status, 0, mutation.stderr);
            injections += 1;
          }
          if (repoGit && name === "deploy-attributes-race" && args.includes("commit-tree")) {
            realFs.writeFileSync(attributesPath, "change.txt -diff\n", { mode: 0o600 });
            injections += 1;
          }
          if (repoGit && name === "deploy-receipt-attributes-race" && args.includes("commit-tree")) {
            realFs.rmSync(attributesPath);
            injections += 1;
          }
          return result;
        },
      });
      const freezeInput = {
        jobId,
        worktreePath: root,
        branch,
        intent: "patch approuvé",
        expectedBaseSha: baseSha,
      };

      if (name === "deploy-commit-encoding-race") {
        // Gel honnête d'abord : les quatre opérandes de la garde d'en-têtes sont
        // évalués et faux, ce qui prouve que seule la faute injectée fait entrer
        // dans le bloc de refus.
        const honest = deploy.freezePatchForApproval(freezeInput);
        assert.equal(injections, 0);
        assert.match(honest.commitSha, /^[0-9a-f]{40,64}$/);
        armed = true;
        assert.throws(
          () => deploy.freezePatchForApproval(freezeInput),
          /Objet commit figé contient des métadonnées non approuvées/,
        );
        assert.equal(git("rev-parse", "HEAD"), baseSha);
        assert.equal(git("diff", "--cached", "--name-only"), "");
        // L'en-tête non approuvé est réellement scellé dans un objet durable.
        const commitOids = git("cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)")
          .split("\n")
          .filter((line) => line.endsWith(" commit"))
          .map((line) => line.split(" ")[0]!);
        const encoded = commitOids.filter((oid) =>
          git("cat-file", "commit", oid).includes("\nencoding ISO-8859-1\n"));
        assert.equal(encoded.length, 1, `objets commit: ${commitOids.join(",")}`);
        assert.match(git("cat-file", "commit", encoded[0]!), /\nparent [0-9a-f]{40,64}\n/);
      } else if (name === "deploy-commit-identity-swap") {
        armed = true;
        assert.throws(
          () => deploy.freezePatchForApproval(freezeInput),
          /Identité ou horodatage du commit figé non trusted/,
        );
        assert.equal(git("rev-parse", "HEAD"), baseSha);
        assert.equal(git("diff", "--cached", "--name-only"), "");
        // La restauration fait partie de l'attaque simulée : l'ODB doit être sain.
        assert.equal(gitRaw("fsck", "--strict", "--full", "--no-dangling", "--no-reflogs").status, 0);
      } else if (name === "deploy-attributes-race") {
        armed = true;
        assert.throws(
          () => deploy.freezePatchForApproval(freezeInput),
          /Le commit figé diffère du patch validé avant commit/,
        );
        assert.equal(readFileSync(attributesPath, "utf8"), "change.txt -diff\n");
        assert.equal(git("rev-parse", "HEAD"), baseSha);
        assert.equal(git("diff", "--cached", "--name-only"), "");
      } else {
        const frozen = deploy.freezePatchForApproval(freezeInput);
        const receipt = {
          baseSha: frozen.baseSha,
          commitSha: frozen.commitSha,
          treeSha: frozen.treeSha,
          diffSha256: frozen.diffSha256,
          diffBytes: frozen.diffBytes,
        };
        // Relecture honnête : les trois opérandes de la garde d'octets sont
        // évalués et faux.
        const replayed = deploy.readFrozenPatch(root, branch, receipt);
        assert.equal(replayed.diff, frozen.diff);
        assert.equal(injections, 0);
        writeFileSync(attributesPath, "change.txt -diff\n", { mode: 0o600 });
        armed = true;
        assert.throws(
          () => deploy.readFrozenPatch(root, branch, receipt),
          /Le worktree a changé après l'approbation : octets hors reçu/,
        );
        assert.equal(realFs.existsSync(attributesPath), false);
        assert.equal(git("rev-parse", "HEAD"), baseSha);
        assert.equal(git("diff", "--cached", "--name-only"), "");
      }
    } else if (name.startsWith("sealed-")) {
      const repo = join(root, "repo");
      const artifacts = join(root, "sandbox-results");
      const clone = join(root, "clone");
      mkdirSync(repo, { mode: 0o700 });
      const gitAt = (cwd: string, ...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", args, {
          cwd,
          encoding: null,
          timeout: 30_000,
          env: {
            PATH: "/usr/bin:/bin",
            HOME: join(root, ".test-home"),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${Buffer.from(result.stderr ?? "").toString("utf8")}`);
        return Buffer.from(result.stdout ?? "");
      };
      gitAt(repo, "init", "-q", "-b", "main");
      gitAt(repo, "config", "user.name", "Boby Test");
      gitAt(repo, "config", "user.email", "boby-test@invalid");
      gitAt(repo, "config", "core.ignoreCase", "false");
      gitAt(repo, "config", "core.fileMode", "true");
      writeFileSync(join(repo, "tracked.txt"), "before\n", { mode: 0o600 });
      writeFileSync(join(repo, "remove.txt"), "remove me\n", { mode: 0o600 });
      symlinkSync("tracked.txt", join(repo, "stable-link"));
      gitAt(repo, "add", "-A");
      gitAt(repo, "commit", "-q", "-m", "base");
      const baseSha = gitAt(repo, "rev-parse", "HEAD").toString("utf8").trim();
      const trackedOid = gitAt(repo, "rev-parse", "HEAD:tracked.txt").toString("utf8").trim();
      const registeredWorktreeRoot = join(root, "managed-worktrees");
      const registeredWorktree = join(registeredWorktreeRoot, "registered-worktree");
      const usesRegisteredWorktree = name === "sealed-worktree-registry-corrupted" ||
        name === "sealed-symref-nonbinary";
      if (usesRegisteredWorktree) {
        mkdirSync(registeredWorktreeRoot, { mode: 0o700 });
        gitAt(repo, "worktree", "add", "-b", "coverage-registry", registeredWorktree, baseSha);
      }
      // Alias non enregistré IMBRIQUÉ sous le worktree géré : l'imbrication fixe
      // l'ordre du scan (markers = [worktree, alias]), condition de la fenêtre
      // entre l'instantané des marqueurs et le rescan de captureGitIdentity.
      const aliasMarkerDir = join(registeredWorktree, "sub", "alias");
      const aliasMarker = join(aliasMarkerDir, ".git");
      if (name === "sealed-managed-alias-window") {
        mkdirSync(registeredWorktreeRoot, { mode: 0o700 });
        gitAt(repo, "worktree", "add", "-b", "coverage-alias", registeredWorktree, baseSha);
        const gitDirOfWorktree = readFileSync(join(registeredWorktree, ".git"), "utf8")
          .replace(/^gitdir: /, "").trim();
        mkdirSync(aliasMarkerDir, { recursive: true, mode: 0o700 });
        writeFileSync(aliasMarker, `gitdir: ${gitDirOfWorktree}\n`, { mode: 0o600 });
      }
      const boundaryWorktree = usesRegisteredWorktree ? registeredWorktree : repo;

      const guardOnlyScenarios = new Set([
        "sealed-exclude-path-corrupted",
        "sealed-check-attr-arity-corrupted",
        "sealed-check-attr-empty-corrupted",
        "sealed-worktree-registry-corrupted",
        "sealed-symref-nonbinary",
        "sealed-head-tree-corrupted",
        "sealed-head-tree-oid-width",
        "sealed-object-format-corrupted",
        "sealed-object-fanout-race",
        "sealed-object-subdir-race",
        "sealed-metadata-root-race",
        "sealed-common-alias-race",
        "sealed-metadata-child-race",
        "sealed-git-dir-race",
        "sealed-archive-empty-race",
        "sealed-archive-large-race",
        "sealed-artifact-root-race",
        "sealed-artifact-mode-race",
      ]);
      const realpathCalls = new Map<string, number>();
      const raceTarget = (suffix: string) => join(root, `race-${suffix}`);
      let finalApplyCompleted = false;
      const identityAlternate = join(root, "identity-alternate");
      const identityOriginal = join(root, "identity-original");

      const fsOverrides: Record<string, unknown> = {
        realpathSync(path: realFs.PathLike, options?: unknown) {
          const textPath = String(path);
          const calls = (realpathCalls.get(textPath) ?? 0) + 1;
          realpathCalls.set(textPath, calls);

          const swapDirectory = (target: string, replacement: string) => {
            realFs.renameSync(target, replacement);
            realFs.symlinkSync(replacement, target);
            injections += 1;
            return realFs.realpathSync(target, options as never);
          };

          if (name === "sealed-identity-race" && finalApplyCompleted &&
              textPath === repo && injections === 0) {
            realFs.renameSync(repo, identityOriginal);
            realFs.symlinkSync(identityAlternate, repo);
            const resolved = realFs.realpathSync(repo, options as never);
            realFs.rmSync(repo);
            realFs.renameSync(identityOriginal, repo);
            injections += 1;
            return resolved;
          }

          if (name === "sealed-object-fanout-race" &&
              /\/\.git\/objects\/[0-9a-f]{2}$/.test(textPath) && injections === 0) {
            return swapDirectory(textPath, raceTarget("object-fanout"));
          }
          if (name === "sealed-object-subdir-race" &&
              textPath.endsWith("/.git/objects/info") && calls === 2 && injections === 0) {
            return swapDirectory(textPath, raceTarget("objects-info"));
          }
          if (name === "sealed-metadata-root-race" &&
              textPath === join(repo, ".git") && calls === 4 && injections === 0) {
            return swapDirectory(textPath, raceTarget("git-root"));
          }
          if (name === "sealed-common-alias-race" &&
              textPath === join(repo, ".git") && calls === 3 && injections === 0) {
            return swapDirectory(textPath, raceTarget("git-common-alias"));
          }
          if (name === "sealed-metadata-child-race" &&
              textPath === join(repo, ".git", "refs") && injections === 0) {
            return swapDirectory(textPath, raceTarget("git-refs"));
          }
          if (name === "sealed-managed-root-race" &&
              textPath === join(root, "managed", "nested") && injections === 0) {
            return swapDirectory(textPath, raceTarget("managed-child"));
          }
          return realFs.realpathSync(path, options as never);
        },
        lstatSync(path: realFs.PathLike, options?: unknown) {
          const textPath = String(path);
          if ((name === "sealed-archive-empty-race" || name === "sealed-archive-large-race") &&
              textPath.endsWith("/source.tar") && injections === 0) {
            realFs.truncateSync(textPath, name === "sealed-archive-empty-race" ? 0 : 129 * 1024 * 1024);
            injections += 1;
          }
          const info = realFs.lstatSync(path, options as never);
          const gitDir = join(repo, ".git");
          const calls = (realpathCalls.get(`lstat:${textPath}`) ?? 0) + 1;
          realpathCalls.set(`lstat:${textPath}`, calls);
          if (name === "sealed-git-dir-race" && textPath === gitDir && calls === 2 && injections === 0) {
            realFs.renameSync(gitDir, raceTarget("git-dir"));
            realFs.symlinkSync(raceTarget("git-dir"), gitDir);
            injections += 1;
          }
          return info;
        },
        mkdirSync(path: realFs.PathLike, options?: realFs.MakeDirectoryOptions & { recursive?: false }) {
          const result = realFs.mkdirSync(path, options as never);
          if (name === "sealed-artifact-root-race" && String(path) === artifacts && injections === 0) {
            realFs.renameSync(artifacts, raceTarget("artifact-root"));
            realFs.symlinkSync(raceTarget("artifact-root"), artifacts);
            injections += 1;
          }
          return result;
        },
        chmodSync(path: realFs.PathLike, mode: realFs.Mode) {
          const result = realFs.chmodSync(path, mode);
          if (name === "sealed-artifact-mode-race" && String(path) === artifacts && injections === 0) {
            realFs.chmodSync(path, 0o777);
            injections += 1;
          }
          return result;
        },
        readFileSync(path: realFs.PathOrFileDescriptor, options?: unknown) {
          return realFs.readFileSync(path, options as never);
        },
      };
      const childProcessOverrides: Record<string, unknown> = {
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const result = realChildProcess.spawnSync(command, args, options as never);
          const isSuccessfulRepoGit = String(command) === "/usr/bin/git" &&
            options.cwd === boundaryWorktree &&
            result.status === 0 && injections === 0;
          const commandEnv = (options.env ?? {}) as Record<string, string | undefined>;
          const endsWithArgs = (expected: readonly string[]) =>
            args.slice(-expected.length).join("\0") === expected.join("\0");
          const replaceStdout = (stdout: Buffer) => {
            injections += 1;
            return { ...result, stdout };
          };
          if (isSuccessfulRepoGit && name === "sealed-exclude-path-corrupted" &&
              endsWithArgs([
                "rev-parse", "--path-format=absolute", "--git-path", "info/exclude",
              ])) {
            return replaceStdout(Buffer.from(`${join(root, "outside-exclude")}\n`, "utf8"));
          }
          if (isSuccessfulRepoGit && name === "sealed-check-attr-arity-corrupted" &&
              args.includes("check-attr")) {
            return replaceStdout(Buffer.from("tracked.txt\0filter\0", "utf8"));
          }
          if (isSuccessfulRepoGit && name === "sealed-check-attr-empty-corrupted" &&
              args.includes("check-attr")) {
            return replaceStdout(Buffer.from("tracked.txt\0\0set\0", "utf8"));
          }
          if (isSuccessfulRepoGit && name === "sealed-worktree-registry-corrupted" &&
              endsWithArgs(["worktree", "list", "--porcelain", "-z"])) {
            return replaceStdout(Buffer.from(
              `worktree ${boundaryWorktree}\0worktree ${boundaryWorktree}\0\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-head-tree-corrupted" &&
              args.includes("ls-tree") && args.includes("--long")) {
            return replaceStdout(Buffer.from(
              `100644 blob ${baseSha} 7 tracked.txt\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-head-tree-oid-width" &&
              args.includes("ls-tree") && args.includes("--long")) {
            // Bande morte 41..63 : acceptée par la garde d'arbre HEAD
            // (/^[0-9a-f]{40,64}$/) mais refusée par readVerifiedGitBlob, qui
            // n'admet que 40 (sha1) ou 64 (sha256). Le mode 120000 force
            // l'appel dès le parsing, donc une seule injection suffit.
            return replaceStdout(Buffer.from(
              `120000 blob ${"a".repeat(48)} 5\ttracked.txt\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-symref-nonbinary" &&
              endsWithArgs(["symbolic-ref", "-q", "HEAD"])) {
            // Contrat interne violé : status 0 mais stdout non binaire.
            injections += 1;
            return { ...result, stdout: Buffer.from(result.stdout ?? "").toString("utf8") };
          }
          if (name === "sealed-managed-alias-window" && injections === 0 &&
              String(command) === "/usr/bin/git" && options.cwd === registeredWorktree &&
              result.status === 0 &&
              endsWithArgs(["config", "--local", "--null", "--name-only", "--list"])) {
            // Fenêtre réelle : le marqueur alias existait pendant le scan de la
            // ligne 717 et disparaît avant le rescan de captureGitIdentity.
            realFs.rmSync(aliasMarker, { force: true });
            injections += 1;
          }
          if (isSuccessfulRepoGit && name === "sealed-quarantine-path-self" &&
              endsWithArgs(["ls-files", "-s", "-z"]) && Boolean(commandEnv.GIT_INDEX_FILE)) {
            // `.` traverse check-attr, cat-file et readVerifiedGitBlob, mais
            // resolve(canonical, ".") === canonical : le seul rempart est la
            // garde du résultat physique.
            return replaceStdout(Buffer.from(
              `100644 ${trackedOid} 0\t.\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-object-format-corrupted" &&
              endsWithArgs(["rev-parse", "--show-object-format"])) {
            return replaceStdout(Buffer.from("sha512\n", "utf8"));
          }
          if (isSuccessfulRepoGit && name === "sealed-numstat-path-fallback" &&
              endsWithArgs(["apply", "--numstat", "-z", "--binary", "-"])) {
            return replaceStdout(Buffer.from("tracked.txt\0", "utf8"));
          }
          if (isSuccessfulRepoGit && name === "sealed-index-mode-corrupted" &&
              endsWithArgs(["ls-files", "-s", "-z"]) && !commandEnv.GIT_INDEX_FILE) {
            return replaceStdout(Buffer.from(
              `999999 ${baseSha} 0\ttracked.txt\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-quarantine-record-corrupted" &&
              endsWithArgs(["ls-files", "-s", "-z"]) && Boolean(commandEnv.GIT_INDEX_FILE)) {
            return replaceStdout(Buffer.from(
              `100644 ${baseSha} 0 tracked.txt\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-quarantine-mode-corrupted" &&
              endsWithArgs(["ls-files", "-s", "-z"]) && Boolean(commandEnv.GIT_INDEX_FILE)) {
            return replaceStdout(Buffer.from(
              `999999 ${baseSha} 0\ttracked.txt\0`,
              "utf8",
            ));
          }
          if (isSuccessfulRepoGit && name === "sealed-quarantine-oid-corrupted" &&
              endsWithArgs(["ls-files", "-s", "-z"]) && Boolean(commandEnv.GIT_INDEX_FILE)) {
            return replaceStdout(Buffer.from(
              `100644 ${"z".repeat(40)} 0\ttracked.txt\0`,
              "utf8",
            ));
          }
          const finalApply = String(command) === "/usr/bin/git" && options.cwd === repo &&
            result.status === 0 && args.includes("apply") && args.includes("--binary") &&
            !args.includes("--cached") && !args.includes("--check") && !args.includes("--numstat");
          if (finalApply && !finalApplyCompleted) {
            finalApplyCompleted = true;
          }
          return result;
        },
      };

      if (name === "sealed-managed-root-race") {
        const managed = join(root, "managed");
        const child = join(managed, "nested");
        mkdirSync(child, { recursive: true, mode: 0o700 });
        const managedSealed = await loadSealedModule(fsOverrides, childProcessOverrides);
        assert.throws(
          () => managedSealed.assertManagedWorktreeRootIntegrity(managed),
          /répertoire worktree imbriqué redirigé/,
        );
      } else if (name === "sealed-managed-alias-window") {
        const aliasSealed = await loadSealedModule(fsOverrides, childProcessOverrides);
        assert.throws(
          () => aliasSealed.assertManagedWorktreeRootIntegrity(registeredWorktreeRoot),
          /git-dir partagé ou aliasé entre worktrees/,
        );
        // Discriminant vs la garde d'alias de captureGitIdentity (même message) :
        // le marqueur a disparu avant son rescan, donc seul l'instantané des
        // marqueurs pouvait encore voir le doublon.
        assert.equal(realFs.existsSync(aliasMarker), false);
      } else if (guardOnlyScenarios.has(name)) {
        const expected = new Map<string, RegExp>([
          ["sealed-exclude-path-corrupted", /exclude Git privé hors common-dir/],
          ["sealed-check-attr-arity-corrupted", /réponse Git check-attr invalide/],
          ["sealed-check-attr-empty-corrupted", /réponse Git check-attr invalide/],
          ["sealed-worktree-registry-corrupted", /registre worktrees mal formé/],
          ["sealed-symref-nonbinary", /sortie Git non binaire/],
          ["sealed-head-tree-corrupted", /arbre HEAD contient une entrée non supportée/],
          ["sealed-head-tree-oid-width", /identité blob Git invalide/],
          ["sealed-object-format-corrupted", /format d'objet Git non supporté/],
          ["sealed-object-fanout-race", /fanout object store Git redirigé/],
          ["sealed-object-subdir-race", /répertoire object store Git redirigé/],
          ["sealed-metadata-root-race", /racine métadonnées Git redirigée/],
          ["sealed-common-alias-race", /git-dir\/common-dir aliasés/],
          ["sealed-metadata-child-race", /répertoire Git redirigé/],
          ["sealed-git-dir-race", /git-dir\/common-dir non fiables/],
          ["sealed-archive-empty-race", /archive source invalide ou trop volumineuse/],
          ["sealed-archive-large-race", /archive source invalide ou trop volumineuse/],
          ["sealed-artifact-root-race", /racine artefacts non canonique/],
          ["sealed-artifact-mode-race", /permissions racine artefacts non privées/],
        ]).get(name)!;
        const sealed = await loadSealedModule(fsOverrides, childProcessOverrides);
        if (name.startsWith("sealed-archive-") || name.startsWith("sealed-artifact-") ||
            name.startsWith("sealed-check-attr-") || name.startsWith("sealed-head-tree-") ||
            name === "sealed-object-format-corrupted") {
          assert.throws(() => sealed.prepareSealedWorkspace(boundaryWorktree, artifacts), expected);
        } else {
          assert.throws(
            () => sealed.assertTrustedHostGitMutationBoundary(
              boundaryWorktree,
              usesRegisteredWorktree ? registeredWorktreeRoot : undefined,
            ),
            expected,
          );
        }
      } else {
      if (name === "sealed-identity-race") {
        gitAt(root, "clone", "-q", "--no-hardlinks", repo, identityAlternate);
      }
      gitAt(root, "clone", "-q", "--no-hardlinks", repo, clone);
      if (name === "sealed-deletion-recreated") {
        rmSync(join(clone, "remove.txt"));
      } else {
        writeFileSync(join(clone, "tracked.txt"), "after\n", { mode: 0o600 });
      }
      gitAt(clone, "add", "-A");
      const patch = gitAt(clone, "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD");
      rmSync(clone, { recursive: true, force: true });

      let indexReads = 0;
      const indexPath = join(repo, ".git", "index");
      const importedSealed = await loadSealedModule({
        ...fsOverrides,
        readFileSync(path: realFs.PathOrFileDescriptor, options?: unknown) {
          if (String(path) === indexPath) indexReads += 1;
          if (String(path) === indexPath && indexReads === 2 && injections === 0) {
            if (name === "sealed-index-race") {
              const mutation = realChildProcess.spawnSync(
                "/usr/bin/git",
                ["-C", repo, "add", "--", "tracked.txt"],
                { encoding: "utf8", env: { ...process.env } },
              );
              assert.equal(mutation.status, 0, mutation.stderr);
            } else if (name === "sealed-symlink-replaced") {
              realFs.rmSync(join(repo, "stable-link"));
              realFs.writeFileSync(join(repo, "stable-link"), "tracked.txt", { mode: 0o600 });
            } else if (name === "sealed-size-changed") {
              realFs.appendFileSync(join(repo, "tracked.txt"), "extra\n");
            } else if (name === "sealed-mode-changed") {
              realFs.chmodSync(join(repo, "tracked.txt"), 0o700);
            } else if (name === "sealed-content-changed") {
              realFs.writeFileSync(join(repo, "tracked.txt"), "other\n", { mode: 0o600 });
            } else if (name === "sealed-deletion-recreated") {
              realFs.writeFileSync(join(repo, "remove.txt"), "raced back\n", { mode: 0o600 });
            } else {
              assert.fail(`faute sealed inconnue: ${name}`);
            }
            injections += 1;
          }
          return (fsOverrides.readFileSync as (
            path: realFs.PathOrFileDescriptor,
            options?: unknown,
          ) => unknown)(path, options);
        },
      }, childProcessOverrides);
      const artifact = importedSealed.prepareSealedWorkspace(repo, artifacts);
      try {
        writeFileSync(artifact.patchPath, patch);
        const resultEntries = name === "sealed-deletion-recreated"
          ? 2
          : name === "sealed-quarantine-path-self" ? 1 : 3;
        const resultBytes = name === "sealed-deletion-recreated"
          ? 18
          : name === "sealed-quarantine-path-self" ? 7 : 27;
        writeFileSync(artifact.manifestPath, JSON.stringify({
          version: 2,
          base_sha: artifact.baseSha,
          patch_sha256: createHash("sha256").update(patch).digest("hex"),
          patch_bytes: patch.length,
          agent_exit: 0,
          result_entries: resultEntries,
          result_bytes: resultBytes,
        }) + "\n", { mode: 0o600 });
        const preflightExpected = new Map<string, RegExp>([
          ["sealed-index-mode-corrupted", /mode index Git invalide/],
          ["sealed-quarantine-record-corrupted", /index résultant invalide/],
          ["sealed-quarantine-mode-corrupted", /index résultant invalide/],
          ["sealed-quarantine-oid-corrupted", /index résultant invalide/],
        ]).get(name);
        if (preflightExpected) {
          assert.throws(
            () => importedSealed.importSealedWorkspace(artifact, repo, 0),
            preflightExpected,
          );
          assert.equal(gitAt(repo, "status", "--porcelain=v1").toString("utf8").trim(), "");
        } else if (name === "sealed-numstat-path-fallback") {
          const imported = importedSealed.importSealedWorkspace(artifact, repo, 0);
          assert.equal(imported.changed, true);
          assert.equal(readFileSync(join(repo, "tracked.txt"), "utf8"), "after\n");
          assert.equal(gitAt(repo, "diff", "--name-only").toString("utf8").trim(), "tracked.txt");
        } else {
          let captured: unknown;
          assert.throws(
            () => importedSealed.importSealedWorkspace(artifact, repo, 0),
            (error: unknown) => {
              captured = error;
              return error instanceof importedSealed.SealedWorkspaceImportError && error.rollbackProven === true;
            },
          );
          assert.ok(captured instanceof importedSealed.SealedWorkspaceImportError);
          const expectedMessage = new Map([
            ["sealed-index-race", /index Git réel modifié/],
            ["sealed-symlink-replaced", /symlink résultat différent/],
            ["sealed-size-changed", /fichier résultat physique différent/],
            ["sealed-mode-changed", /mode résultat physique différent/],
            ["sealed-content-changed", /contenu résultat physique différent/],
            ["sealed-deletion-recreated", /suppression résultat non appliquée/],
            ["sealed-identity-race", /identité Git modifiée/],
            ["sealed-quarantine-path-self", /résultat physique hors worktree/],
          ]).get(name)!;
          assert.match(captured.message, expectedMessage);
          assert.equal(gitAt(repo, "rev-parse", "HEAD").toString("utf8").trim(), baseSha);
          assert.equal(gitAt(repo, "status", "--porcelain=v1").toString("utf8").trim(), "");
          assert.equal(readFileSync(join(repo, "tracked.txt"), "utf8"), "before\n");
          assert.equal(readFileSync(join(repo, "remove.txt"), "utf8"), "remove me\n");
          assert.equal(realFs.lstatSync(join(repo, "stable-link")).isSymbolicLink(), true);
          assert.equal(
            indexReads,
            name === "sealed-identity-race" ? 1 : 2,
            "l'index réel doit être lu jusqu'à la postcondition visée",
          );
        }
      } finally {
        artifact.cleanup();
      }
      }
    } else if (name === "worktree-pointer-empty-race" ||
        name === "worktree-pointer-oversized-race" ||
        name === "worktree-pointer-malformed-race") {
      const repo = join(root, "repo");
      const managed = join(root, "worktrees");
      const jobId = name.replace("worktree-pointer-", "pointer-").replace("-race", "");
      const target = join(managed, jobId);
      const dotGit = join(target, ".git");
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(managed, { mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", repo, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(repo, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");

      let armed = false;
      const forged = name === "worktree-pointer-empty-race"
        ? ""
        : name === "worktree-pointer-oversized-race"
          ? "x".repeat(4_097)
          : "ceci n'est pas un pointeur gitdir\n";
      const worktrees = await loadWorktreeModule({}, {
        existsSync(path: realFs.PathLike) {
          const exists = realFs.existsSync(path);
          if (armed && exists && String(path) === target && injections === 0) {
            realFs.writeFileSync(dotGit, forged, { mode: 0o600 });
            injections += 1;
          }
          return exists;
        },
      });
      const opts = { repoRoot: repo, worktreeRoot: managed, baseBranch: "main" };
      const created = worktrees.createJobWorktree(jobId, opts);
      const pointer = realFs.readFileSync(dotGit);
      armed = true;
      try {
        assert.throws(
          () => worktrees.createJobWorktree(jobId, opts),
          /Pointeur \.git worktree (non fiable|invalide)/,
        );
        assert.equal(realFs.readFileSync(dotGit, "utf8"), forged);
      } finally {
        realFs.writeFileSync(dotGit, pointer);
        worktrees.teardownJobWorktree(created.jobId, opts);
      }
    } else if (name === "worktree-canonical-path-race" ||
        name === "worktree-top-level-race" ||
        name === "worktree-gitdir-alias-race" ||
        name === "worktree-gitdir-nested-race" ||
        name === "worktree-root-rename-race") {
      const repo = join(root, "repo");
      const managed = join(root, "worktrees");
      const jobId = name.replace("worktree-", "identity-").replace("-race", "");
      const target = join(managed, jobId);
      const movedTarget = join(root, `${jobId}-moved`);
      const movedManaged = join(root, "worktrees-moved");
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(managed, { mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", repo, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(repo, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");

      let armed = false;
      let postScan = false;
      let adminPath = "";
      let movedAdmin = "";
      let nestedAdmin = "";
      let pointer = Buffer.alloc(0);
      let commondir = Buffer.alloc(0);
      const moveTargetToAlias = () => {
        realFs.renameSync(target, movedTarget);
        realFs.symlinkSync(movedTarget, target, "dir");
      };
      const childProcessOverrides = {
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const shouldMove = name === "worktree-top-level-race" && armed && postScan &&
            injections === 0 && String(command) === "/usr/bin/git" &&
            args.includes("-C") && args.includes(target) && args.includes("--show-toplevel");
          if (shouldMove) {
            moveTargetToAlias();
            injections += 1;
          }
          return realChildProcess.spawnSync(command, args, options as never);
        },
      };
      const fsOverrides = {
        existsSync(path: realFs.PathLike) {
          const exists = realFs.existsSync(path);
          if (armed && exists && String(path) === target) {
            postScan = true;
            if (name === "worktree-gitdir-nested-race" && injections === 0) {
              const container = join(repo, ".git", "worktrees", "nested-container");
              nestedAdmin = join(container, jobId);
              realFs.mkdirSync(container, { mode: 0o700 });
              realFs.renameSync(adminPath, nestedAdmin);
              realFs.writeFileSync(join(nestedAdmin, "commondir"), "../../..\n");
              realFs.writeFileSync(join(target, ".git"), `gitdir: ${nestedAdmin}\n`, { mode: 0o600 });
              injections += 1;
            }
          }
          return exists;
        },
        realpathSync(path: realFs.PathLike) {
          const resolved = realFs.realpathSync(path);
          const textPath = String(path);
          if (armed && postScan && injections === 0 &&
              name === "worktree-canonical-path-race" && textPath === target) {
            moveTargetToAlias();
            injections += 1;
            return realFs.realpathSync(path);
          }
          if (armed && postScan && injections === 0 &&
              name === "worktree-gitdir-alias-race" && textPath === adminPath) {
            movedAdmin = `${adminPath}-moved`;
            realFs.renameSync(adminPath, movedAdmin);
            realFs.symlinkSync(movedAdmin, adminPath, "dir");
            injections += 1;
          }
          if (armed && injections === 0 && name === "worktree-root-rename-race" && textPath === target) {
            realFs.renameSync(managed, movedManaged);
            injections += 1;
          }
          return resolved;
        },
      };
      const worktrees = await loadWorktreeModule(childProcessOverrides, fsOverrides);
      const opts = { repoRoot: repo, worktreeRoot: managed, baseBranch: "main" };
      const created = worktrees.createJobWorktree(jobId, opts);
      pointer = realFs.readFileSync(join(target, ".git"));
      adminPath = realFs.realpathSync(git("-C", target, "rev-parse", "--absolute-git-dir"));
      commondir = realFs.readFileSync(join(adminPath, "commondir"));
      armed = true;
      try {
        if (name === "worktree-root-rename-race") {
          assert.throws(() => worktrees.listJobWorktrees(opts), /a échoué|failed/i);
        } else {
          const expected = new Map<string, RegExp>([
            ["worktree-canonical-path-race", /Worktree existant hors racine canonique/],
            ["worktree-top-level-race", /Top-level Git inattendu/],
            ["worktree-gitdir-alias-race", /Pointeur \.git incohérent/],
            ["worktree-gitdir-nested-race", /git-dir worktree hors dépôt attendu/],
          ]).get(name)!;
          assert.throws(() => worktrees.createJobWorktree(jobId, opts), expected);
        }
      } finally {
        if (realFs.existsSync(movedManaged)) {
          realFs.renameSync(movedManaged, managed);
        }
        if (realFs.lstatSync(target).isSymbolicLink()) {
          realFs.rmSync(target);
          realFs.renameSync(movedTarget, target);
        }
        if (movedAdmin && realFs.existsSync(movedAdmin)) {
          realFs.rmSync(adminPath);
          realFs.renameSync(movedAdmin, adminPath);
        }
        if (nestedAdmin && realFs.existsSync(nestedAdmin)) {
          realFs.writeFileSync(join(nestedAdmin, "commondir"), commondir);
          realFs.renameSync(nestedAdmin, adminPath);
          realFs.rmSync(join(repo, ".git", "worktrees", "nested-container"), { recursive: true, force: true });
          realFs.writeFileSync(join(target, ".git"), pointer);
        }
        worktrees.teardownJobWorktree(created.jobId, opts);
      }
    } else if (name === "worktree-create-ref-race" || name === "worktree-teardown-ref-race") {
      const repo = join(root, "repo");
      const managed = join(root, "worktrees");
      const jobId = name === "worktree-create-ref-race" ? "create-race" : "teardown-race";
      const branch = `feat/job-${jobId}`;
      const target = join(managed, jobId);
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(managed, { mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", repo, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(repo, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");
      if (name === "worktree-create-ref-race") {
        git("worktree", "add", "--detach", target, "main");
        rmSync(target, { recursive: true, force: true });
      }

      const worktrees = await loadWorktreeModule({
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const result = realChildProcess.spawnSync(command, args, options as never);
          const isWorktreeAddFailure = name === "worktree-create-ref-race" &&
            String(command) === "/usr/bin/git" && result.status !== 0 &&
            args.includes("worktree") && args.includes("add") && args.includes(target);
          const isWorktreeRemoveSuccess = name === "worktree-teardown-ref-race" &&
            String(command) === "/usr/bin/git" && result.status === 0 &&
            args.includes("worktree") && args.includes("remove") && args.includes(target);
          if ((isWorktreeAddFailure || isWorktreeRemoveSuccess) && injections === 0) {
            const raced = realChildProcess.spawnSync(
              "/usr/bin/git",
              ["-C", repo, "branch", branch, "main"],
              { encoding: "utf8", env: { ...process.env } },
            );
            assert.equal(raced.status, 0, raced.stderr);
            injections += 1;
          }
          return result;
        },
      });
      const opts = { repoRoot: repo, worktreeRoot: managed, baseBranch: "main" };
      if (name === "worktree-create-ref-race") {
        assert.throws(
          () => worktrees.createJobWorktree(jobId, opts),
          /Compensation worktree non prouvée : ref logique créée après échec du worktree détaché/,
        );
      } else {
        const created = worktrees.createJobWorktree(jobId, opts);
        assert.equal(created.path, target);
        assert.throws(
          () => worktrees.teardownJobWorktree(jobId, opts),
          /Ref locale inattendue après teardown détaché/,
        );
      }
      assert.equal(realFs.existsSync(target), false);
      assert.equal(git("rev-parse", "--verify", `refs/heads/${branch}`), git("rev-parse", "main"));
      git("branch", "-D", branch);
    } else if (name === "worktree-head-broken-race") {
      // Fenêtre entre la preuve de détachement (`symbolic-ref -q HEAD`) et la
      // relecture du SHA (`rev-parse HEAD`) : un HEAD administratif à queue
      // parasite reste accepté par validate_headref (le dépôt demeure valide)
      // mais devient irrésoluble comme révision ; `rev-parse HEAD` bascule alors
      // en interprétation CHEMIN grâce à un fichier non suivi nommé HEAD et
      // sort en 0 avec une valeur non hexadécimale.
      const repo = join(root, "repo");
      const managed = join(root, "worktrees");
      const jobId = "head-broken";
      const target = join(managed, jobId);
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(managed, { mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", repo, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(repo, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");

      let armed = false;
      let adminHead = "";
      const brokenHead = `${"0".repeat(40)}X\n`;
      const worktrees = await loadWorktreeModule({
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const result = realChildProcess.spawnSync(command, args, options as never);
          if (armed && injections === 0 && String(command) === "/usr/bin/git" &&
              args.includes("-C") && args.includes(target) && args.includes("symbolic-ref")) {
            realFs.writeFileSync(adminHead, brokenHead);
            injections += 1;
          }
          return result;
        },
      });
      const opts = { repoRoot: repo, worktreeRoot: managed, baseBranch: "main" };
      const created = worktrees.createJobWorktree(jobId, opts);
      adminHead = join(realFs.realpathSync(git("-C", target, "rev-parse", "--absolute-git-dir")), "HEAD");
      const savedHead = realFs.readFileSync(adminHead);
      // Fichier ordinaire nommé HEAD : indispensable pour que la
      // désambiguïsation rev/chemin de `rev-parse` sorte en 0.
      writeFileSync(join(target, "HEAD"), "pas un sha\n", { mode: 0o600 });
      armed = true;
      try {
        assert.throws(
          () => worktrees.createJobWorktree(jobId, opts),
          new RegExp(`SHA worktree incohérent pour ${jobId}`),
        );
        assert.equal(realFs.readFileSync(adminHead, "utf8"), brokenHead);
      } finally {
        armed = false;
        realFs.writeFileSync(adminHead, savedHead);
        rmSync(join(target, "HEAD"), { force: true });
        worktrees.teardownJobWorktree(created.jobId, opts);
      }
    } else if (name === "pipeline-base-sha-head-path-race") {
      // Même fenêtre, mais vue du pipeline : `createJobWorktree` relance un
      // `rev-parse HEAD` SÉPARÉ pour construire sa valeur de retour. Aucune des
      // gardes intermédiaires ne revalide que HEAD résout encore vers un OID,
      // donc `baseSha` remonte à "HEAD" et la garde de ROUTED doit refuser d'en
      // faire la base immuable du job.
      const repo = join(root, "repo");
      const managed = join(root, "worktrees");
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(managed, { mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", repo, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(repo, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");

      process.env.BOBY_DB_PATH = join(root, "jobs.sqlite");
      process.env.BOBY_REPO_ROOT = repo;
      process.env.BOBY_WORKTREE_DIR = managed;
      process.env.NODE_ENV = "test";

      let armed = false;
      let target = "";
      let adminHead = "";
      const worktrees = await loadWorktreeModule({
        spawnSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          const isHeadRevParse = String(command) === "/usr/bin/git" &&
            args.includes("-C") && args.includes(target) &&
            args.includes("rev-parse") && args.at(-1) === "HEAD";
          const result = realChildProcess.spawnSync(command, args, options as never);
          if (armed && injections === 0 && isHeadRevParse) {
            realFs.writeFileSync(adminHead, "ref: refs/heads/orphan-tmp\n");
            injections += 1;
          }
          return result;
        },
      });
      const { db } = await import("../../src/server/db.ts");
      const { createJob, getJob, appendRunEvent, listJobEvents } =
        await import("../../src/server/jobs/store.ts");
      const { createPipeline } = await import("../../src/server/jobs/pipeline.ts");
      try {
        const { job } = createJob({ intent: "base sha race" });
        for (const state of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED"]) {
          appendRunEvent(job.id, state, {});
        }
        // Worktree créé HORS pipeline : aucun event WORKTREE_READY antérieur,
        // donc extractJobBaseSha renverra null et `wt.baseSha` sera décisif.
        const wt = worktrees.createJobWorktree(job.id);
        target = wt.path;
        adminHead = join(realFs.realpathSync(git("-C", target, "rev-parse", "--absolute-git-dir")), "HEAD");
        writeFileSync(join(target, "HEAD"), "notes\n", { mode: 0o600 });
        armed = true;

        const errors: Array<{ state: string; message: string }> = [];
        const pipeline = createPipeline({
          pollMs: 5,
          teardownOnTerminal: false,
          onError: (err: unknown, ctx: { state: string }) => errors.push({
            state: ctx.state,
            message: err instanceof Error ? err.message : String(err),
          }),
        });
        pipeline.start();
        const deadline = Date.now() + 20_000;
        while (errors.length === 0 && Date.now() < deadline) {
          await new Promise((resolveWait) => setTimeout(resolveWait, 5));
        }
        await pipeline.stop();
        armed = false;

        assert.equal(errors.length >= 1, true, "le tick ROUTED doit avoir signalé la faute");
        assert.equal(errors[0]!.state, "ROUTED");
        // Deux refus sont acceptables, et les deux prouvent la même chose :
        // aucune base immuable n'est persistée depuis un worktree corrompu.
        //   * « SHA de base … » : la garde de ROUTED voit `baseSha` valoir
        //     littéralement "HEAD" ;
        //   * « Worktree job non détaché » : depuis le 2026-08-20, la reprise
        //     exige un worktree PROPRE. Le HEAD orphelin injecté rend le
        //     worktree sale, la recréation est tentée, et la garde d'identité
        //     du teardown frappe la première — plus tôt et plus fort.
        assert.match(
          errors[0]!.message,
          /^(SHA de base du job absent ou invalide|Worktree job non détaché : .+)$/,
        );
        assert.equal(getJob(job.id)?.currentState, "ROUTED");
        assert.equal(
          listJobEvents(job.id).filter((event: { toState: string }) =>
            event.toState === "WORKTREE_READY").length,
          0,
          "aucune base immuable ne doit avoir été persistée",
        );
      } finally {
        armed = false;
        try { db.close(); } catch { /* ignore */ }
      }
    } else if (name === "git-sandbox-worktree-recreated") {
      const priorCwd = process.cwd();
      const priorAllowedRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
      const project = join(root, "project");
      mkdirSync(project, { mode: 0o700 });
      mkdirSync(join(root, "data", "sandboxes"), { recursive: true, mode: 0o700 });
      const git = (...args: string[]) => {
        const result = realChildProcess.spawnSync("/usr/bin/git", ["-C", project, ...args], {
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Boby Test",
            GIT_AUTHOR_EMAIL: "boby-test@invalid",
            GIT_COMMITTER_NAME: "Boby Test",
            GIT_COMMITTER_EMAIL: "boby-test@invalid",
          },
        });
        assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        return result.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Boby Test");
      git("config", "user.email", "boby-test@invalid");
      git("config", "core.ignoreCase", "false");
      git("config", "core.fileMode", "true");
      writeFileSync(join(project, "README.md"), "base\n", { mode: 0o600 });
      git("add", "README.md");
      git("commit", "-qm", "base");
      process.chdir(root);
      process.env.EXECUTOR_ALLOWED_ROOTS = project;
      let target = "";
      try {
        const sandbox = await loadGitSandboxModule({
          execFileSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
            const result = realChildProcess.execFileSync(command, args, options as never);
            if (String(command) === "/usr/bin/git" && target && injections === 0 &&
                args.includes("worktree") && args.includes("remove") && args.includes(target)) {
              realFs.mkdirSync(target, { mode: 0o700 });
              realFs.writeFileSync(join(target, "concurrent-residue"), "recreated after Git removal\n", { mode: 0o600 });
              injections += 1;
            }
            return result;
          },
        });
        const branch = sandbox.createSandboxWorktree(project, "coverage-cleanup-race");
        target = branch.worktreePath;
        const result = sandbox.cleanupSandboxWorktree(project, branch, branch.baseSha);
        assert.equal(result.cleaned, false);
        assert.match(result.error ?? "", /Worktree toujours présent après nettoyage/);
        assert.equal(readFileSync(join(target, "concurrent-residue"), "utf8"), "recreated after Git removal\n");
        realFs.rmSync(target, { recursive: true, force: true });
      } finally {
        process.chdir(priorCwd);
        if (priorAllowedRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
        else process.env.EXECUTOR_ALLOWED_ROOTS = priorAllowedRoots;
      }
    } else if (name === "diff-index-source-race") {
      const repo = join(root, "repo");
      const artifacts = join(root, "artifacts");
      const sourcePath = join(repo, "src/value.ts");
      const contextPath = join(artifacts, "context.json");
      const reportPath = join(artifacts, "coverage.json");
      const proofPath = join(artifacts, "proof.json");
      const stagedSource = "export function value() { return 2; }\n";
      const racedSource = "export function value() { return 3; }\n";
      mkdirSync(join(repo, "src"), { recursive: true, mode: 0o700 });
      mkdirSync(artifacts, { mode: 0o700 });
      const git = (args: readonly string[]) => realChildProcess.execFileSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Boby Test",
          GIT_AUTHOR_EMAIL: "boby-test@invalid",
          GIT_COMMITTER_NAME: "Boby Test",
          GIT_COMMITTER_EMAIL: "boby-test@invalid",
        },
      });
      git(["init", "-q", "-b", "main"]);
      git(["config", "user.name", "Boby Test"]);
      git(["config", "user.email", "boby-test@invalid"]);
      writeFileSync(sourcePath, "export function value() { return 1; }\n", { mode: 0o600 });
      git(["add", "src/value.ts"]);
      git(["commit", "-qm", "base"]);
      const base = String(git(["rev-parse", "HEAD"])).trim();
      writeFileSync(sourcePath, stagedSource, { mode: 0o600 });
      git(["add", "src/value.ts"]);

      let armed = false;
      let stagedShows = 0;
      const coverage = await loadDiffCoverageModule({
        execFileSync(command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) {
          if (armed && String(command) === "git" && args[0] === "show" && args[1] === ":src/value.ts") {
            stagedShows += 1;
            if (stagedShows === 2 && injections === 0) {
              writeFileSync(sourcePath, racedSource, { mode: 0o600 });
              git(["add", "src/value.ts"]);
              injections += 1;
            }
          }
          return realChildProcess.execFileSync(command, args, options as never);
        },
      });
      const context = coverage.prepareCoverageContext({ root: repo, base, target: "INDEX" });
      coverage.writeCoverageContext(contextPath, context);
      const instrumenter = coverage.createCanonicalJavaScriptInstrumenter(sourcePath);
      instrumenter.instrumentSync(stagedSource, sourcePath);
      const item = instrumenter.lastFileCoverage();
      for (const key of Object.keys(item.s)) item.s[key] = 1;
      for (const key of Object.keys(item.f)) item.f[key] = 1;
      for (const key of Object.keys(item.b)) item.b[key] = item.b[key].map(() => 1);
      writeFileSync(reportPath, `${JSON.stringify({ [sourcePath]: item }, null, 2)}\n`, { mode: 0o600 });
      coverage.sealIstanbulReportSources(repo, reportPath, context);
      writeFileSync(proofPath, `${JSON.stringify({
        version: 2,
        context_sha256: coverage.canonicalSha256(context),
        reports: {
          [reportPath]: { sha256: coverage.sha256(readFileSync(reportPath)), kind: "istanbul" },
        },
      }, null, 2)}\n`, { mode: 0o600 });

      armed = true;
      assert.throws(
        () => coverage.verifyDiffCoverage({
          root: repo,
          base,
          target: "INDEX",
          contextPath,
          proofPath,
          istanbulPaths: [reportPath],
          threshold: 99,
        }),
        (error: unknown) => error instanceof coverage.DiffCoverageError &&
          error.code === "STALE_CONTEXT" &&
          /source cible divergente: src\/value\.ts/.test(error.message),
      );
      assert.equal(stagedShows, 2);
      assert.equal(String(git(["show", ":src/value.ts"])), racedSource);
    } else if (name === "security-sensitive-residue") {
      const repo = join(root, "not-a-git-repository");
      const out = join(root, "proofs");
      mkdirSync(repo, { mode: 0o700 });
      mkdirSync(out, { mode: 0o700 });
      const runRoot = mkdtempSync(join(out, "run-"));
      mkdirSync(join(runRoot, "snapshot"), { mode: 0o700 });
      const security = await loadSecurityModule({
        rmSync(path: realFs.PathLike, options?: realFs.RmDirOptions) {
          const result = realFs.rmSync(path, options as never);
          const textPath = String(path);
          if (textPath.startsWith(`${out}/run-`) && textPath.endsWith("/snapshot") && injections === 0) {
            realFs.mkdirSync(textPath, { mode: 0o700 });
            realFs.writeFileSync(join(textPath, "raced"), "concurrent sensitive residue\n", { mode: 0o600 });
            injections += 1;
          }
          return result;
        },
      });
      let captured: unknown;
      assert.throws(
        () => security.reportSecurityGateFailure(
          runRoot,
          undefined,
          new security.SecurityGateError("échec Git injecté", "COMMAND_FAILED"),
        ),
        (error: unknown) => {
          captured = error;
          return error instanceof security.SecurityGateError &&
            error.code === "SENSITIVE_ARTIFACT_CLEANUP_FAILED";
        },
      );
      assert.ok(captured instanceof security.SecurityGateError);
      assert.equal(captured.details.original_code, "COMMAND_FAILED");
      assert.equal(readFileSync(join(captured.artifact_dir, "snapshot", "raced"), "utf8"),
        "concurrent sensitive residue\n");
    } else {
      assert.fail(`scénario inconnu: ${name}`);
    }
    assert.equal(injections, 1, "la faute synchronisée doit être injectée exactement une fois");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (scenario) {
  test(`frontière réelle avec faute synchronisée: ${scenario}`, async () => {
    await runChildScenario(scenario);
  });
} else {
  const runScenarios = (names: string[]) => {
    const file = fileURLToPath(import.meta.url);
    for (const name of names) {
      const child = spawnSync(process.execPath, [
        "--experimental-test-module-mocks",
        file,
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, [SCENARIO_ENV]: name },
      });
      assert.equal(
        child.status,
        0,
        `${name} a échoué\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
      );
    }
  };
  test("les postconditions web détectent quatre mutations externes réelles et déterministes", () => {
    runScenarios([
      "copy-destination-corruption",
      "copy-source-toctou",
      "extraneous-recreated",
      "dangling-link-recreated",
      "deploy-index-race",
      "deploy-commit-encoding-race",
      "deploy-commit-identity-swap",
      "deploy-attributes-race",
      "deploy-receipt-attributes-race",
      "sealed-exclude-path-corrupted",
      "sealed-check-attr-arity-corrupted",
      "sealed-check-attr-empty-corrupted",
      "sealed-worktree-registry-corrupted",
      "sealed-symref-nonbinary",
      "sealed-head-tree-corrupted",
      "sealed-head-tree-oid-width",
      "sealed-object-format-corrupted",
      "sealed-index-mode-corrupted",
      "sealed-managed-alias-window",
      "sealed-object-fanout-race",
      "sealed-object-subdir-race",
      "sealed-metadata-root-race",
      "sealed-common-alias-race",
      "sealed-metadata-child-race",
      "sealed-managed-root-race",
      "sealed-git-dir-race",
      "sealed-archive-empty-race",
      "sealed-archive-large-race",
      "sealed-artifact-root-race",
      "sealed-artifact-mode-race",
      "worktree-pointer-empty-race",
      "worktree-pointer-oversized-race",
      "worktree-pointer-malformed-race",
      "worktree-canonical-path-race",
      "worktree-top-level-race",
      "worktree-gitdir-alias-race",
      "worktree-gitdir-nested-race",
      "worktree-root-rename-race",
      "worktree-create-ref-race",
      "worktree-teardown-ref-race",
      "worktree-head-broken-race",
      "pipeline-base-sha-head-path-race",
      "git-sandbox-worktree-recreated",
      "diff-index-source-race",
      "security-sensitive-residue",
    ]);
  });
  // Le workspace scellé plafonne la taille des fichiers Git via /usr/bin/prlimit (util-linux, absent de macOS).
  test("les postconditions du workspace scellé détectent leurs mutations externes réelles", {
    skip: realFs.existsSync("/usr/bin/prlimit") ? false : "prlimit (util-linux) absent : plafond de taille fichier Git",
  }, () => {
    runScenarios([
      "sealed-index-race",
      "sealed-symlink-replaced",
      "sealed-size-changed",
      "sealed-mode-changed",
      "sealed-content-changed",
      "sealed-deletion-recreated",
      "sealed-numstat-path-fallback",
      "sealed-quarantine-record-corrupted",
      "sealed-quarantine-mode-corrupted",
      "sealed-quarantine-oid-corrupted",
      "sealed-quarantine-path-self",
      "sealed-identity-race",
    ]);
  });
}
