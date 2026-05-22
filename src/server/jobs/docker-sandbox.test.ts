// Tests pour docker-sandbox.ts.
//
// Stratégie :
//   - Tests UNITAIRES (toujours actifs) : valident la construction des
//     args Docker (sécurité, escaping, validation entrées), via la
//     fonction exportée `buildDockerArgs`. Pas besoin de Docker.
//   - Tests INTÉGRATION (gated `if (dockerAvailable)`) : lancent un
//     vrai container hello-world / busybox. Skip propre si pas de
//     Docker.
//
// Le binaire `docker` n'est PAS supposé installé sur le VPS lors du
// dev S2 (cf brief : "bwrap n'est PAS installé"). Les tests doivent
// donc passer dans les deux mondes.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  buildDockerArgs,
  isDockerAvailable,
  runInSandbox,
  toSpawnResult,
  wrapAgentForSandbox,
  type SandboxRunOptions,
} from "./docker-sandbox.ts";

const WORKTREE = "/tmp/boby-sandbox-test-fixture";

function baseOpts(over: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: WORKTREE,
    command: "echo",
    args: ["hello"],
    ...over,
  };
}

describe("docker-sandbox.buildDockerArgs (unit)", () => {
  it("génère les flags sécurité par défaut", () => {
    const args = buildDockerArgs(baseOpts());
    assert.equal(args[0], "run");
    assert.ok(args.includes("--rm"));
    assert.ok(args.includes("--network=none"), "doit avoir --network=none");
    assert.ok(args.includes("--cap-drop=ALL"), "doit drop ALL caps");
    assert.ok(
      args.includes("--security-opt=no-new-privileges"),
      "doit avoir no-new-privileges",
    );
    assert.ok(args.includes("--read-only"), "rootfs read-only");
    assert.ok(args.includes("--pids-limit=256"), "limite pids");
    assert.ok(args.some((a) => a.startsWith("--memory=")), "doit avoir --memory=");
    assert.ok(args.some((a) => a.startsWith("--cpus=")), "doit avoir --cpus=");
  });

  it("ajoute le bind-mount worktree en RW + workdir /workspace", () => {
    const args = buildDockerArgs(baseOpts());
    const vIdx = args.indexOf("-v");
    assert.notEqual(vIdx, -1, "doit contenir -v");
    assert.equal(args[vIdx + 1], `${WORKTREE}:/workspace:rw`);
    const wIdx = args.indexOf("-w");
    assert.equal(args[wIdx + 1], "/workspace");
  });

  it("force --user 1000:1000 (non-root)", () => {
    const args = buildDockerArgs(baseOpts());
    const uIdx = args.indexOf("--user");
    assert.notEqual(uIdx, -1);
    assert.equal(args[uIdx + 1], "1000:1000");
  });

  it("utilise l'image saas-test par défaut", () => {
    const args = buildDockerArgs(baseOpts());
    assert.ok(
      args.includes("boby/sandbox-saas-test:latest"),
      "image saas-test attendue",
    );
  });

  it("respecte un imageTag override (utile pour tests intégration)", () => {
    const args = buildDockerArgs(baseOpts({ imageTag: "busybox:latest" }));
    assert.ok(args.includes("busybox:latest"));
    assert.ok(!args.includes("boby/sandbox-saas-test:latest"));
  });

  it("propage memoryLimit / cpuLimit", () => {
    const args = buildDockerArgs(
      baseOpts({ memoryLimit: "512m", cpuLimit: "0.5" }),
    );
    assert.ok(args.includes("--memory=512m"));
    assert.ok(args.includes("--cpus=0.5"));
  });

  it("passe la commande + args en queue", () => {
    const args = buildDockerArgs(
      baseOpts({ command: "sh", args: ["-c", "ls -la"] }),
    );
    const last3 = args.slice(-3);
    assert.deepEqual(last3, ["sh", "-c", "ls -la"]);
  });

  it("refuse les profils inconnus", () => {
    assert.throws(
      () =>
        buildDockerArgs(baseOpts({ profile: "unknown-profile" as never })),
      /profile inconnu/,
    );
  });

  it("refuse un worktreePath non-absolu", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ worktreePath: "relative/path" })),
      /absolu/,
    );
  });

  it("refuse un worktreePath qui contient ':' (injection mount opts)", () => {
    assert.throws(
      () =>
        buildDockerArgs(baseOpts({ worktreePath: "/tmp/evil:rw,ro" })),
      /":"/,
    );
  });

  it("refuse une env var avec clé invalide", () => {
    assert.throws(
      () =>
        buildDockerArgs(
          baseOpts({ env: { "BAD KEY": "x" } as Record<string, string> }),
        ),
      /env key invalide/,
    );
  });

  it("refuse memoryLimit malformé (anti-flag-injection)", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ memoryLimit: "1g --privileged" })),
      /memoryLimit invalide/,
    );
  });

  it("refuse cpuLimit malformé", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ cpuLimit: "1 --network=host" })),
      /cpuLimit invalide/,
    );
  });

  it("refuse imageTag avec caractères interdits", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ imageTag: "evil image; rm -rf /" })),
      /imageTag invalide/,
    );
  });

  it("refuse env value contenant newline (injection)", () => {
    assert.throws(
      () =>
        buildDockerArgs(
          baseOpts({ env: { LEGIT: "val\n--privileged" } }),
        ),
      /caractère interdit/,
    );
  });

  it("ajoute les env vars whitelistées", () => {
    const args = buildDockerArgs(
      baseOpts({ env: { BOBY_JOB_ID: "abc", NODE_ENV: "production" } }),
    );
    // Compte les "-e" et leurs valeurs.
    const eIndices = args
      .map((a, i) => (a === "-e" ? i : -1))
      .filter((i) => i !== -1);
    assert.equal(eIndices.length, 2);
    const envValues = eIndices.map((i) => args[i + 1]);
    assert.ok(envValues.includes("BOBY_JOB_ID=abc"));
    assert.ok(envValues.includes("NODE_ENV=production"));
  });

  it("n'expose JAMAIS le PATH ou les secrets du host par défaut", () => {
    const args = buildDockerArgs(baseOpts());
    // Aucun -e par défaut.
    assert.equal(args.indexOf("-e"), -1, "pas de -e implicite");
    // Aucun --env-file.
    assert.equal(args.indexOf("--env-file"), -1);
    // Pas de --privileged (paranoïa).
    assert.equal(args.indexOf("--privileged"), -1);
  });

  it("ne monte JAMAIS d'autres paths que le worktree", () => {
    const args = buildDockerArgs(baseOpts());
    const vIndices = args
      .map((a, i) => (a === "-v" ? i : -1))
      .filter((i) => i !== -1);
    assert.equal(vIndices.length, 1, "un seul bind-mount autorisé");
    // Pas de --mount, pas de docker socket monté.
    assert.equal(args.indexOf("--mount"), -1);
    for (const a of args) {
      assert.ok(
        !/docker\.sock/.test(a),
        `bind-mount du docker socket interdit (trouvé : ${a})`,
      );
    }
  });
});

