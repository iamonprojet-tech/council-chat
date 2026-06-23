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
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertKeyDirOutsideWorktree,
  buildCageEnv,
  buildDockerArgs,
  isDockerAvailable,
  runInSandbox,
  toSpawnResult,
  wrapAgentForSandbox,
  type SandboxRunOptions,
} from "./docker-sandbox.ts";

const WORKTREE = "/tmp/boby-sandbox-test-fixture";

// Fige le strip/inject de l'env cage (non-régression claude + isolation codex), sans Docker.
describe("buildCageEnv (egress souverain)", () => {
  const GW = "http://boby-sgw-abc-gw:8791";
  const TOK = "run-deadbeef";

  it("anthropic (défaut claude) : strip ANTHROPIC_*, inject BASE_URL+API_KEY factice, préserve config", () => {
    const env = buildCageEnv("anthropic", {
      ANTHROPIC_API_KEY: "sk-ant-REAL", // doit DISPARAÎTRE (puis réinjecté factice)
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", // config non-secrète → préservée
      HOME: "/tmp/agent-home",
      OPENAI_API_KEY: "sk-REAL-openai", // credential d'un AUTRE provider → strippé aussi
    }, GW, TOK);
    assert.equal(env.ANTHROPIC_BASE_URL, GW);
    assert.equal(env.ANTHROPIC_API_KEY, TOK); // factice, pas la vraie
    assert.notEqual(env.ANTHROPIC_API_KEY, "sk-ant-REAL");
    assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.equal(env.HOME, "/tmp/agent-home");
    assert.equal(env.OPENAI_API_KEY, undefined); // clé d'un autre provider ne fuit pas
  });

  it("openai (codex) : strip OPENAI_*/credentials, inject OPENAI_BASE_URL+API_KEY factice", () => {
    const env = buildCageEnv("openai", {
      OPENAI_API_KEY: "sk-proj-REAL",
      ANTHROPIC_API_KEY: "sk-ant-REAL", // credential d'un AUTRE provider → strippé
      HOME: "/tmp/agent-home",
      BOBY_JOB_ID: "j1",
    }, GW, TOK);
    assert.equal(env.OPENAI_BASE_URL, GW);
    assert.equal(env.OPENAI_API_KEY, TOK); // factice
    assert.notEqual(env.OPENAI_API_KEY, "sk-proj-REAL");
    assert.equal(env.ANTHROPIC_API_KEY, undefined); // ne fuit pas dans la cage codex
    assert.equal(env.BOBY_JOB_ID, "j1");
  });

  it("strip couvre tous les providers connus (gemini/kimi/grok/openrouter…)", () => {
    const env = buildCageEnv("openai", {
      GEMINI_API_KEY: "x", MOONSHOT_API_KEY: "x", GROK_API_KEY: "x",
      OPENROUTER_API_KEY: "x", GOOGLE_APPLICATION_CREDENTIALS: "/x", PERPLEXITY_API_KEY: "x",
    }, GW, TOK);
    for (const k of ["GEMINI_API_KEY", "MOONSHOT_API_KEY", "GROK_API_KEY", "OPENROUTER_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "PERPLEXITY_API_KEY"]) {
      assert.equal(env[k], undefined, `${k} doit être strippé`);
    }
  });
});

function baseOpts(over: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: WORKTREE,
    command: "echo",
    args: ["hello"],
    ...over,
  };
}

