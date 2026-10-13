import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import {
  BASE_REVISION,
  PROTOCOL_VERSION,
  TEST_ONLY,
  assertCheckoutAtRevision,
  buildCaseInput,
  createFreshOutputDir,
  loadAuthority,
  prepareIsolatedCheckout,
  runCampaign,
  validateAuthority,
  validateCommandConfig,
  validateHumanApproval,
  verifyManifest,
} from "./runner.mjs";

const HERE = new URL(".", import.meta.url).pathname;

function fixtureGit(args, cwd, extraEnv = {}) {
  const result = spawnSync("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...extraEnv,
    },
    encoding: "utf8",
    shell: false,
  });
  assert.equal(result.status, 0, `git ${args[0]}: ${result.stderr}`);
  return result.stdout.trim();
}

function fixtureExec(executable, args, cwd) {
  const result = spawnSync(executable, args, {
    cwd,
    env: { PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    shell: false,
  });
  assert.equal(result.status, 0, `${executable}: ${result.stderr}`);
  return result.stdout.trim();
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function processesWithMarker(marker) {
  const matches = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/u.test(entry)) continue;
    try {
      const command = readFileSync(`/proc/${entry}/cmdline`, "utf8");
      if (command.includes(marker)) matches.push(Number(entry));
    } catch {
      // Processus terminé entre readdir et readFile.
    }
  }
  return matches;
}

async function assertNoProcessWithMarker(marker) {
  const deadline = Date.now() + 2000;
  while (processesWithMarker(marker).length > 0 && Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  assert.deepEqual(processesWithMarker(marker), [], `le descendant ${marker} doit être mort`);
}

function killProcessesWithMarker(marker) {
  for (const pid of processesWithMarker(marker)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Déjà terminé.
    }
  }
}

function createGitFixture() {
  const parent = mkdtempSync(join(tmpdir(), "boby-v329f-checkout-"));
  const source = join(parent, "source");
  const checkout = join(parent, "checkout");
  mkdirSync(source);
  fixtureGit(["init", "--quiet"], source);
  writeFileSync(join(source, "fixture.txt"), "version gelée\n");
  fixtureGit(["add", "fixture.txt"], source);
  fixtureGit(
    ["-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--no-gpg-sign", "-m", "fixture"],
    source,
    {
      GIT_AUTHOR_NAME: "Protocol Test",
      GIT_AUTHOR_EMAIL: "protocol-test@example.invalid",
      GIT_COMMITTER_NAME: "Protocol Test",
      GIT_COMMITTER_EMAIL: "protocol-test@example.invalid",
    },
  );
  const revision = fixtureGit(["rev-parse", "HEAD"], source);
  return {
    parent,
    source,
    checkout,
    revision,
    cleanup: () => rmSync(parent, { recursive: true, force: true }),
  };
}

function prepareExecutionFixture(fixture, revision = fixture.revision) {
  prepareIsolatedCheckout(fixture.source, fixture.checkout, revision);
  const executionDir = join(fixture.parent, "execution");
  TEST_ONLY.prepareBlindExecutionCopy(fixture.checkout, executionDir, revision);
  return executionDir;
}

function invocationConfig(revision, code) {
  return {
    revision,
    argv: [process.execPath, "-e", code],
    env_names: [],
  };
}

function fixtureCase() {
  return {
    pair_id: "fixture-v2-01",
    ordinal: 1,
    category: "code",
    condition: "control",
    prompt: "fixture locale sans provider",
  };
}

function invokeFixture(config, entry, arm, timeoutMs, checkoutDir, executionDir) {
  return TEST_ONLY.invoke(
    config,
    entry,
    arm,
    timeoutMs,
    checkoutDir,
    executionDir,
    TEST_ONLY.attestCommandExecutable(config.argv[0]),
  );
}

