// Suite LIVE de la cage Docker — parcours nominaux.
//
// Branchée uniquement par `scripts/test-all.mjs` sur le daemon de build/test
// éphémère (`<nonce>/boby-docker/docker.sock` sous /run/user/<uid>/boby-build-test/).
// Sans cette frontière prouvée, le runner injecte un socket volontairement
// indisponible et la suite se saute : aucune exécution ne peut atteindre le
// socket partagé ni le runtime Boby. Aucun provider : les sondes du relais
// visent une route locale refusée. Images chargées localement par le harnais.

import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  isDockerAvailable,
  isDockerRootless,
  runInSandbox,
  sandboxResultMayImport,
  toSpawnResult,
} from "../docker-sandbox.ts";
import { cageOptions, commitAll, DOCKER_BIN, LIVE, liveFixture, type LiveFixture } from "./test_helpers/live_cage.ts";

let fx: LiveFixture | null = null;

before(() => { if (LIVE) fx = liveFixture(); });
after(() => { fx?.cleanup(); });

describe("cage Docker live — parcours nominaux", { skip: !LIVE }, () => {
  it("prouve un daemon rootless disponible sur la frontière dédiée", () => {
    const availability = isDockerAvailable({ dockerBin: DOCKER_BIN, noSudo: true, sourceEnv: process.env });
    assert.equal(availability.available, true, availability.reason ?? "");
    assert.equal(availability.useSudo, false);
    assert.equal(isDockerRootless({ dockerBin: DOCKER_BIN, sourceEnv: process.env }), true);
  });

  it("exécute une cage lecture seule et capture stdout/stderr en streaming", async () => {
    const chunks: string[] = [];
    const errChunks: string[] = [];
    const result = await runInSandbox(cageOptions(fx!.repo, {
      args: ["-c", "echo boby-live-ok; echo sur-stderr >&2; test ! -w /workspace && echo readonly"],
      env: { BOBY_LIVE_MARKER: "marqueur" },
      onStdout: (chunk) => chunks.push(chunk),
      onStderr: (chunk) => errChunks.push(chunk),
    }));
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.timedOut, false);
    assert.match(result.stdout, /boby-live-ok/);
    assert.match(result.stderr, /sur-stderr/);
    assert.ok(chunks.join("").includes("boby-live-ok"));
    assert.ok(errChunks.join("").includes("sur-stderr"));
    assert.equal(sandboxResultMayImport(result), true);
    assert.equal(toSpawnResult(result).exitCode, 0);
  });

  it("passe le prompt par stdin sans l'exposer en argv", async () => {
    const result = await runInSandbox(cageOptions(fx!.repo, {
      args: ["-c", "cat"],
      stdin: "secret-de-prompt-live\n",
    }));
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /secret-de-prompt-live/);
  });

  for (const provider of ["anthropic", "openai"] as const) {
    it(`authentifie la cage ${provider} par environnement sans jeton en argv`, async () => {
      const result = await runInSandbox(cageOptions(fx!.repo, {
        user: "rootless",
        command: "node",
        args: ["--input-type=module", "-e", `
          import assert from 'node:assert/strict';
          const token = process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY;
          const base = process.env.ANTHROPIC_BASE_URL || process.env.OPENAI_BASE_URL;
          assert.ok(token && base);
          const url = base + '/boby-qualification-nonroute';
          const denied = await fetch(url);
          assert.equal(denied.status, 401);
          await denied.text();
          const authenticated = await fetch(url, { headers: { 'x-boby-gateway-token': token } });
          assert.equal(authenticated.status, 403);
          await authenticated.text();
          process.stdout.write('local-auth-pass\\n');
        `],
        egressGateway: {
          apiKey: "qualification-only-provider-fixture",
          keyDir: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR!,
          maxRequests: 1,
          provider,
        },
      }));
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /local-auth-pass/);
      assert.doesNotMatch(result.invocation, /(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|BOBY_AUTH_GATEWAY_TOKEN)=/);
      assert.doesNotMatch(result.invocation, /qualification-only-provider-fixture/);
      assert.equal(sandboxResultMayImport(result), true);
    });
  }

  it("propage un exit code agent non nul sans autoriser l'import", async () => {
    const result = await runInSandbox(cageOptions(fx!.repo, { args: ["-c", "exit 7"] }));
    assert.equal(result.exitCode, 7);
    assert.equal(result.workspaceChanged, undefined);
    assert.equal(sandboxResultMayImport(result), false);
  });

  it("importe le résultat d'un workspace scellé RW réellement exécuté", async () => {
    const result = await runInSandbox(cageOptions(fx!.repo, {
      workspaceMode: "rw",
      user: "rootless",
      args: [
        "-c",
        "printf 'apres\\n' > tracked.txt && rm -f supprime.txt && printf 'nouveau\\n' > ajoute.txt",
      ],
      timeoutMs: 300_000,
    }));
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.workspaceChanged, true, `${result.stdout}${result.stderr}`);
    assert.equal(readFileSync(join(fx!.repo, "tracked.txt"), "utf8"), "apres\n");
    assert.equal(existsSync(join(fx!.repo, "supprime.txt")), false);
    assert.equal(readFileSync(join(fx!.repo, "ajoute.txt"), "utf8"), "nouveau\n");
    assert.equal(existsSync(join(process.env.BOBY_SANDBOX_RESULT_DIR!, "active")), false);
  });

  it("laisse le worktree intact quand l'agent RW échoue", async () => {
    // La cage précédente a muté le worktree : on rebase la base scellée dessus.
    commitAll(fx!.repo, "resultat cage precedente");
    const before = readFileSync(join(fx!.repo, "tracked.txt"), "utf8");
    const result = await runInSandbox(cageOptions(fx!.repo, {
      workspaceMode: "rw",
      user: "rootless",
      args: ["-c", "printf 'jamais\\n' > tracked.txt; exit 3"],
      timeoutMs: 300_000,
    }));
    assert.equal(result.exitCode, 3);
    assert.equal(result.workspaceChanged, undefined);
    assert.equal(readFileSync(join(fx!.repo, "tracked.txt"), "utf8"), before);
    assert.equal(sandboxResultMayImport(result), false);
  });
});