describe("docker-sandbox.isDockerAvailable (unit)", () => {
  it("retourne available:false quand le binaire n'existe pas", () => {
    const res = isDockerAvailable({
      dockerBin: "/nonexistent/docker-binary",
      noSudo: true,
    });
    assert.equal(res.available, false);
    assert.ok(res.reason);
  });
});

// --- Intégration : skip si Docker indispo --------------------------------

const dockerStatus = isDockerAvailable({ noSudo: false });

describe("docker-sandbox.runInSandbox (integration)", () => {
  it("lance un container busybox et capture stdout (skip si pas de docker)", async () => {
    if (!dockerStatus.available) {
      // node:test n'a pas de skip dynamique natif ; on log + return.
      console.log(
        `[skip] docker indispo : ${dockerStatus.reason ?? "raison inconnue"}`,
      );
      return;
    }
    // Crée un dir host vide pour le mount.
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "boby-sandbox-it-"));
    try {
      const res = await runInSandbox({
        imageTag: "busybox:latest",
        worktreePath: dir,
        command: "sh",
        args: ["-c", "echo hello-sandbox"],
        timeoutMs: 30_000,
      });
      assert.equal(res.exitCode, 0);
      assert.ok(res.stdout.includes("hello-sandbox"));
      assert.equal(res.timedOut, false);
      // Sanity check : la commande contenait bien les flags sécu.
      assert.ok(res.invocation.includes("--network=none"));
      assert.ok(res.invocation.includes("--cap-drop=ALL"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejette si Docker indispo", async () => {
    if (dockerStatus.available) {
      // Inverse : on simule une indispo via dockerBin fictif.
      await assert.rejects(
        () =>
          runInSandbox({
            dockerBin: "/nonexistent/docker",
            noSudo: true,
            worktreePath: "/tmp",
            command: "echo",
            args: ["x"],
          }),
        /Docker indispo/,
      );
      return;
    }
    await assert.rejects(
      () =>
        runInSandbox({
          worktreePath: "/tmp",
          command: "echo",
          args: ["x"],
          noSudo: true,
        }),
      /Docker indispo/,
    );
  });
});

describe("docker-sandbox.wrapAgentForSandbox", () => {
  it("transforme une commande agent en docker run équivalent", () => {
    const wrapped = wrapAgentForSandbox(
      { command: "claude", args: ["-p", "fais X"], timeoutMs: 60_000 },
      { worktreePath: WORKTREE, profile: "saas-test" },
    );
    assert.equal(wrapped.command, "docker");
    assert.equal(wrapped.args[0], "run");
    assert.ok(wrapped.args.includes("--network=none"));
    // Commande agent en queue.
    const last3 = wrapped.args.slice(-3);
    assert.deepEqual(last3, ["claude", "-p", "fais X"]);
    assert.equal(wrapped.timeoutMs, 60_000);
  });

  it("propage l'env de la commande agent dans les flags Docker", () => {
    const wrapped = wrapAgentForSandbox(
      { command: "sh", args: ["-c", "echo $BOBY_JOB"], env: { BOBY_JOB: "abc" } },
      { worktreePath: WORKTREE, imageTag: "busybox:latest" },
    );
    const eIdx = wrapped.args.indexOf("-e");
    assert.notEqual(eIdx, -1);
    assert.equal(wrapped.args[eIdx + 1], "BOBY_JOB=abc");
  });

  it("préfixe par sudo -n si useSudo:true", () => {
    const wrapped = wrapAgentForSandbox(
      { command: "echo", args: ["x"] },
      { worktreePath: WORKTREE, useSudo: true },
    );
    assert.equal(wrapped.command, "sudo");
    assert.equal(wrapped.args[0], "-n");
    assert.equal(wrapped.args[1], "docker");
    assert.equal(wrapped.args[2], "run");
  });
});

describe("docker-sandbox.toSpawnResult", () => {
  it("convertit en shape SpawnResult (drop invocation)", () => {
    const r = toSpawnResult({
      exitCode: 0,
      signal: null,
      timedOut: false,
      stdout: "out",
      stderr: "err",
      invocation: "docker run ...",
    });
    assert.equal(r.exitCode, 0);
    assert.equal(r.stdout, "out");
    assert.equal(r.stderr, "err");
    assert.equal((r as { invocation?: string }).invocation, undefined);
  });
});
