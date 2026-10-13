// Gardes d'identité et d'environnement du client Docker de la cage.
//
// Ces tests sont purs : aucun daemon n'est contacté pour `buildDockerArgs` ni
// `dockerClientEnv`. `isDockerRootless` est exercé sur un binaire volontairement
// absent puis sur l'endpoint indisponible injecté par le runner — jamais sur le
// socket partagé ni sur le runtime Boby.
//
// Chaque garde est vérifiée dans SES DEUX issues (valeur acceptée / valeur
// refusée) : une identité de run forgée doit être refusée, et l'identité
// légitime doit produire le label exact que le GC du lifecycle attend.

import { strict as assert } from "node:assert";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  buildDockerArgs,
  dockerClientEnv,
  isDockerRootless,
  type SandboxRunOptions,
} from "./docker-sandbox.ts";

const scratch: string[] = [];
after(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

function worktree(): string {
  const root = tempRoot("boby-argv-guards-");
  const repo = join(root, "repo");
  mkdirSync(repo, { mode: 0o755 });
  return repo;
}

function baseOpts(overrides: Partial<SandboxRunOptions> = {}): SandboxRunOptions {
  return {
    worktreePath: overrides.worktreePath ?? worktree(),
    workspaceMode: "ro",
    command: "/bin/sh",
    args: ["-c", "true"],
    ...overrides,
  } as SandboxRunOptions;
}

const HEX32 = "0123456789abcdef0123456789abcdef";

describe("cage Docker — identité de run, propriétaire et nom", () => {
  it("refuse un runtimeRunId qui n'est pas un identifiant hex de 32 caractères", () => {
    for (const forged of [
      "",
      "trop-court",
      HEX32.toUpperCase(),
      `${HEX32}0`,
      HEX32.slice(0, 31),
      `${HEX32.slice(0, 30)} x`,
      "../../etc/passwd",
    ]) {
      assert.throws(
        () => buildDockerArgs(baseOpts({ runtimeRunId: forged })),
        /buildDockerArgs: runtimeRunId invalide/,
        `accepté à tort: ${JSON.stringify(forged)}`,
      );
    }
    // L'identité légitime produit le label exact sur lequel le GC s'appuie.
    const args = buildDockerArgs(baseOpts({ runtimeRunId: HEX32 }));
    const labelIndex = args.indexOf(`boby.sandbox.run=${HEX32}`);
    assert.ok(labelIndex > 0);
    assert.equal(args[labelIndex - 1], "--label");
  });

  it("refuse un runtimeOwnerId forgé et étiquette la cage quand il est légitime", () => {
    for (const forged of ["", "0".repeat(31), "g".repeat(32), `${HEX32};rm`]) {
      assert.throws(
        () => buildDockerArgs(baseOpts({ runtimeOwnerId: forged })),
        /buildDockerArgs: runtimeOwnerId invalide/,
        `accepté à tort: ${JSON.stringify(forged)}`,
      );
    }
    const args = buildDockerArgs(baseOpts({ runtimeOwnerId: HEX32 }));
    assert.ok(args.includes(`boby.sandbox.owner=${HEX32}`));
    // Le marqueur de nature est indissociable du propriétaire : sans lui, le GC
    // ne distingue pas une cage d'un conteneur de passerelle.
    assert.ok(args.includes("boby.sandbox.kind=cage"));
  });

  it("refuse un cageName hors du préfixe boby-sbox-<hex32>", () => {
    for (const forged of [
      "boby-sbox-",
      `boby-sbox-${HEX32.slice(0, 31)}`,
      `boby-sbox-${HEX32.toUpperCase()}`,
      `prefixe-boby-sbox-${HEX32}`,
      `boby-sbox-${HEX32} --privileged`,
      HEX32,
    ]) {
      assert.throws(
        () => buildDockerArgs(baseOpts({ cageName: forged })),
        /buildDockerArgs: cageName invalide/,
        `accepté à tort: ${JSON.stringify(forged)}`,
      );
    }
    const name = `boby-sbox-${HEX32}`;
    const args = buildDockerArgs(baseOpts({ cageName: name }));
    const nameIndex = args.indexOf("--name");
    assert.ok(nameIndex > 0);
    assert.equal(args[nameIndex + 1], name);
  });
});

describe("cage Docker — courier scellé du mode RW", () => {
  function sealedFixture(): { root: string; sealed: NonNullable<SandboxRunOptions["sealedWorkspace"]> } {
    const root = tempRoot("boby-sealed-guards-");
    const source = join(root, "source.tar");
    const patch = join(root, "patch");
    const manifest = join(root, "manifest.json");
    writeFileSync(source, "archive");
    writeFileSync(patch, "");
    writeFileSync(manifest, "");
    return {
      root,
      sealed: {
        sourceArchivePath: source,
        sourceArchiveSha256: "b".repeat(64),
        patchPath: patch,
        manifestPath: manifest,
        baseSha: "a".repeat(40),
      },
    };
  }

  it("accepte un courier de fichiers réguliers canoniques", () => {
    const { sealed } = sealedFixture();
    // Le mode RW n'est pas déduit : il est demandé explicitement et exige le
    // superviseur rootless. Ce cas fixe la référence des trois refus suivants.
    const args = buildDockerArgs(baseOpts({ workspaceMode: "rw", user: "rootless", sealedWorkspace: sealed }));
    assert.ok(args.includes("--cap-add=SETPCAP"));
    assert.ok(args.some((arg) => arg === `${sealed.patchPath}:/run/boby-workspace.patch:rw`));
  });

  it("refuse un courier dont un chemin est un lien symbolique", () => {
    const { root, sealed } = sealedFixture();
    const link = join(root, "patch.link");
    symlinkSync(sealed.patchPath, link);
    assert.throws(
      () => buildDockerArgs(baseOpts({
        workspaceMode: "rw",
        user: "rootless",
        sealedWorkspace: { ...sealed, patchPath: link },
      })),
      /buildDockerArgs: courier scellé invalide/,
    );
  });

  it("refuse un courier dont un chemin n'est pas canonique", () => {
    const { root, sealed } = sealedFixture();
    mkdirSync(join(root, "sub"), { mode: 0o700 });
    // Même inode que le manifeste réel, écriture non canonique : accepter
    // reviendrait à laisser le montage se résoudre après la validation.
    const traversal = `${root}/sub/../manifest.json`;
    assert.notEqual(traversal, sealed.manifestPath);
    assert.throws(
      () => buildDockerArgs(baseOpts({
        workspaceMode: "rw",
        user: "rootless",
        sealedWorkspace: { ...sealed, manifestPath: traversal },
      })),
      /buildDockerArgs: courier scellé invalide/,
    );
  });

  it("refuse un courier dont un chemin désigne un répertoire", () => {
    const { root, sealed } = sealedFixture();
    const dir = join(root, "repertoire");
    mkdirSync(dir, { mode: 0o700 });
    assert.throws(
      () => buildDockerArgs(baseOpts({
        workspaceMode: "rw",
        user: "rootless",
        sealedWorkspace: { ...sealed, sourceArchivePath: dir },
      })),
      /buildDockerArgs: courier scellé invalide/,
    );
  });

  it("traite l'absence de workspaceMode comme une écriture, donc exige le courier", () => {
    // Le défaut est « rw » : une option omise ne doit jamais dégrader en
    // lecture seule silencieuse (ce serait un montage plus permissif accepté
    // sans preuve de scellement).
    const opts = baseOpts({ user: "rootless" });
    delete (opts as { workspaceMode?: unknown }).workspaceMode;
    assert.throws(() => buildDockerArgs(opts), /workspace RW exige un courier scellé/);
  });
});

describe("cage Docker — environnement du client", () => {
  it("dockerClientEnv complète PATH et HOME et ne propage DOCKER_HOST que s'il existe", () => {
    // Source vide : les deux valeurs de repli s'appliquent et aucun endpoint
    // n'est inventé.
    const minimal = dockerClientEnv({});
    assert.equal(minimal.PATH, "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
    assert.equal(minimal.HOME, "/home/ubuntu");
    assert.equal("DOCKER_HOST" in minimal, false);

    // Source renseignée : rien n'est écrasé, l'endpoint est transmis tel quel.
    const explicit = dockerClientEnv({
      PATH: "/opt/bin",
      HOME: "/home/agent",
      DOCKER_HOST: "unix:///run/user/1000/boby-build-test/nonce/docker.sock",
      ANTHROPIC_API_KEY: "jamais-transmis",
    });
    assert.equal(explicit.PATH, "/opt/bin");
    assert.equal(explicit.HOME, "/home/agent");
    assert.equal(explicit.DOCKER_HOST, "unix:///run/user/1000/boby-build-test/nonce/docker.sock");
    // Aucune variable hors liste blanche ne traverse vers le client Docker.
    assert.equal("ANTHROPIC_API_KEY" in explicit, false);

    // Un DOCKER_HOST vide n'est pas un endpoint : il ne doit pas être propagé.
    assert.equal("DOCKER_HOST" in dockerClientEnv({ DOCKER_HOST: "" }), false);
  });

  it("isDockerRootless est fail-closed quand le client est absent ou muet", () => {
    // Binaire inexistant : spawn échoue, aucune sortie à interpréter.
    assert.equal(isDockerRootless({ dockerBin: join(tempRoot("boby-nobin-"), "docker") }), false);
    // Client par défaut (« docker ») sur l'endpoint indisponible injecté par le
    // runner : la preuve rootless n'est pas obtenue, donc refusée.
    assert.equal(isDockerRootless(), false);
  });
});