describe("egressGateway — durcissements brique 4 (audit Codex)", () => {
  it("assertKeyDirOutsideWorktree : rejette keyDir ==/sous le worktree, accepte ailleurs", () => {
    const wt = mkdtempSync(join(tmpdir(), "wt-guard-"));
    try {
      assert.throws(() => assertKeyDirOutsideWorktree(join(wt, "sub", ".gw"), wt), /sous le worktree/);
      assert.throws(() => assertKeyDirOutsideWorktree(wt, wt), /sous le worktree/);
      // un dossier HORS du worktree ne lève pas.
      assertKeyDirOutsideWorktree(join(tmpdir(), "boby-gw-elsewhere"), wt);
    } finally {
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it("buildDockerArgs : network configurable + label + -i quand stdin", () => {
    const a = buildDockerArgs(baseOpts({ network: "boby-sgw-x-int", label: "boby-sandbox-gw=x", stdin: "p" }));
    assert.ok(a.includes("--network=boby-sgw-x-int"));
    assert.ok(a.includes("--label"));
    assert.ok(a.includes("boby-sandbox-gw=x"));
    assert.ok(a.includes("-i"));
    const b = buildDockerArgs(baseOpts());
    assert.ok(b.includes("--network=none"));
    assert.ok(!b.includes("-i"));
  });

  it("buildDockerArgs : rejette network/label avec injection de flag", () => {
    assert.throws(() => buildDockerArgs(baseOpts({ network: "--privileged" })), /network invalide/);
    assert.throws(() => buildDockerArgs(baseOpts({ label: "a b" })), /label invalide/);
  });
});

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

  it("passe --user uid:gid quand le worktree existe (auto-détecté)", () => {
    // Crée un dir réel pour stat() owner.
    const dir = mkdtempSync(join(tmpdir(), "boby-sb-user-"));
    try {
      const args = buildDockerArgs(baseOpts({ worktreePath: dir }));
      const uIdx = args.indexOf("--user");
      assert.notEqual(uIdx, -1, "--user doit être présent pour un dir existant");
      assert.match(args[uIdx + 1], /^[0-9]+:[0-9]+$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passe --user 0:0 pour mode rootless (override explicite)", () => {
    const args = buildDockerArgs(baseOpts({ user: "rootless" }));
    const uIdx = args.indexOf("--user");
    assert.equal(args[uIdx + 1], "0:0");
  });

  it("respecte un --user littéral (legacy)", () => {
    const args = buildDockerArgs(baseOpts({ user: "1500:1500" }));
    const uIdx = args.indexOf("--user");
    assert.equal(args[uIdx + 1], "1500:1500");
  });

  it("omet --user si user:null (image décide)", () => {
    const args = buildDockerArgs(baseOpts({ user: null }));
    assert.equal(args.indexOf("--user"), -1);
  });

  it("refuse un user spec malformé (anti-flag-injection)", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ user: "0:0 --privileged" })),
      /user invalide/,
    );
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
      /profile (inconnu|invalide)/,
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

  it("ne monte JAMAIS d'autres paths que le worktree + gitdir (jamais le docker.sock)", () => {
    const args = buildDockerArgs(baseOpts({ gitdirMount: null }));
    const vIndices = args
      .map((a, i) => (a === "-v" ? i : -1))
      .filter((i) => i !== -1);
    assert.equal(vIndices.length, 1, "un seul bind-mount par défaut");
    // Pas de --mount, pas de docker socket monté.
    assert.equal(args.indexOf("--mount"), -1);
    for (const a of args) {
      assert.ok(
        !/docker\.sock/.test(a),
        `bind-mount du docker socket interdit (trouvé : ${a})`,
      );
    }
  });

  it("mount RO du gitdir si fourni explicitement (audit Gemini P1 nuit 22-mai)", () => {
    // Plus d'auto-détection : seul un composant trusted (worktree.ts qui
    // connaît BOBY_REPO_ROOT) peut passer gitdirMount. Évite le path
    // traversal via .git forgé par un agent compromis.
    const root = mkdtempSync(join(tmpdir(), "boby-sb-gitdir-"));
    const repoGit = join(root, "repo", ".git");
    mkdirSync(repoGit, { recursive: true });
    const wt = join(root, "wt");
    mkdirSync(wt, { recursive: true });
    try {
      const args = buildDockerArgs(
        baseOpts({ worktreePath: wt, gitdirMount: repoGit }),
      );
      const vIndices = args
        .map((a, i) => (a === "-v" ? i : -1))
        .filter((i) => i !== -1);
      assert.equal(vIndices.length, 2, "deux mounts attendus (worktree + gitdir explicite)");
      const gitdirMountSpec = args[vIndices[1] + 1];
      assert.ok(gitdirMountSpec.endsWith(":ro"), "gitdir mount doit être RO");
      assert.ok(gitdirMountSpec.includes(repoGit));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("PAS de mount auto même si le worktree a un .git forgé (audit Gemini P1)", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-sb-noauto-"));
    const wt = join(root, "wt");
    mkdirSync(wt, { recursive: true });
    // Un agent compromis a écrit un .git malveillant.
    writeFileSync(join(wt, ".git"), "gitdir: /root/.doppler/secrets/.git/worktrees/x\n");
    try {
      const args = buildDockerArgs(baseOpts({ worktreePath: wt }));
      const vIndices = args
        .map((a, i) => (a === "-v" ? i : -1))
        .filter((i) => i !== -1);
      // Un SEUL mount : le worktree. Pas de leak du gitdir forgé.
      assert.equal(vIndices.length, 1, "un seul mount attendu — pas d'auto-détection");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un gitdirMount avec ':' (injection)", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ gitdirMount: "/etc:rw" })),
      /":"/,
    );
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
