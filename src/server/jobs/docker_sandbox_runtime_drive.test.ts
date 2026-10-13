// Parcours complet de `runInSandbox` sans daemon Docker.
//
// FRONTIÈRE : aucun daemon n'est joignable ici. Le client Docker est le binaire
// factice de `test_helpers/fake_docker_client.ts` et `DOCKER_HOST` désigne un
// socket dédié INEXISTANT sous la racine privée du test. Aucune socket partagée
// (`/run/user/*/docker.sock`, `/run/user/*/boby-docker/docker.sock`) n'est
// ouverte ni mutée : le client factice n'ouvre aucune connexion.
//
// Ce que ces cas prouvent, et qu'aucun test pur ne peut prouver : l'ORDRE et
// les EFFETS du runtime — liaison au daemon, passage du prompt par stdin,
// montage puis démontage du gateway, cap mémoire du flux, escalade
// SIGTERM→SIGKILL sur timeout et sur annulation, et refus fail-closed dès que
// le transport ou l'import devient ambigu.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

import {
  runInSandbox,
  toSpawnResult,
} from "./docker-sandbox.ts";
import {
  getSandboxLifecycleState,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
} from "./sandbox_lifecycle.ts";
import { SealedWorkspaceImportError } from "./sealed_workspace.ts";
import {
  createFakeDockerBoundary,
  fakeDockerScript,
  FAKE_CAGE_MARKER,
  type FakeDockerBoundary,
  // BROUILLON : destination finale
  // src/server/jobs/test_helpers/fake_docker_client.ts (import relatif
  // "./test_helpers/fake_docker_client.ts").
} from "./test_helpers/fake_docker_client.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

let hx: FakeDockerBoundary;
let worktree: string;
let keyDir: string;
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  process.env[key] = value;
}

before(() => {
  hx = createFakeDockerBoundary("boby-drive-");
  worktree = join(hx.root, "repo");
  mkdirSync(worktree, { mode: 0o755 });
  writeFileSync(join(worktree, "fichier.txt"), "contenu\n");
  const roots: Record<string, string> = {};
  for (const [key, name] of [
    ["BOBY_SANDBOX_RESULT_DIR", "sandbox-results"],
    ["BOBY_SANDBOX_GATEWAY_KEY_DIR", "sandbox-gw-tmp"],
    ["BOBY_SANDBOX_RUNTIME_DIR", "sandbox-runtime"],
  ] as const) {
    const path = join(hx.root, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    setEnv(key, path);
    roots[name] = path;
  }
  keyDir = roots["sandbox-gw-tmp"]!;
  setEnv("BOBY_DOCKER_REQUIRE_DEDICATED", "1");
  setEnv("DOCKER_HOST", hx.dockerHost);
  setEnv("BOBY_DOCKER_SOCKET_PATH", hx.socket);
  setEnv("BOBY_DOCKER_EPOCH_FILE", hx.epochFile);
  setEnv("BOBY_DOCKER_DATA_ROOT", hx.dataRoot);
});

after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (hx) rmSync(hx.root, { recursive: true, force: true });
});

beforeEach(() => {
  // Chaque cas repart d'un runtime « ready » : une taint est irréversible par
  // construction, c'est justement ce que les cas d'échec prouvent.
  resetSandboxLifecycleForTests();
  hx.setMode("ok");
  rmSync(`${hx.cfg}.n`, { force: true });
  rmSync(`${hx.cfg}.stopped`, { force: true });
  chmodSync(hx.dockerBin, 0o755);
});

function cage(overrides: Record<string, unknown> = {}) {
  return {
    worktreePath: worktree,
    workspaceMode: "ro" as const,
    command: "/bin/sh",
    args: ["-c", "echo ok"],
    dockerBin: hx.dockerBin,
    noSudo: true,
    ...overrides,
  };
}