function writeCampaignFixture(parent, campaignId) {
  const finalRevision = "1".repeat(40);
  const manifestSha256 = "a".repeat(64);
  const criteriaSha256 = "c".repeat(64);
  const runnerSha256 = "d".repeat(64);
  const outputDir = join(parent, campaignId);
  const consumedRoot = join(parent, "consumed");
  mkdirSync(consumedRoot, { recursive: true, mode: 0o700 });
  const baseCommandFile = join(parent, "base-command.json");
  const finalCommandFile = join(parent, "final-command.json");
  const approvalFile = join(parent, `approval-${campaignId}.json`);
  const approvalSignatureFile = `${approvalFile}.sig`;
  const baseCommandBytes = Buffer.from(JSON.stringify(command("BASE")));
  const finalCommandBytes = Buffer.from(JSON.stringify(command("FINAL", finalRevision)));
  writeFileSync(baseCommandFile, baseCommandBytes);
  writeFileSync(finalCommandFile, finalCommandBytes);
  const approval = {
    schema_version: "boby.release-v329f.human-approval.v2",
    approved_by_human: true,
    campaign_id: campaignId,
    manifest_sha256: manifestSha256,
    criteria_sha256: criteriaSha256,
    runner_sha256: runnerSha256,
    output_dir: outputDir,
    action: TEST_ONLY.approvalAction,
    user: "bibi",
    nonce: sha256(campaignId),
    base_revision: BASE_REVISION,
    final_revision: finalRevision,
    base_command_sha256: sha256(baseCommandBytes),
    final_command_sha256: sha256(finalCommandBytes),
    approved_at: "2026-08-14T00:00:00.000Z",
  };
  writeFileSync(approvalFile, TEST_ONLY.canonicalApprovalBytes(approval));
  writeFileSync(approvalSignatureFile, "signature fixture non cryptographique\n", { mode: 0o600 });
  return {
    approval,
    consumedRoot,
    authority: {
      manifest: {
        manifest_sha256: manifestSha256,
        entries: {
          "criteria.v2.json": criteriaSha256,
          "runner.mjs": runnerSha256,
        },
      },
      criteria: { execution: { command_timeout_ms: 1000 } },
      cases: [fixtureCase()],
    },
    options: {
      approvalFile,
      approvalSignatureFile,
      baseCommandFile,
      campaignId,
      finalCommandFile,
      outputDir,
    },
  };
}

function fixtureCampaignOverrides(parent, fixture, extra = {}) {
  return {
    token: TEST_ONLY.token,
    loadAuthority: () => fixture.authority,
    assertFinalDescendsFromBase: (revision) => assert.equal(revision, "1".repeat(40)),
    prepareIsolatedCheckout: (_repositoryRoot, checkoutDir, revision) => {
      mkdirSync(checkoutDir);
      return { head: revision, clean: true, detached: true };
    },
    prepareBlindExecutionCopy: (_checkoutDir, executionDir, revision) => {
      mkdirSync(executionDir);
      return { revision, authority_hidden: true, git_metadata_hidden: true };
    },
    invoke: async (_config, entry, arm) => ({
      pair_id: entry.pair_id,
      arm,
      revision: _config.revision,
      response: `fixture-${arm}`,
    }),
    verifyHumanApprovalSignature: (approvalBytes, signatureFile) => ({
      identity: "TEST_FIXTURE",
      namespace: "TEST_FIXTURE",
      trust_anchor: "TEST_FIXTURE",
      approval_sha256: sha256(approvalBytes),
      signature_sha256: sha256(readFileSync(signatureFile)),
    }),
    repositoryRoot: parent,
    consumedRoot: fixture.consumedRoot,
    consumedUid: process.getuid(),
    ...extra,
  };
}

function command(arm, revision = BASE_REVISION) {
  return {
    schema_version: "boby.release-v329f.command.v2",
    arm,
    revision,
    argv: [process.execPath, "--version"],
    env_names: ["PROVIDER_API_KEY"],
    model_id: "model-frozen",
    runtime_id: "runtime-frozen",
  };
}

