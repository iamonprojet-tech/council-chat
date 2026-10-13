/**
 * Frontière daemon dédié — contrat de production ET frontière de test injectée.
 *
 * La frontière PRODUCTION (`sandboxDockerDaemonBoundaryFromEnv`) n'est jamais
 * élargie ici : elle continue d'exiger un socket sous `/boby-docker/` et un
 * epoch cohérent. Le daemon éphémère de build/test vit sous
 * `/run/user/<uid>/boby-build-test/<nonce>/` et est donc REFUSÉ par cette
 * frontière — il n'entre que par le point d'injection produit existant
 * (`daemon`, validé par `resolveDaemonBoundary`). Aucun repli sur `process.env`
 * ne contourne la frontière de production.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  initializeSandboxLifecycleRuntime,
  probeSandboxLifecycleResidues,
  reconcileSandboxLifecycleResidues,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  sandboxDockerDaemonBoundaryFromEnv,
} from "./sandbox_lifecycle.ts";

afterEach(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
});

const UID = typeof process.getuid === "function" ? process.getuid() : -1;
const ENGINE_ID = "boby-build-test-engine-0001";
const INVOCATION = "1234567890abcdef1234567890abcdef";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Racine jetable ; le socket n'a pas besoin d'exister pour valider la frontière. */
function productionShapedEnv(root: string, overrides: Record<string, string> = {}) {
  const socket = join(root, "boby-docker", "docker.sock");
  const dataRoot = join(root, "data");
  const epochFile = join(root, "epoch.json");
  mkdirSync(join(root, "boby-docker"), { recursive: true, mode: 0o700 });
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  writeEpoch(epochFile, {
    version: 1,
    invocation_id: INVOCATION,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: sha256(`unix://${socket}`),
  });
  return {
    socket,
    dataRoot,
    epochFile,
    env: {
      BOBY_DOCKER_REQUIRE_DEDICATED: "1",
      DOCKER_HOST: `unix://${socket}`,
      BOBY_DOCKER_SOCKET_PATH: socket,
      BOBY_DOCKER_EPOCH_FILE: epochFile,
      BOBY_DOCKER_DATA_ROOT: dataRoot,
      ...overrides,
    } as NodeJS.ProcessEnv,
  };
}

function writeEpoch(path: string, payload: unknown): void {
  writeFileSync(path, `${JSON.stringify(payload)}\n`, { mode: 0o600 });
}