describe("runInSandbox — parcours nominal sur client factice", () => {
  it("passe le prompt par stdin, capture les sorties et prouve le nettoyage", LINUX_FLOCK, async () => {
    // Aucun timeoutMs : le défaut de 5 minutes s'applique et ne doit pas
    // écourter une cage qui répond immédiatement.
    const result = await runInSandbox(cage({ stdin: "prompt-externe-confidentiel\n" }));
    assert.equal(result.exitCode, 0);
    assert.equal(result.signal, null);
    assert.equal(result.error, null);
    assert.equal(result.timedOut, false);
    assert.equal(result.cancelled, false);
    assert.equal(result.transportUnknown, false);
    assert.equal(result.transportUnknownKind, null);
    assert.equal(result.stderr.trim(), "cage-stderr");
    // Le prompt est arrivé DANS la cage par stdin…
    assert.equal(result.stdout, `${FAKE_CAGE_MARKER}\nprompt-externe-confidentiel\n`);
    // …et jamais par l'argv, qui est journalisé dans l'audit.
    assert.equal(result.invocation.includes("prompt-externe-confidentiel"), false);
    assert.match(result.invocation, / -i /);
    // L'invocation auditée porte le cidfile (sans lui, timeout et annulation ne
    // pourraient tuer que le client local, jamais le conteneur) et le nom de
    // cage lié à l'identité du run.
    assert.match(result.invocation, / --cidfile \S+\/cid /);
    assert.match(result.invocation, / --name boby-sbox-[a-f0-9]{32} /);
    assert.match(result.invocation, / --network=none /);
    // Workspace RO : aucun courier, donc aucune preuve d'écriture hôte.
    assert.equal(result.workspaceChanged, undefined);
    assert.equal(toSpawnResult(result).exitCode, 0);
    // Fin intégralement prouvée : le runtime reste ouvert pour un run suivant.
    assert.equal(getSandboxLifecycleState(), "ready");
  });

  it("borne la mémoire du flux tout en laissant passer les observateurs", LINUX_FLOCK, async () => {
    hx.setMode("big");
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    const result = await runInSandbox(cage({
      onStdout: (chunk: string) => {
        outChunks.push(chunk);
        // Un observateur qui jette ne doit jamais casser la cage ni la capture.
        throw new Error("observateur hostile");
      },
      onStderr: (chunk: string) => {
        errChunks.push(chunk);
        throw new Error("observateur hostile");
      },
    }));
    assert.equal(result.exitCode, 0);
    // Les observateurs ont bien vu passer le flux complet…
    assert.ok(outChunks.join("").length > 200_000);
    assert.ok(errChunks.join("").length > 200_000);
    // …mais le buffer conservé est capé sous 2×64 KiB, et c'est la QUEUE qui
    // est gardée (le marqueur final doit survivre à la troncature).
    assert.ok(result.stdout.length <= 128 * 1024, String(result.stdout.length));
    assert.ok(result.stdout.length >= 64 * 1024, String(result.stdout.length));
    assert.ok(result.stderr.length <= 128 * 1024, String(result.stderr.length));
    assert.ok(result.stderr.length >= 64 * 1024, String(result.stderr.length));
    assert.equal(result.stdout.trim().endsWith(FAKE_CAGE_MARKER), true);
    assert.equal(result.stderr.trim().endsWith(FAKE_CAGE_MARKER), true);
    assert.equal(getSandboxLifecycleState(), "ready");
  });
});

describe("runInSandbox — câblage egress souverain", () => {
  it("injecte l'URL gateway et un token factice, jamais la vraie clé", LINUX_FLOCK, async () => {
    const result = await runInSandbox(cage({
      env: {
        ANTHROPIC_API_KEY: "sk-ant-vraie-cle-ne-doit-jamais-entrer",
        BOBY_JOB_ID: "job-42",
      },
      egressGateway: {
        apiKey: "sk-ant-vraie-cle-ne-doit-jamais-entrer",
        keyDir,
        maxRequests: 7,
      },
    }));
    assert.equal(result.exitCode, 0);
    // La vraie clé n'apparaît nulle part dans l'argv de la cage.
    assert.equal(result.invocation.includes("sk-ant-vraie-cle"), false);
    // La cage reçoit l'URL du sidecar et un token de run factice.
    assert.match(result.invocation, /-e ANTHROPIC_BASE_URL=http:\/\/boby-sgw-[a-z0-9-]+-gw:8791/);
    assert.match(result.invocation, /-e ANTHROPIC_API_KEY /);
    assert.doesNotMatch(result.invocation, /(?:ANTHROPIC_API_KEY|BOBY_AUTH_GATEWAY_TOKEN)=/);
    // La config non secrète est préservée, le réseau devient le réseau interne.
    assert.match(result.invocation, /-e BOBY_JOB_ID=job-42/);
    assert.match(result.invocation, / --network=boby-sgw-[a-z0-9-]+-int /);
    // Teardown prouvé : plus aucun fichier-clé du run sous la racine dédiée.
    assert.deepEqual(readdirSync(keyDir).filter((name) => name.startsWith("sgw-")), []);
    assert.equal(getSandboxLifecycleState(), "ready");
  });

  it("refuse la cage quand le daemon ne prouve pas son mode rootless", LINUX_FLOCK, async () => {
    hx.setMode("rootful");
    await assert.rejects(
      () => runInSandbox(cage({ requireRootless: true })),
      /runInSandbox: daemon Docker rootless requis/,
    );
    // Refus AVANT toute ressource : le runtime n'est pas tainté, seulement
    // dégradé par la lease libérée sans preuve de fin.
    assert.equal(getSandboxLifecycleState(), "degraded");
  });

  it("accepte la cage quand le daemon prouve son mode rootless", LINUX_FLOCK, async () => {
    const result = await runInSandbox(cage({ requireRootless: true }));
    assert.equal(result.exitCode, 0);
    assert.equal(getSandboxLifecycleState(), "ready");
  });
});