describe("protocole 30 paires V2", () => {
  it("valide le manifeste et l'autorité locale exacte", () => {
    const manifest = verifyManifest(HERE);
    assert.match(manifest.manifest_sha256, /^[a-f0-9]{64}$/u);
    const authority = loadAuthority(HERE);
    assert.deepEqual(authority.counts, { pair_count: 30, learning_active_count: 18 });
  });

  it("refuse un dataset qui réutilise un training_id", () => {
    const authority = loadAuthority(HERE);
    const cases = structuredClone(authority.cases);
    cases[1].training_id = cases[0].training_id;
    assert.throws(
      () => validateAuthority({ criteria: authority.criteria, cases, learning: authority.learning }),
      /training_id réutilisé/u,
    );
  });

  it("construit une entrée identique sans fuite du training ou de la rubrique", () => {
    const entry = loadAuthority(HERE).cases[0];
    const input = JSON.parse(buildCaseInput(entry));
    assert.deepEqual(Object.keys(input).sort(), ["pair_id", "prompt", "schema_version"]);
    assert.equal(input.pair_id, entry.pair_id);
    assert.equal(input.prompt, entry.prompt);
  });

  it("refuse tout répertoire de sortie préexistant", () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-v2-"));
    try {
      assert.throws(() => createFreshOutputDir(parent), /réutilisation interdite/u);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("refuse un parent symlink vers le dépôt", () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-symlink-repo-"));
    const linkedParent = join(parent, "linked");
    const outputDir = join(linkedParent, "campaign");
    try {
      symlinkSync(resolve(HERE, "../.."), linkedParent);
      assert.throws(() => createFreshOutputDir(outputDir), /parent symlinké interdit|hors du dépôt/u);
      assert.equal(existsSync(outputDir), false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("refuse une chaîne symlinkée", () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-symlink-chain-"));
    const realDir = join(parent, "real");
    const mid = join(parent, "mid");
    const linked = join(parent, "linked");
    try {
      mkdirSync(realDir, { mode: 0o700 });
      symlinkSync(realDir, mid);
      symlinkSync(mid, linked);
      assert.throws(
        () => createFreshOutputDir(join(linked, "campaign")),
        /parent symlinké interdit/u,
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("accepte un répertoire réel hors du dépôt", () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-real-out-"));
    const outputDir = join(parent, "campaign");
    try {
      assert.equal(createFreshOutputDir(outputDir), outputDir);
      assert.equal(existsSync(outputDir), true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("fige BASE et refuse un secret passé dans argv", () => {
    assert.equal(validateCommandConfig(command("BASE"), "BASE").revision, BASE_REVISION);
    const invalid = command("BASE");
    invalid.argv.push("--api-key=clair");
    assert.throws(() => validateCommandConfig(invalid, "BASE"), /secrets sont interdits/u);
    const relativeExecutable = command("BASE");
    relativeExecutable.argv[0] = "provider-wrapper";
    assert.throws(
      () => validateCommandConfig(relativeExecutable, "BASE"),
      /exécutable absolu requis/u,
    );
    for (const reserved of ["BOBY_EVAL_ARM", "BOBY_EVAL_REVISION"]) {
      const injected = command("BASE");
      injected.env_names = [reserved];
      assert.throws(
        () => validateCommandConfig(injected, "BASE"),
        /env réservée interdite/u,
      );
    }
  });

  it("refuse toute divergence sémantique argv entre BASE et FINAL", () => {
    const base = command("BASE");
    const final = command("FINAL", "1".repeat(40));
    final.argv = [...final.argv, "--final-only"];
    assert.throws(
      () => TEST_ONLY.assertCommandEquivalence(base, final),
      /sémantique des commandes BASE\/FINAL différente/u,
    );
  });

  it("exécute chaque bras depuis un clone local propre au commit exact", () => {
    const fixture = createGitFixture();
    try {
      const sourceStatus = fixtureGit(["status", "--porcelain=v1"], fixture.source);

      assert.deepEqual(
        prepareIsolatedCheckout(fixture.source, fixture.checkout, fixture.revision),
        { head: fixture.revision, clean: true, detached: true },
      );
      assert.deepEqual(
        assertCheckoutAtRevision(fixture.checkout, fixture.revision),
        { head: fixture.revision, clean: true, detached: true },
      );
      writeFileSync(join(fixture.checkout, "untracked.txt"), "mutation interdite\n");
      assert.throws(
        () => assertCheckoutAtRevision(fixture.checkout, fixture.revision),
        /copie de travail non propre/u,
      );
      assert.equal(fixtureGit(["rev-parse", "HEAD"], fixture.source), fixture.revision);
      assert.equal(fixtureGit(["status", "--porcelain=v1"], fixture.source), sourceStatus);
    } finally {
      fixture.cleanup();
    }
  });

  it("aveugle FINAL et confine le process hors de toute autorité V2", async () => {
    const fixture = createGitFixture();
    const authorityRelative = join("evals", "release_v329f_30_pairs_v2");
    const authoritySource = join(fixture.source, authorityRelative);
    const executionDir = join(fixture.parent, "execution");
    try {
      mkdirSync(authoritySource, { recursive: true });
      writeFileSync(join(authoritySource, "pairs.v2.jsonl"), '{"secret_holdout":true}\n');
      writeFileSync(join(authoritySource, "criteria.v2.json"), '{"secret_criteria":true}\n');
      fixtureGit(["add", authorityRelative], fixture.source);
      fixtureGit(
        ["-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--no-gpg-sign", "-m", "fixture final"],
        fixture.source,
        {
          GIT_AUTHOR_NAME: "Protocol Test",
          GIT_AUTHOR_EMAIL: "protocol-test@example.invalid",
          GIT_COMMITTER_NAME: "Protocol Test",
          GIT_COMMITTER_EMAIL: "protocol-test@example.invalid",
        },
      );
      const finalRevision = fixtureGit(["rev-parse", "HEAD"], fixture.source);
      prepareIsolatedCheckout(fixture.source, fixture.checkout, finalRevision);
      const attestation = TEST_ONLY.prepareBlindExecutionCopy(
        fixture.checkout,
        executionDir,
        finalRevision,
      );
      assert.equal(attestation.authority_hidden, true);
      assert.equal(existsSync(join(executionDir, authorityRelative)), false);
      assert.equal(existsSync(join(executionDir, ".git")), false);

      const code = 'const fs=require("node:fs");process.stdin.on("end",()=>process.stdout.write(JSON.stringify({workspace:fs.existsSync("/workspace/evals/release_v329f_30_pairs_v2"),source:fs.existsSync(process.argv[1]),checkout:fs.existsSync(process.argv[2])})));process.stdin.resume()';
      const config = invocationConfig(finalRevision, code);
      config.argv.push(authoritySource, join(fixture.checkout, authorityRelative));
      const record = await invokeFixture(
        config,
        fixtureCase(),
        "FINAL",
        2000,
        fixture.checkout,
        executionDir,
      );
      assert.deepEqual(JSON.parse(record.response), {
        workspace: false,
        source: false,
        checkout: false,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("collecte une réponse depuis un processus Node fixture dans le bon checkout", async () => {
    const fixture = createGitFixture();
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const record = await invokeFixture(
        invocationConfig(
          fixture.revision,
          'process.stdin.on("end",()=>{process.stderr.write("note fixture");process.stdout.write("réponse fixture")});process.stdin.resume()',
        ),
        fixtureCase(),
        "BASE",
        1000,
        fixture.checkout,
        executionDir,
      );
      assert.equal(record.arm, "BASE");
      assert.equal(record.revision, fixture.revision);
      assert.equal(record.response, "réponse fixture");
      assert.ok(record.stderr_bytes > 0);
      assert.match(record.response_sha256, /^[a-f0-9]{64}$/u);
    } finally {
      fixture.cleanup();
    }
  });

  it("expose un environnement identique aux bras sans arm ni révision", async () => {
    const fixture = createGitFixture();
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const config = invocationConfig(
        fixture.revision,
        'const selected=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.startsWith("BOBY_EVAL_")).sort(([left],[right])=>left.localeCompare(right)));process.stdin.on("end",()=>process.stdout.write(JSON.stringify(selected)));process.stdin.resume()',
      );
      const base = await invokeFixture(
        config,
        fixtureCase(),
        "BASE",
        1000,
        fixture.checkout,
        executionDir,
      );
      const final = await invokeFixture(
        config,
        fixtureCase(),
        "FINAL",
        1000,
        fixture.checkout,
        executionDir,
      );

      assert.equal(base.response, final.response);
      assert.deepEqual(JSON.parse(base.response), {
        BOBY_EVAL_PAIR_ID: "fixture-v2-01",
        BOBY_EVAL_PROTOCOL: PROTOCOL_VERSION,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it("refuse un exécutable différent du hash initial de campagne", async () => {
    const fixture = createGitFixture();
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const config = invocationConfig(fixture.revision, 'process.stdout.write("inatteignable")');
      const initial = TEST_ONLY.attestCommandExecutable(config.argv[0]);
      await assert.rejects(
        TEST_ONLY.invoke(
          config,
          fixtureCase(),
          "BASE",
          1000,
          fixture.checkout,
          executionDir,
          { ...initial, sha256: "0".repeat(64) },
        ),
        /différent de l'attestation initiale de campagne/u,
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("échoue sans exposer stderr quand le processus fixture sort en erreur", async () => {
    const fixture = createGitFixture();
    try {
      const executionDir = prepareExecutionFixture(fixture);
      await assert.rejects(
        invokeFixture(
          invocationConfig(
            fixture.revision,
            'process.stderr.write("détail privé fixture");process.exit(3)',
          ),
          fixtureCase(),
          "FINAL",
          1000,
          fixture.checkout,
          executionDir,
        ),
        /FINAL\/fixture-v2-01: exit=3.*stderr_sha256=[a-f0-9]{64}/u,
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("refuse une mutation du checkout par le processus fixture", async () => {
    const fixture = createGitFixture();
    try {
      const executionDir = prepareExecutionFixture(fixture);
      await assert.rejects(
        invokeFixture(
          invocationConfig(
            fixture.revision,
            'require("node:fs").writeFileSync("mutation.tmp","x");process.stdout.write("réponse")',
          ),
          fixtureCase(),
          "BASE",
          1000,
          fixture.checkout,
          executionDir,
        ),
        /exit=/u,
      );
      assert.equal(existsSync(join(executionDir, "mutation.tmp")), false);
    } finally {
      fixture.cleanup();
    }
  });

  it("tue le groupe et son descendant sur timeout", async () => {
    const fixture = createGitFixture();
    const marker = `boby-v329f-timeout-${fixture.parent}`;
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const config = invocationConfig(
        fixture.revision,
        'const{spawn}=require("node:child_process");const d=spawn(process.execPath,["-e","setInterval(()=>{},1000)",process.argv[1]],{stdio:"ignore"});d.unref();setInterval(()=>{},1000)',
      );
      config.argv.push(marker);
      await assert.rejects(
        invokeFixture(config, fixtureCase(), "BASE", 120, fixture.checkout, executionDir),
        /timeout après 120 ms/u,
      );
      await assertNoProcessWithMarker(marker);
    } finally {
      killProcessesWithMarker(marker);
      fixture.cleanup();
    }
  });

  it("tue le groupe et son descendant sur dépassement de sortie", async () => {
    const fixture = createGitFixture();
    const marker = `boby-v329f-overflow-${fixture.parent}`;
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const config = invocationConfig(
        fixture.revision,
        'const{spawn}=require("node:child_process");const d=spawn(process.execPath,["-e","setInterval(()=>{},1000)",process.argv[1]],{stdio:"ignore"});d.unref();process.stdout.write("x".repeat(3*1024*1024));setInterval(()=>{},1000)',
      );
      config.argv.push(marker);
      await assert.rejects(
        invokeFixture(config, fixtureCase(), "FINAL", 2000, fixture.checkout, executionDir),
        /sortie supérieure/u,
      );
      await assertNoProcessWithMarker(marker);
    } finally {
      killProcessesWithMarker(marker);
      fixture.cleanup();
    }
  });

  it("tue le descendant au cleanup après une sortie normale", async () => {
    const fixture = createGitFixture();
    const marker = `boby-v329f-cleanup-${fixture.parent}`;
    try {
      const executionDir = prepareExecutionFixture(fixture);
      const config = invocationConfig(
        fixture.revision,
        'const{spawn}=require("node:child_process");const d=spawn(process.execPath,["-e","setInterval(()=>{},1000)",process.argv[1]],{stdio:"ignore"});d.unref();process.stdout.write("réponse cleanup")',
      );
      config.argv.push(marker);
      const record = await invokeFixture(
        config,
        fixtureCase(),
        "BASE",
        2000,
        fixture.checkout,
        executionDir,
      );
      assert.equal(record.response, "réponse cleanup");
      await assertNoProcessWithMarker(marker);
    } finally {
      killProcessesWithMarker(marker);
      fixture.cleanup();
    }
  });

  it("couvre une collecte complète avec autorité et exécuteurs factices", async () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-campaign-fixture-"));
    const campaignId = "v329f-v2-fixture-success";
    try {
      const fixture = writeCampaignFixture(parent, campaignId);
      const calls = [];
      const result = await runCampaign(fixture.options, fixtureCampaignOverrides(parent, fixture, {
        invoke: async (
          config,
          entry,
          arm,
          timeoutMs,
          checkoutDir,
          executionDir,
          campaignExecutable,
        ) => {
          calls.push({ arm, checkoutDir, executionDir, timeoutMs, campaignExecutable });
          return {
            pair_id: entry.pair_id,
            arm,
            revision: config.revision,
            response: `fixture-${arm}`,
          };
        },
        verifyHumanApprovalSignature: (approvalBytes, signatureFile) => {
          assert.ok(approvalBytes.equals(readFileSync(fixture.options.approvalFile)));
          assert.equal(signatureFile, fixture.options.approvalSignatureFile);
          return {
            identity: "TEST_FIXTURE",
            namespace: "TEST_FIXTURE",
            trust_anchor: "TEST_FIXTURE",
            approval_sha256: sha256(approvalBytes),
            signature_sha256: sha256(readFileSync(signatureFile)),
          };
        },
      }));

      assert.deepEqual(calls.map((call) => call.arm), ["BASE", "FINAL"]);
      assert.ok(calls.every((call) => call.timeoutMs === 1000));
      assert.ok(calls[0].checkoutDir.endsWith("/workspaces/BASE"));
      assert.ok(calls[1].checkoutDir.endsWith("/workspaces/FINAL"));
      assert.ok(calls[0].executionDir.endsWith("/execution/BASE"));
      assert.ok(calls[1].executionDir.endsWith("/execution/FINAL"));
      assert.deepEqual(result, {
        status: "TEST_FIXTURE_COMPLETE",
        response_count: 2,
        output_dir: fixture.options.outputDir,
      });
      const metadata = JSON.parse(readFileSync(join(fixture.options.outputDir, "run-metadata.json"), "utf8"));
      assert.equal(metadata.test_fixture, true);
      assert.equal(metadata.checkouts.BASE.head, BASE_REVISION);
      assert.ok(calls.every((call) => (
        call.campaignExecutable.path === metadata.command_executable.path
          && call.campaignExecutable.sha256 === metadata.command_executable.sha256
      )));
      const responses = readFileSync(join(fixture.options.outputDir, "responses.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(responses.map((entry) => entry.response), ["fixture-BASE", "fixture-FINAL"]);
      assert.deepEqual(
        JSON.parse(readFileSync(join(fixture.options.outputDir, "completion.json"), "utf8")),
        { status: "TEST_FIXTURE_COMPLETE", response_count: 2 },
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("écrit une preuve FAIL quand l'exécuteur factice échoue", async () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-campaign-fail-"));
    const campaignId = "v329f-v2-fixture-fail";
    try {
      const fixture = writeCampaignFixture(parent, campaignId);
      await assert.rejects(
        runCampaign(fixture.options, fixtureCampaignOverrides(parent, fixture, {
          assertFinalDescendsFromBase: () => {},
          invoke: async () => {
            throw new Error("échec fixture attendu");
          },
          verifyHumanApprovalSignature: () => ({ fixture: true }),
        })),
        /échec fixture attendu/u,
      );
      assert.deepEqual(
        JSON.parse(readFileSync(join(fixture.options.outputDir, "failure.json"), "utf8")),
        { status: "FAIL", error: "échec fixture attendu" },
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("refuse le même campaign_id avec un autre output_dir", async () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-replay-outdir-"));
    try {
      const fixture = writeCampaignFixture(parent, "v329f-v2-replay-outdir");
      const otherDir = join(parent, "other-output");
      await assert.rejects(
        runCampaign(
          { ...fixture.options, outputDir: otherDir },
          fixtureCampaignOverrides(parent, fixture),
        ),
        /output_dir différent/u,
      );
      assert.equal(existsSync(otherDir), false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("refuse la même approbation rejouée", async () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-replay-once-"));
    try {
      const fixture = writeCampaignFixture(parent, "v329f-v2-replay-once");
      const overrides = fixtureCampaignOverrides(parent, fixture);
      const first = await runCampaign(fixture.options, overrides);
      assert.equal(first.status, "TEST_FIXTURE_COMPLETE");
      rmSync(fixture.options.outputDir, { recursive: true, force: true });
      await assert.rejects(
        runCampaign(fixture.options, overrides),
        /approbation déjà consommée|campaign_id déjà consommé/u,
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("accepte une approbation exacte utilisée une fois", async () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-replay-pass-"));
    try {
      const fixture = writeCampaignFixture(parent, "v329f-v2-replay-pass");
      const result = await runCampaign(fixture.options, fixtureCampaignOverrides(parent, fixture));
      assert.equal(result.status, "TEST_FIXTURE_COMPLETE");
      assert.equal(result.output_dir, fixture.options.outputDir);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("valide les branches CLI sans lancer de campagne", () => {
    assert.deepEqual(TEST_ONLY.parseCli(["validate"]), { command: "validate" });
    assert.throws(() => TEST_ONLY.parseCli(["validate", "extra"]), /aucun argument/u);
    assert.throws(() => TEST_ONLY.parseCli(["unknown"]), /commande attendue/u);
    const parsed = TEST_ONLY.parseCli([
      "run",
      "--approval-file", "approval.json",
      "--approval-signature-file", "approval.json.sig",
      "--base-command-file", "base.json",
      "--campaign-id", "v329f-v2-fixture-cli",
      "--final-command-file", "final.json",
      "--output-dir", "/tmp/boby-v329f-fixture-cli",
    ]);
    assert.equal(parsed.command, "run");
    assert.equal(parsed.options.campaignId, "v329f-v2-fixture-cli");
    assert.ok(parsed.options.approvalFile.endsWith("/approval.json"));
    assert.ok(parsed.options.approvalSignatureFile.endsWith("/approval.json.sig"));
    assert.throws(
      () => TEST_ONLY.parseCli(["run", "--campaign-id", "one", "--campaign-id", "two"]),
      /argument dupliqué/u,
    );
    assert.throws(
      () => TEST_ONLY.parseCli(["run", "--campaign-id"]),
      /arguments run invalides/u,
    );
  });

  it("lie l'approbation humaine au manifeste, à la campagne et à FINAL", () => {
    const manifest = verifyManifest(HERE);
    const manifestSha256 = manifest.manifest_sha256;
    const finalRevision = "1111111111111111111111111111111111111111";
    const baseCommandSha256 = "2".repeat(64);
    const finalCommandSha256 = "3".repeat(64);
    const outputDir = "/tmp/boby-v329f-human-run";
    const expected = {
      campaignId: "v329f-v2-human-run",
      manifestSha256,
      criteriaSha256: manifest.entries["criteria.v2.json"],
      runnerSha256: manifest.entries["runner.mjs"],
      outputDir,
      action: TEST_ONLY.approvalAction,
      finalRevision,
      baseCommandSha256,
      finalCommandSha256,
    };
    const approval = {
      schema_version: "boby.release-v329f.human-approval.v2",
      approved_by_human: true,
      campaign_id: expected.campaignId,
      manifest_sha256: manifestSha256,
      criteria_sha256: expected.criteriaSha256,
      runner_sha256: expected.runnerSha256,
      output_dir: outputDir,
      action: TEST_ONLY.approvalAction,
      user: "bibi",
      nonce: "e".repeat(64),
      base_revision: BASE_REVISION,
      final_revision: finalRevision,
      base_command_sha256: baseCommandSha256,
      final_command_sha256: finalCommandSha256,
      approved_at: "2026-08-14T00:00:00.000Z",
    };
    assert.equal(validateHumanApproval(approval, expected).final_revision, finalRevision);
    assert.throws(
      () => validateHumanApproval({ ...approval, manifest_sha256: "0".repeat(64) }, expected),
      /manifeste différent/u,
    );
    assert.throws(
      () => validateHumanApproval({ ...approval, final_command_sha256: "4".repeat(64) }, expected),
      /commande FINAL différente/u,
    );
    assert.throws(
      () => validateHumanApproval({ ...approval, output_dir: `${outputDir}-other` }, expected),
      /output_dir différent/u,
    );
  });

  it("vérifie la signature OpenSSH canonique et la chaîne de confiance", () => {
    const parent = mkdtempSync(join(tmpdir(), "boby-v329f-signature-"));
    const trustRootPath = join(parent, "trust-root");
    const trustDirectory = join(trustRootPath, "boby", "evals");
    const trustAnchorPath = join(trustDirectory, "allowed_signers");
    const keyFile = join(parent, "human-approver");
    const approvalFile = join(parent, "approval.json");
    try {
      mkdirSync(trustDirectory, { recursive: true, mode: 0o700 });
      fixtureExec("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", keyFile], parent);
      writeFileSync(
        trustAnchorPath,
        `${TEST_ONLY.approvalIdentity} ${readFileSync(`${keyFile}.pub`, "utf8").trim()}\n`,
        { mode: 0o644 },
      );
      const approval = {
        schema_version: "boby.release-v329f.human-approval.v2",
        approved_by_human: true,
        campaign_id: "v329f-v2-signed-fixture",
        manifest_sha256: "a".repeat(64),
        criteria_sha256: "c".repeat(64),
        runner_sha256: "d".repeat(64),
        output_dir: join(parent, "signed-out"),
        action: TEST_ONLY.approvalAction,
        user: "bibi",
        nonce: "e".repeat(64),
        base_revision: BASE_REVISION,
        final_revision: "1".repeat(40),
        base_command_sha256: "2".repeat(64),
        final_command_sha256: "3".repeat(64),
        approved_at: "2026-08-14T00:00:00.000Z",
      };
      const approvalBytes = TEST_ONLY.canonicalApprovalBytes(approval);
      writeFileSync(approvalFile, approvalBytes, { mode: 0o600 });
      fixtureExec(
        "/usr/bin/ssh-keygen",
        ["-Y", "sign", "-f", keyFile, "-n", TEST_ONLY.approvalNamespace, approvalFile],
        parent,
      );
      const signatureFile = `${approvalFile}.sig`;
      chmodSync(signatureFile, 0o600);
      const attestation = TEST_ONLY.verifyApprovalSignature({
        approvalBytes,
        signatureFile,
        trustAnchorPath,
        trustRootPath,
      });
      assert.equal(attestation.identity, TEST_ONLY.approvalIdentity);
      assert.equal(attestation.namespace, TEST_ONLY.approvalNamespace);
      assert.equal(attestation.approval_sha256, sha256(approvalBytes));

      const tampered = TEST_ONLY.canonicalApprovalBytes({
        ...approval,
        final_command_sha256: "4".repeat(64),
      });
      assert.throws(
        () => TEST_ONLY.verifyApprovalSignature({
          approvalBytes: tampered,
          signatureFile,
          trustAnchorPath,
          trustRootPath,
        }),
        /signature humaine OpenSSH invalide/u,
      );

      chmodSync(trustAnchorPath, 0o666);
      assert.throws(
        () => TEST_ONLY.verifyApprovalSignature({
          approvalBytes,
          signatureFile,
          trustAnchorPath,
          trustRootPath,
        }),
        /écriture groupe\/autres interdite/u,
      );
      chmodSync(trustAnchorPath, 0o644);

      const linkedRoot = join(parent, "linked-root");
      const realDirectory = join(linkedRoot, "real", "evals");
      mkdirSync(realDirectory, { recursive: true, mode: 0o700 });
      writeFileSync(join(realDirectory, "allowed_signers"), readFileSync(trustAnchorPath), { mode: 0o644 });
      symlinkSync(join(linkedRoot, "real"), join(linkedRoot, "linked"));
      assert.throws(
        () => TEST_ONLY.verifyApprovalSignature({
          approvalBytes,
          signatureFile,
          trustAnchorPath: join(linkedRoot, "linked", "evals", "allowed_signers"),
          trustRootPath: linkedRoot,
        }),
        /symlink parent interdit/u,
      );
      assert.throws(
        () => TEST_ONLY.verifyApprovalSignature({
          approvalBytes,
          signatureFile,
          trustAnchorPath: join(trustDirectory, "missing"),
          trustRootPath,
        }),
        /fichier absent ou inaccessible/u,
      );
      assert.throws(
        () => TEST_ONLY.verifyApprovalSignature({
          approvalBytes,
          signatureFile: join(parent, "missing.sig"),
          trustAnchorPath,
          trustRootPath,
        }),
        /signature approbation: fichier absent ou inaccessible/u,
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("ne contient aucun résultat candidat pré-rempli", () => {
    for (const filename of ["pairs.v2.jsonl", "learning.v2.jsonl", "criteria.v2.json"]) {
      const content = readFileSync(new URL(filename, import.meta.url), "utf8");
      assert.doesNotMatch(content, /"(?:base|final)_response"\s*:/u);
    }
    assert.equal(PROTOCOL_VERSION, "boby.release-v329f.30-pairs.v2");
  });
});