test("la frontière de production accepte un daemon dédié complet et cohérent", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-daemon-prod-"));
  try {
    const fx = productionShapedEnv(root);
    const boundary = sandboxDockerDaemonBoundaryFromEnv(fx.env);
    assert.equal(boundary.endpointSha256, sha256(`unix://${fx.socket}`));
    const epoch = boundary.readEpoch();
    assert.equal(epoch.engine_id, ENGINE_ID);
    assert.equal(epoch.docker_root_dir, fx.dataRoot);
    assert.equal(epoch.endpoint_sha256, boundary.endpointSha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("la frontière de production refuse le partagé, le TCP, le SSH et le socket de build/test", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-daemon-reject-"));
  try {
    const fx = productionShapedEnv(root);
    const withSocket = (socket: string) => ({
      ...fx.env,
      DOCKER_HOST: `unix://${socket}`,
      BOBY_DOCKER_SOCKET_PATH: socket,
    });

    // Frontière non exigée du tout.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, BOBY_DOCKER_REQUIRE_DEDICATED: "0" }),
      /daemon Docker dédié non exigé/,
    );

    // Transports non-unix : TCP et SSH n'atteignent jamais la règle de chemin.
    for (const host of [`tcp://127.0.0.1:2375`, `ssh://boby@127.0.0.1`, ""]) {
      assert.throws(
        () => sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, DOCKER_HOST: host }),
        /frontière daemon dédié incomplète/,
        `transport accepté à tort : ${host || "(vide)"}`,
      );
    }

    // DOCKER_HOST et chemin de socket doivent désigner exactement le même endpoint.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, DOCKER_HOST: `unix://${fx.socket}x` }),
      /frontière daemon dédié incomplète/,
    );
    // Epoch et data-root doivent être absolus.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, BOBY_DOCKER_EPOCH_FILE: "epoch.json" }),
      /frontière daemon dédié incomplète/,
    );
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, BOBY_DOCKER_DATA_ROOT: "data" }),
      /frontière daemon dédié incomplète/,
    );

    // Sockets Docker partagés de l'hôte.
    for (const shared of ["/var/run/docker.sock", "/run/docker.sock", `/run/user/${UID}/docker.sock`]) {
      assert.throws(
        () => sandboxDockerDaemonBoundaryFromEnv(withSocket(shared)),
        /socket Docker partagé interdit/,
        `socket partagé accepté à tort : ${shared}`,
      );
    }

    // Le daemon éphémère de build/test ne satisfait PAS la frontière de
    // production : il n'entre que par injection explicite.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv(withSocket(
        `/run/user/${UID}/boby-build-test/nonce-fixture/docker.sock`,
      )),
      /socket Docker partagé interdit/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("le fichier epoch doit être canonique, privé et cohérent avec la frontière", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-daemon-epoch-"));
  try {
    const fx = productionShapedEnv(root);
    const read = (overrides: Record<string, string> = {}) =>
      sandboxDockerDaemonBoundaryFromEnv({ ...fx.env, ...overrides }).readEpoch();

    // Redirection par lien symbolique : refusée avant toute lecture utile.
    const linked = join(root, "epoch-link.json");
    symlinkSync(fx.epochFile, linked);
    assert.throws(() => read({ BOBY_DOCKER_EPOCH_FILE: linked }), /epoch daemon non canonique/);

    // Permissions trop larges.
    const loose = join(root, "epoch-loose.json");
    writeFileSync(loose, `${JSON.stringify({ version: 1 })}\n`, { mode: 0o644 });
    assert.throws(() => read({ BOBY_DOCKER_EPOCH_FILE: loose }), /fichier epoch non fiable/);

    // JSON illisible.
    const broken = join(root, "epoch-broken.json");
    writeFileSync(broken, "{ pas du json", { mode: 0o600 });
    assert.throws(() => read({ BOBY_DOCKER_EPOCH_FILE: broken }), /epoch daemon JSON invalide/);

    // Charge utile non-objet : la branche par défaut du validateur.
    const scalar = join(root, "epoch-scalar.json");
    writeEpoch(scalar, 42);
    assert.throws(() => read({ BOBY_DOCKER_EPOCH_FILE: scalar }), /epoch daemon invalide/);

    // Champs invalides, un par un.
    const base = {
      version: 1,
      invocation_id: INVOCATION,
      engine_id: ENGINE_ID,
      docker_root_dir: fx.dataRoot,
      endpoint_sha256: sha256(`unix://${fx.socket}`),
    };
    const mutations: Array<Record<string, unknown>> = [
      { version: 2 },
      { invocation_id: "trop-court" },
      { engine_id: "court" },
      { docker_root_dir: "relatif" },
      { endpoint_sha256: "f".repeat(64) },
    ];
    for (const [index, mutation] of mutations.entries()) {
      const path = join(root, `epoch-bad-${index}.json`);
      writeEpoch(path, { ...base, ...mutation });
      assert.throws(
        () => read({ BOBY_DOCKER_EPOCH_FILE: path }),
        /epoch daemon invalide/,
        `mutation acceptée à tort : ${JSON.stringify(mutation)}`,
      );
    }

    // Epoch valide mais data-root différent de celui annoncé par la frontière.
    const otherRoot = join(root, "other-data");
    mkdirSync(otherRoot, { recursive: true, mode: 0o700 });
    const drifted = join(root, "epoch-drift.json");
    writeEpoch(drifted, { ...base, docker_root_dir: otherRoot });
    assert.throws(() => read({ BOBY_DOCKER_EPOCH_FILE: drifted }), /data-root daemon inattendu/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("une frontière injectée sans hash d'endpoint canonique est refusée", () => {
  const fx = lifecycleRoots();
  try {
    const result = reconcileSandboxLifecycleResidues({
      daemon: {
        endpointSha256: "PAS-UN-SHA256",
        readEpoch: () => { throw new Error("readEpoch ne doit jamais être appelé"); },
      },
      run: () => ({ status: 0, stdout: "", stderr: "" }),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /hash endpoint injecté invalide/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("une frontière injectée dont l'epoch est incohérent est refusée par le validateur commun", () => {
  const fx = lifecycleRoots();
  try {
    const result = reconcileSandboxLifecycleResidues({
      daemon: {
        endpointSha256: "a".repeat(64),
        readEpoch: () => ({
          version: 1,
          invocation_id: INVOCATION,
          engine_id: ENGINE_ID,
          docker_root_dir: "/tmp/data",
          endpoint_sha256: "b".repeat(64),
        }),
      },
      run: () => ({ status: 0, stdout: "", stderr: "" }),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /epoch daemon invalide/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("un daemon qui n'annonce pas une identité exploitable ferme le runtime", () => {
  const fx = lifecycleRoots();
  const boundary = {
    endpointSha256: "a".repeat(64),
    readEpoch: () => ({
      version: 1 as const,
      invocation_id: INVOCATION,
      engine_id: ENGINE_ID,
      docker_root_dir: "/tmp/data",
      endpoint_sha256: "a".repeat(64),
    }),
  };
  try {
    for (const [stdout, expected] of [
      ['"trop"', /identité daemon invalide/],
      ["pas-du-json", /identité daemon non JSON/],
    ] as const) {
      const result = probeSandboxLifecycleResidues({
        daemon: boundary,
        run: () => ({ status: 0, stdout, stderr: "" }),
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
      });
      assert.equal(result.clean, false);
      assert.match(result.reason ?? "", expected);
      resetSandboxLifecycleForTests();
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("les racines runtime non conformes ferment le runtime avant toute écriture", () => {
  const fx = lifecycleRoots();
  try {
    const bad = (over: Partial<ReturnType<typeof lifecycleRoots>>) =>
      reconcileSandboxLifecycleResidues({
        daemon: {
          endpointSha256: "a".repeat(64),
          readEpoch: () => ({
            version: 1,
            invocation_id: INVOCATION,
            engine_id: ENGINE_ID,
            docker_root_dir: "/tmp/data",
            endpoint_sha256: "a".repeat(64),
          }),
        },
        run: () => ({ status: 0, stdout: `"${ENGINE_ID}"`, stderr: "" }),
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        ...over,
      });

    assert.match(
      bad({ journalRoot: join(fx.root, "mauvais-nom") }).reason ?? "",
      /racine sandbox-runtime invalide/,
    );
    assert.match(bad({ keyRoot: tmpdir() }).reason ?? "", /racine sandbox-gw-tmp invalide/);
    assert.match(
      bad({ resultRoot: join(fx.root, "mauvais-nom") }).reason ?? "",
      /racine sandbox-results invalide/,
    );
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

/**
 * Frontière de TEST réelle : chemin `boby-build-test/<nonce>` effectif, epoch
 * lu sur disque, identité daemon confrontée à l'epoch. Elle passe uniquement
 * par l'injection produit — jamais par `sandboxDockerDaemonBoundaryFromEnv`.
 */
test("la frontière de build/test n'entre que par injection, et son nonce est nettoyé", async () => {
  const runtimeBase = `/run/user/${UID}/boby-build-test`;
  if (UID < 0 || !existsSync(`/run/user/${UID}`)) {
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({
        BOBY_DOCKER_REQUIRE_DEDICATED: "1",
        DOCKER_HOST: "unix:///run/user/0/boby-build-test/n/docker.sock",
        BOBY_DOCKER_SOCKET_PATH: "/run/user/0/boby-build-test/n/docker.sock",
        BOBY_DOCKER_EPOCH_FILE: "/tmp/epoch.json",
        BOBY_DOCKER_DATA_ROOT: "/tmp/data",
      }),
      /socket Docker partagé interdit/,
    );
    return;
  }
  mkdirSync(runtimeBase, { recursive: true, mode: 0o700 });
  const nonceDir = mkdtempSync(join(runtimeBase, "boundary-test-"));
  const fx = lifecycleRoots();
  try {
    const socket = join(nonceDir, "docker.sock");
    const host = `unix://${socket}`;
    const endpointSha256 = sha256(host);
    const dataRoot = join(nonceDir, "data");
    mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
    const epochFile = join(nonceDir, "epoch.json");
    writeEpoch(epochFile, {
      version: 1,
      invocation_id: INVOCATION,
      engine_id: ENGINE_ID,
      docker_root_dir: dataRoot,
      endpoint_sha256: endpointSha256,
    });

    // Ce même endpoint reste refusé par la frontière de production.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({
        BOBY_DOCKER_REQUIRE_DEDICATED: "1",
        DOCKER_HOST: host,
        BOBY_DOCKER_SOCKET_PATH: socket,
        BOBY_DOCKER_EPOCH_FILE: epochFile,
        BOBY_DOCKER_DATA_ROOT: dataRoot,
      }),
      /socket Docker partagé interdit/,
    );

    const boundary = {
      endpointSha256,
      readEpoch: () => JSON.parse(readFileSync(epochFile, "utf8")) as {
        version: 1; invocation_id: string; engine_id: string;
        docker_root_dir: string; endpoint_sha256: string;
      },
    };
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: boundary,
      run: (args) => (args[0] === "info"
        ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
        : { status: 0, stdout: "", stderr: "" }),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true, boot.reason);
  } finally {
    rmSync(nonceDir, { recursive: true, force: true });
    rmSync(fx.root, { recursive: true, force: true });
  }
  // Aucun résidu du daemon éphémère de test.
  assert.equal(existsSync(nonceDir), false);
});

function lifecycleRoots() {
  const root = mkdtempSync(join(tmpdir(), "boby-daemon-lifecycle-"));
  return {
    root,
    journalRoot: join(root, "sandbox-runtime"),
    keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
  };
}