describe("runInSandbox — extinction dure de la cage", () => {
  it("annule container-first et laisse le client Docker conclure causalement", LINUX_FLOCK, async () => {
    hx.setMode("cooperative");
    const controller = new AbortController();
    const pending = runInSandbox(cage({ signal: controller.signal, timeoutMs: 30_000 }));
    setTimeout(() => controller.abort(new Error("arrêt contrôlé")), 200);
    const result = await pending;
    assert.equal(result.exitCode, 143);
    assert.equal(result.cancelled, true);
    assert.equal(result.transportUnknown, false);
    assert.equal(result.transportUnknownKind, null);
    assert.equal(getSandboxLifecycleState(), "ready");
  });

  it("escalade SIGTERM puis SIGKILL au timeout et refuse tout résultat", LINUX_FLOCK, async () => {
    hx.setMode("hang");
    const started = Date.now();
    await assert.rejects(
      () => runInSandbox(cage({ timeoutMs: 300 })),
      // Transport devenu ambigu : le nettoyage ne peut plus être prouvé, donc
      // aucun résultat ne franchit la frontière.
      /sans preuve causale/,
    );
    const elapsed = Date.now() - started;
    // La cage ignore SIGTERM : seule l'escalade SIGKILL (1s après) la termine.
    assert.ok(elapsed >= 1_300, `terminé trop tôt (${elapsed}ms)`);
    assert.ok(elapsed < 20_000, `escalade SIGKILL absente (${elapsed}ms)`);
    assert.equal(getSandboxLifecycleState(), "tainted");
  });

  it("escalade SIGTERM puis SIGKILL à l'annulation coopérative", LINUX_FLOCK, async () => {
    hx.setMode("hang");
    const controller = new AbortController();
    const started = Date.now();
    const pending = runInSandbox(cage({ signal: controller.signal, timeoutMs: 30_000 }));
    setTimeout(() => controller.abort(new Error("arrêt demandé")), 200);
    await assert.rejects(pending, /sans preuve causale/);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 1_200, `terminé trop tôt (${elapsed}ms)`);
    assert.ok(elapsed < 20_000, `escalade SIGKILL absente (${elapsed}ms)`);
    assert.equal(getSandboxLifecycleState(), "tainted");
  });

  it("réessaie le nettoyage et démonte le gateway quand la première preuve manque", LINUX_FLOCK, async () => {
    // Les deux premières listes exhibent une ressource dont l'identité ne peut
    // pas être prouvée : le nettoyage du run échoue, mais le finally doit le
    // rejouer, démonter le gateway UNE fois, et l'échec doit rester visible.
    hx.setMode("cleanfail");
    await assert.rejects(
      () => runInSandbox(cage({
        egressGateway: { apiKey: "sk-ant-x", keyDir },
      })),
      /sandbox lifecycle: inspect Docker vide/,
    );
    // Le second nettoyage a prouvé l'absence de ressource : la fin est propre,
    // le runtime reste ouvert (aucune ambiguïté de transport).
    assert.equal(getSandboxLifecycleState(), "ready");
    // Le fichier-clé du gateway a bien été détruit par le teardown rejoué.
    assert.deepEqual(readdirSync(keyDir).filter((name) => name.startsWith("sgw-")), []);
  });

  it("traite la disparition du client entre validation et lancement comme inconnue", LINUX_FLOCK, async () => {
    // Le client devient inexécutable juste après la validation de disponibilité
    // (dernière commande du câblage gateway). Le lancement de la cage échoue
    // alors au spawn : rien ne prouve que le daemon n'a pas déjà créé la cage.
    hx.setMode("vanish");
    await assert.rejects(
      () => runInSandbox(cage({
        egressGateway: { apiKey: "sk-ant-x", keyDir },
      })),
      /sans preuve causale/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
  });
});

