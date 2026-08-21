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
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, test } from "node:test";

import {
  assertKeyDirOutsideWorktree,
  buildCageEnv,
  dockerClientEnv,
  buildDockerArgs,
  isDockerAvailable,
  runInSandbox,
  sandboxResultMayImport,
  securityOptionsAreRootless,
  toSpawnResult,
  type SandboxRunOptions,
} from "./docker-sandbox.ts";
import { releaseSandboxLifecycleRuntimeLock } from "./sandbox_lifecycle.ts";
import {
  getSandboxLifecycleState,
  resetSandboxLifecycleForTests,
} from "./sandbox_lifecycle.ts";

const TEST_RUNTIME_ROOT = mkdtempSync(join(tmpdir(), "boby-docker-runtime-"));
const PRIOR_RUNTIME_ENV = {
  result: process.env.BOBY_SANDBOX_RESULT_DIR,
  key: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR,
  journal: process.env.BOBY_SANDBOX_RUNTIME_DIR,
};
process.env.BOBY_SANDBOX_RESULT_DIR = join(TEST_RUNTIME_ROOT, "sandbox-results");
process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR = join(TEST_RUNTIME_ROOT, "sandbox-gw-tmp");
process.env.BOBY_SANDBOX_RUNTIME_DIR = join(TEST_RUNTIME_ROOT, "sandbox-runtime");
after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  if (PRIOR_RUNTIME_ENV.result === undefined) delete process.env.BOBY_SANDBOX_RESULT_DIR;
  else process.env.BOBY_SANDBOX_RESULT_DIR = PRIOR_RUNTIME_ENV.result;
  if (PRIOR_RUNTIME_ENV.key === undefined) delete process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR;
  else process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR = PRIOR_RUNTIME_ENV.key;
  if (PRIOR_RUNTIME_ENV.journal === undefined) delete process.env.BOBY_SANDBOX_RUNTIME_DIR;
  else process.env.BOBY_SANDBOX_RUNTIME_DIR = PRIOR_RUNTIME_ENV.journal;
  rmSync(TEST_RUNTIME_ROOT, { recursive: true, force: true });
});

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

test("client Docker reçoit un env minimal sans secrets et rootless est parsé exactement", () => {
  const env = dockerClientEnv({
    PATH: "/bin",
    HOME: "/tmp/home",
    DOCKER_HOST: "unix:///run/user/1000/docker.sock",
    XDG_RUNTIME_DIR: "/run/user/1000",
    OPENAI_API_KEY: "must-not-leak",
    ANTHROPIC_API_KEY: "must-not-leak",
  });
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/tmp/home",
    DOCKER_HOST: "unix:///run/user/1000/docker.sock",
    XDG_RUNTIME_DIR: "/run/user/1000",
  });
  assert.equal(securityOptionsAreRootless('["name=seccomp","name=rootless"]'), true);
  assert.equal(securityOptionsAreRootless('["name=seccomp","notrootless"]'), false);
  assert.equal(securityOptionsAreRootless('["name=rootless-evil"]'), false);
  assert.equal(securityOptionsAreRootless("not json rootless"), false);
});

function baseOpts(over: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: WORKTREE,
    workspaceMode: "ro",
    command: "echo",
    args: ["hello"],
    ...over,
  };
}