describe("runInSandbox — courier scellé du workspace en écriture", () => {
  it("refuse l'import quand la cage n'a produit aucun manifeste", LINUX_FLOCK, async () => {
    // `workspaceMode` omis : le défaut est « rw », donc un courier scellé est
    // préparé depuis un dépôt Git propre. La cage factice ne produit rien : la
    // frontière d'import doit refuser et NE PAS effacer le courier (sans quoi
    // la preuve d'écriture hôte disparaîtrait avec lui).
    const repo = join(hx.root, "repo-rw");
    mkdirSync(repo, { mode: 0o755 });
    const git = (args: string[]) => execFileSync("/usr/bin/git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: join(hx.root, "git-home"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.name", "Boby Drive"]);
    git(["config", "user.email", "boby-drive@invalid"]);
    writeFileSync(join(repo, "suivi.txt"), "base\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "base"]);

    await assert.rejects(
      () => runInSandbox({
        worktreePath: repo,
        command: "/bin/sh",
        args: ["-c", "true"],
        dockerBin: hx.dockerBin,
        noSudo: true,
        user: "rootless",
      }),
      /workspace scellé/,
    );
    // Le courier reste en place : rien n'est effacé tant que l'écriture hôte
    // n'est pas prouvée, et le runtime se ferme au lieu d'accepter un run.
    const active = join(process.env.BOBY_SANDBOX_RESULT_DIR!, "active");
    assert.equal(existsSync(active), true);
    assert.equal(getSandboxLifecycleState(), "degraded");
    rmSync(active, { recursive: true, force: true });
  });

  it("annule l'import d'un courier VALIDE dont l'application casse, sans toucher au worktree hôte", LINUX_FLOCK, async () => {
    // Cas complémentaire du précédent : là, la cage ne rendait AUCUN manifeste
    // et l'import échouait sur une `Error` nue — impossible de prouver un
    // rollback, donc l'écriture hôte restait indécidable. Ici la cage rend un
    // courier scellé VALIDE (manifeste v2 conforme, patch dont `git apply
    // --check` passe) dont l'APPLICATION casse : la frontière doit distinguer
    // ce refus-là, constater que le rollback est PROUVÉ, et donc conclure que
    // les fichiers hôtes sont intacts.
    const repo = join(hx.root, "repo-courier");
    mkdirSync(repo, { mode: 0o755 });
    const gitEnv = {
      PATH: "/usr/bin:/bin",
      HOME: join(hx.root, "git-home-courier"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    };
    const git = (cwd: string, args: string[]): string => execFileSync("/usr/bin/git", args, {
      cwd,
      encoding: "utf8",
      env: gitEnv,
      maxBuffer: 64 * 1024 * 1024,
    });

    // Dépôt hôte : un RÉPERTOIRE suivi `dir/` et un fichier ordinaire.
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "Boby Drive"]);
    git(repo, ["config", "user.email", "boby-drive@invalid"]);
    git(repo, ["config", "core.ignoreCase", "false"]);
    mkdirSync(join(repo, "dir"));
    writeFileSync(join(repo, "dir", "inner.txt"), "inner\n");
    writeFileSync(join(repo, "tracked.txt"), "before\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]).trim();

    // Le patch que la cage prétend rapporter : il remplace le répertoire suivi
    // `dir/` par un fichier régulier. `git apply --check` l'accepte, mais la
    // suppression de `dir/inner.txt` devient improuvable une fois appliqué.
    const clone = join(hx.root, "clone-courier");
    git(hx.root, ["clone", "-q", "--no-hardlinks", repo, clone]);
    rmSync(join(clone, "dir"), { recursive: true, force: true });
    writeFileSync(join(clone, "dir"), "iamafile\n");
    git(clone, ["add", "-A"]);
    const patch = execFileSync("/usr/bin/git", [
      "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD",
    ], { cwd: clone, encoding: "buffer", env: gitEnv, maxBuffer: 64 * 1024 * 1024 });
    rmSync(clone, { recursive: true, force: true });

    // La cage factice matérialise ce courier dans les chemins hôtes bind-montés.
    writeFileSync(`${hx.cfg}.patch`, patch);
    writeFileSync(`${hx.cfg}.manifest`, `${JSON.stringify({
      version: 2,
      base_sha: baseSha,
      patch_sha256: createHash("sha256").update(patch).digest("hex"),
      patch_bytes: patch.length,
      agent_exit: 0,
      result_entries: 2,
      result_bytes: 16,
    })}\n`);
    const original = fakeDockerScript(hx.cfg);
    writeFileSync(hx.dockerBin, courierDockerScript(hx.cfg), { mode: 0o755 });
    chmodSync(hx.dockerBin, 0o755);
    hx.setMode("courier");

    try {
      await assert.rejects(
        () => runInSandbox({
          worktreePath: repo,
          command: "/bin/sh",
          args: ["-c", "true"],
          dockerBin: hx.dockerBin,
          noSudo: true,
          user: "rootless",
        }),
        (error: Error) => {
          // C'est bien l'erreur TYPÉE du courier, et son rollback est prouvé.
          assert.ok(error instanceof SealedWorkspaceImportError, String(error));
          assert.equal((error as SealedWorkspaceImportError).rollbackProven, true);
          assert.match(error.message, /import refusé, rollback prouvé/);
          return true;
        },
      );

      // Preuve d'effet n°1 : le worktree hôte est INTACT — le répertoire suivi
      // n'a pas été remplacé par un fichier et son contenu est d'origine.
      assert.equal(lstatSync(join(repo, "dir")).isDirectory(), true);
      assert.equal(readFileSync(join(repo, "dir", "inner.txt"), "utf8"), "inner\n");
      assert.equal(readFileSync(join(repo, "tracked.txt"), "utf8"), "before\n");
      assert.equal(git(repo, ["status", "--porcelain=v1"]).trim(), "");

      // Preuve d'effet n°2 — la contre-épreuve exacte du refus typé : parce que
      // le rollback est PROUVÉ, l'écriture hôte est décidée « aucune », donc le
      // courier est détruit et le bail se ferme proprement. Le cas voisin (Error
      // nue) conserve au contraire le courier et laisse le runtime « degraded ».
      assert.equal(existsSync(join(process.env.BOBY_SANDBOX_RESULT_DIR!, "active")), false);
      assert.equal(getSandboxLifecycleState(), "ready");
    } finally {
      writeFileSync(hx.dockerBin, original, { mode: 0o755 });
      chmodSync(hx.dockerBin, 0o755);
      rmSync(`${hx.cfg}.patch`, { force: true });
      rmSync(`${hx.cfg}.manifest`, { force: true });
    }
  });
});

/**
 * Variante du client factice partagé : mode « courier » en plus, qui recopie un
 * patch et un manifeste préparés dans les chemins HÔTES bind-montés par la cage
 * RW (`-v <hôte>:/run/boby-workspace.patch:rw`). Tous les autres modes sont
 * rigoureusement ceux de `fakeDockerScript` — la variante est obtenue par
 * insertion, sans réécriture.
 */
function courierDockerScript(cfgPath: string): string {
  const anchor = '    case "$mode" in\n      big)';
  const courier = [
    '    case "$mode" in',
    "      courier)",
    '        patch_host=""; manifest_host=""',
    '        for a in "$@"; do',
    '          case "$a" in',
    '            *:/run/boby-workspace.patch:rw) patch_host="${a%%:/run/boby-workspace.patch:rw}" ;;',
    '            *:/run/boby-workspace-manifest.json:rw) manifest_host="${a%%:/run/boby-workspace-manifest.json:rw}" ;;',
    "          esac",
    "        done",
    "        cat >/dev/null",
    '        [ -n "$patch_host" ] || exit 90',
    '        [ -n "$manifest_host" ] || exit 91',
    `        cp ${cfgPath}.patch "$patch_host" || exit 92`,
    `        cp ${cfgPath}.manifest "$manifest_host" || exit 93`,
    "        exit 0 ;;",
    "      big)",
  ].join("\n");
  const script = fakeDockerScript(cfgPath);
  if (!script.includes(anchor)) throw new Error("ancre du client factice introuvable");
  return script.replace(anchor, courier);
}