describe("egressGateway — durcissements brique 4 (audit Codex)", () => {
  it("assertKeyDirOutsideWorktree : racine dédiée canonique, jamais sous un worktree", () => {
    const root = mkdtempSync(join(tmpdir(), "wt-guard-"));
    const wt = join(root, "current");
    const keyRoot = join(root, "sandbox-gw-tmp");
    const priorWorktreeRoot = process.env.BOBY_WORKTREE_DIR;
    try {
      mkdirSync(wt);
      assert.throws(
        () => assertKeyDirOutsideWorktree(join(wt, "sub", ".gw"), wt, join(wt, "sub", ".gw")),
        /sous aucune racine de worktrees|trop large/,
      );
      assert.throws(
        () => assertKeyDirOutsideWorktree(wt, wt, wt),
        /sous aucune racine de worktrees|trop large/,
      );
      assert.throws(
        () => assertKeyDirOutsideWorktree("/", wt, "/"),
        /nom dédié|trop large/,
      );
      assert.match(assertKeyDirOutsideWorktree(keyRoot, wt, keyRoot), /sandbox-gw-tmp$/);

      // Un parent symlinké vers le worktree ne permet pas d'y créer ensuite la clé.
      const alias = join(root, "alias-current");
      symlinkSync(wt, alias, "dir");
      assert.throws(
        () => assertKeyDirOutsideWorktree(join(alias, "new", ".gw"), wt, keyRoot),
        /racine .*dédiée/,
      );

      // La clé ne peut pas non plus tomber sous le worktree d'un AUTRE job.
      const jobsRoot = join(root, "jobs");
      const other = join(jobsRoot, "other-job");
      mkdirSync(other, { recursive: true });
      process.env.BOBY_WORKTREE_DIR = jobsRoot;
      assert.throws(
        () => assertKeyDirOutsideWorktree(join(other, "keys"), wt, join(other, "keys")),
        /sous aucune racine de worktrees/,
      );
    } finally {
      if (priorWorktreeRoot === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = priorWorktreeRoot;
      rmSync(root, { recursive: true, force: true });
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
    assert.ok(args.includes("--pull=never"), "image locale seulement, aucun pull implicite");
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

  it("scelle l'écriture dans un tmpfs borné et ne monte jamais le worktree hôte en RW", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-sealed-args-"));
    const patch = join(root, "patch");
    const manifest = join(root, "manifest.json");
    const source = join(root, "source.tar");
    writeFileSync(patch, "");
    writeFileSync(manifest, "");
    writeFileSync(source, "archive");
    try {
      const args = buildDockerArgs(baseOpts({
        workspaceMode: "rw",
        user: "rootless",
        sealedWorkspace: {
          sourceArchivePath: source,
          sourceArchiveSha256: "b".repeat(64),
          patchPath: patch,
          manifestPath: manifest,
          baseSha: "a".repeat(40),
        },
      }));
      const mounts = args
        .map((arg, index) => arg === "-v" ? args[index + 1] : null)
        .filter((value): value is string => value !== null);
      assert.ok(mounts.includes(`${source}:/run/boby-source.tar:ro`));
      assert.ok(mounts.includes(`${patch}:/run/boby-workspace.patch:rw`));
      assert.ok(mounts.includes(`${manifest}:/run/boby-workspace-manifest.json:rw`));
      assert.ok(!mounts.some((mount) => mount.startsWith(`${WORKTREE}:`)));
      assert.ok(!mounts.some((mount) => mount === `${WORKTREE}:/workspace:rw`));
      assert.ok(args.includes("/workspace:rw,exec,nosuid,nodev,size=256m,nr_inodes=50000,mode=0755"));
      assert.ok(args.includes("/control:rw,nosuid,nodev,size=256m,nr_inodes=50000,mode=0700"));
      assert.ok(args.includes("/usr/local/bin/boby-workspace-supervisor"));
      for (const cap of ["CHOWN", "SETUID", "SETGID", "SETPCAP", "KILL"]) {
        assert.ok(args.includes(`--cap-add=${cap}`));
      }
      assert.ok(args.includes("--ulimit=fsize=34603008:34603008"));
      assert.ok(args.includes("/tmp:rw,nosuid,nodev,exec,size=64m,nr_inodes=8000,mode=1777"));
      const wIdx = args.indexOf("-w");
      assert.equal(args[wIdx + 1], "/workspace");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse une écriture sans courier scellé", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ workspaceMode: "rw", user: "rootless" })),
      /courier scellé/,
    );
  });

  it("refuse un writer qui ne lance pas le superviseur root du userns", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ workspaceMode: "rw", user: null })),
      /superviseur RW exige/,
    );
  });

  it("peut monter le worktree en lecture seule pour la contre-revue", () => {
    const args = buildDockerArgs(baseOpts({ workspaceMode: "ro" }));
    const mounts = args
      .map((arg, index) => arg === "-v" ? args[index + 1] : null)
      .filter(Boolean);
    assert.ok(mounts.includes(`${WORKTREE}:/workspace:ro`));
  });

  it("refuse un workspaceMode forgé", () => {
    assert.throws(
      () => buildDockerArgs(baseOpts({ workspaceMode: "rw,delegated" as "rw" })),
      /workspaceMode invalide/,
    );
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
      // Le worktree et son FICHIER .git en RO. Le chemin forgé contenu dans ce
      // fichier n'est jamais monté : aucun dossier sensible n'est exposé.
      assert.equal(vIndices.length, 2, "worktree + fichier .git RO attendus");
      assert.equal(args[vIndices[1] + 1], `${join(wt, ".git")}:/workspace/.git:ro`);
      assert.ok(!args.some((arg) => arg.includes("/root/.doppler")));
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
    if (dockerStatus.useSudo) {
      console.log("[skip] test d'intégration interdit via sudo");
      return;
    }
    if (!dockerStatus.binary) {
      console.log("[skip] chemin du binaire Docker non résolu");
      return;
    }
    const inspect = spawnSync(
      dockerStatus.binary,
      ["image", "inspect", "busybox:latest"],
      { env: dockerClientEnv(), encoding: "utf8" },
    );
    if (inspect.status !== 0) {
      console.log("[skip] image busybox:latest absente localement — aucun pull autorisé");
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
        workspaceMode: "ro",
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

  it("scelle un writer rootless, tue ses daemons et importe seulement son courier", async () => {
    const required = process.env.BOBY_REQUIRE_SEALED_DOCKER_SMOKE === "1";
    const image = process.env.BOBY_SEALED_SMOKE_IMAGE?.trim() || "boby/sandbox-agent-claude:v1";
    const unavailable = (reason: string) => {
      if (required) throw new Error(`smoke cage scellée obligatoire: ${reason}`);
      console.log(`[skip] smoke cage scellée : ${reason}`);
    };
    if (!dockerStatus.available || dockerStatus.useSudo || !dockerStatus.binary) {
      unavailable(dockerStatus.reason ?? "Docker rootless indisponible");
      return;
    }
    const inspect = spawnSync(dockerStatus.binary, ["image", "inspect", image], {
      env: dockerClientEnv(),
      encoding: "utf8",
    });
    if (inspect.status !== 0) {
      unavailable(`image locale absente (${image})`);
      return;
    }

    const root = mkdtempSync(join(tmpdir(), "boby-sealed-docker-smoke-"));
    const repo = join(root, "repo");
    const resultRoot = process.env.BOBY_SANDBOX_RESULT_DIR!;
    mkdirSync(repo);
    const runGit = (args: readonly string[]) => {
      const result = spawnSync("/usr/bin/git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          HOME: join(root, "home"),
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      });
      assert.equal(result.status, 0, result.stderr);
    };
    try {
      runGit(["init", "-q", "--object-format=sha256", "-b", "main"]);
      runGit(["config", "user.name", "Boby Smoke"]);
      runGit(["config", "user.email", "boby-smoke@invalid"]);
      writeFileSync(join(repo, "tracked.txt"), "before\n");
      writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
      writeFileSync(join(repo, "ignored.txt"), "tracked despite ignore\n");
      writeFileSync(join(repo, "binary.bin"), Buffer.from([0, 1, 2, 3]));
      writeFileSync(join(repo, ":!normal.txt"), "literal pathspec\n");
      runGit(["add", "tracked.txt", ".gitignore", "binary.bin", "./:!normal.txt"]);
      runGit(["add", "-f", "ignored.txt"]);
      runGit(["commit", "-q", "-m", "base"]);
      const result = await runInSandbox({
        dockerBin: dockerStatus.binary,
        noSudo: true,
        requireRootless: true,
        imageTag: image,
        worktreePath: repo,
        workspaceMode: "rw",
        user: "rootless",
        command: "bash",
        args: ["-lc", [
          "test \"$(id -u)\" = 65532",
          "awk '/^Cap(Eff|Prm|Amb):/ { if ($2 !~ /^0+$/) exit 1; seen++ } END { if (seen != 3) exit 1 }' /proc/self/status",
          "test ! -w /run/boby-source.tar",
          "test ! -w /run/boby-workspace.patch",
          "test ! -w /control",
          "node --version > toolchain.txt",
          "npm --version >> toolchain.txt",
          "python3 --version >> toolchain.txt 2>&1",
          "rg --version | head -1 >> toolchain.txt",
          "printf 'after\\n' > tracked.txt",
          "printf '\\000\\377\\001\\002' > binary.bin",
          "printf '#!/bin/sh\\necho exec-ok\\n' > executable.sh",
          "chmod 0755 executable.sh",
          "./executable.sh > executed.txt",
          "{ sh -c 'trap \"\" TERM; sleep 60' & daemon_pid=$!; kill -0 \"$daemon_pid\"; }",
        ].join(" && ")],
        env: {
          HOME: "/tmp/agent-home",
          XDG_CONFIG_HOME: "/tmp/agent-home/.config",
          XDG_CACHE_HOME: "/tmp/agent-home/.cache",
        },
        timeoutMs: 60_000,
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.cancelled, false);
      assert.equal(result.timedOut, false);
      assert.equal(readFileSync(join(repo, "tracked.txt"), "utf8"), "after\n");
      assert.equal(readFileSync(join(repo, "ignored.txt"), "utf8"), "tracked despite ignore\n");
      assert.equal(readFileSync(join(repo, "binary.bin")).toString("hex"), "00ff0102");
      assert.equal(readFileSync(join(repo, ":!normal.txt"), "utf8"), "literal pathspec\n");
      assert.match(readFileSync(join(repo, "toolchain.txt"), "utf8"), /v22\.|Python 3\.|ripgrep/);
      assert.equal(readFileSync(join(repo, "executed.txt"), "utf8"), "exec-ok\n");
      const executableMode = statSync(join(repo, "executable.sh")).mode & 0o777;
      assert.equal(executableMode & 0o111, 0o111);
      assert.equal(executableMode & 0o002, 0);
      assert.equal(existsSync(join(resultRoot, "active")), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("une fixture SIGKILL du client Docker taint le runtime et conserve son journal", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "boby-docker-sigkill-"));
  const fakeDocker = join(fixture, "docker-fixture.sh");
  const worktree = join(fixture, "worktree");
  const daemonRoot = join(fixture, "boby-docker");
  const dataRoot = join(fixture, "data");
  const socketPath = join(daemonRoot, "docker.sock");
  const epochFile = join(daemonRoot, "epoch.ready");
  mkdirSync(worktree);
  mkdirSync(daemonRoot, { mode: 0o700 });
  mkdirSync(dataRoot, { mode: 0o700 });
  writeFileSync(fakeDocker, [
    "#!/bin/sh",
    "if [ \"$1\" = version ]; then printf '27.0.0\\n'; exit 0; fi",
    "if [ \"$1\" = info ]; then",
    "  case \"$3\" in",
    "    *SecurityOptions*) printf '[\"name=rootless\"]\\n' ;;",
    "    *ID*) printf '\"daemon-fixture-1234\"\\n' ;;",
    "  esac",
    "  exit 0",
    "fi",
    "if [ \"$1\" = ps ]; then exit 0; fi",
    "if [ \"$1\" = network ] && [ \"$2\" = ls ]; then exit 0; fi",
    "if [ \"$1\" = run ]; then kill -KILL $$; fi",
    "exit 0",
    "",
  ].join("\n"));
  chmodSync(fakeDocker, 0o700);
  const priorBoundaryEnv = Object.fromEntries([
    "DOCKER_HOST", "BOBY_DOCKER_REQUIRE_DEDICATED", "BOBY_DOCKER_SOCKET_PATH",
    "BOBY_DOCKER_DATA_ROOT", "BOBY_DOCKER_EPOCH_FILE",
  ].map((key) => [key, process.env[key]]));
  process.env.DOCKER_HOST = `unix://${socketPath}`;
  process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "1";
  process.env.BOBY_DOCKER_SOCKET_PATH = socketPath;
  process.env.BOBY_DOCKER_DATA_ROOT = dataRoot;
  process.env.BOBY_DOCKER_EPOCH_FILE = epochFile;
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: "a".repeat(32),
    engine_id: "daemon-fixture-1234",
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(process.env.DOCKER_HOST).digest("hex"),
  })}\n`, { mode: 0o600 });
  try {
    await assert.rejects(
      runInSandbox({
        profile: "saas-test",
        worktreePath: worktree,
        workspaceMode: "ro",
        command: "true",
        args: [],
        dockerBin: fakeDocker,
        noSudo: true,
        requireRootless: true,
        timeoutMs: 10_000,
      }),
      /sans preuve causale/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
    const journals = readdirSync(process.env.BOBY_SANDBOX_RUNTIME_DIR!)
      .filter((name) => /^[a-f0-9]{32}\.json$/.test(name));
    assert.equal(journals.length, 1);
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();
    for (const [key, value] of Object.entries(priorBoundaryEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(fixture, { recursive: true, force: true });
  }
});

describe("docker-sandbox.toSpawnResult", () => {
  it("convertit en shape SpawnResult (drop invocation)", () => {
    const r = toSpawnResult({
      exitCode: 0,
      signal: null,
      error: null,
      timedOut: false,
      cancelled: false,
      transportUnknown: false,
      transportUnknownKind: null,
      stdout: "out",
      stderr: "err",
      invocation: "docker run ...",
      workspaceChanged: true,
    });
    assert.equal(r.exitCode, 0);
    assert.equal(r.stdout, "out");
    assert.equal(r.stderr, "err");
    assert.equal(r.workspaceChanged, true);
    assert.equal((r as { invocation?: string }).invocation, undefined);
  });
});

describe("docker-sandbox import boundary", () => {
  const success = {
    exitCode: 0,
    signal: null,
    error: null,
    timedOut: false,
    cancelled: false,
    transportUnknown: false,
    transportUnknownKind: null,
    stdout: "",
    stderr: "",
    invocation: "docker run fixture",
  } as const;

  it("n'autorise que le succès causalement connu", () => {
    assert.equal(sandboxResultMayImport(success), true);
    assert.equal(sandboxResultMayImport({ ...success, exitCode: 1 }), false);
    assert.equal(sandboxResultMayImport({ ...success, signal: "SIGKILL" }), false);
    assert.equal(sandboxResultMayImport({ ...success, error: new Error("ENOENT") }), false);
    assert.equal(sandboxResultMayImport({ ...success, timedOut: true }), false);
    assert.equal(sandboxResultMayImport({ ...success, cancelled: true }), false);
    assert.equal(sandboxResultMayImport({
      ...success,
      transportUnknown: true,
      transportUnknownKind: "docker-client-reserved-status",
    }), false);
  });
});
