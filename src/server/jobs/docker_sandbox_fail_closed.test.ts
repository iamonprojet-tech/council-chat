// Refus fail-closed de la cage AVANT toute ressource Docker.
//
// Aucun daemon n'est contacté : le client est cherché dans un PATH vide ou
// désigné par un chemin absent, ce qui rend le refus déterministe. Ces chemins
// sont ceux qui protègent l'hôte quand Docker n'est pas là — un « disponible »
// à tort ferait tourner l'agent hors cage.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  assertKeyDirOutsideWorktree,
  dockerClientEnv,
  isDockerAvailable,
  runInSandbox,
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

describe("client Docker — détection sans daemon", () => {
  it("dockerClientEnv sans argument lit l'environnement du process", () => {
    // L'appel par défaut (aucune source explicite) est celui qu'utilise
    // runInSandbox : il doit produire exactement l'env du process filtré, pas
    // un env vide ni l'env brut.
    const previousPath = process.env.PATH;
    const previousHome = process.env.HOME;
    process.env.PATH = "/opt/boby-test-bin";
    process.env.HOME = "/home/boby-test";
    try {
      const env = dockerClientEnv();
      assert.equal(env.PATH, "/opt/boby-test-bin");
      assert.equal(env.HOME, "/home/boby-test");
      // La liste blanche reste close : aucune variable du process ne fuit.
      for (const key of Object.keys(env)) {
        assert.ok(["PATH", "HOME", "DOCKER_HOST", "XDG_RUNTIME_DIR"].includes(key), key);
      }
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });

  it("isDockerAvailable sans option refuse quand aucun client n'est atteignable", () => {
    // Appel par défaut (aucune option) : le binaire cherché est « docker ». On
    // vide le PATH pour prouver le refus sans jamais contacter un daemon.
    const previousPath = process.env.PATH;
    process.env.PATH = tempRoot("boby-empty-path-");
    try {
      const availability = isDockerAvailable();
      assert.equal(availability.available, false);
      assert.equal(availability.binary, null);
      assert.equal(availability.useSudo, false);
      assert.match(availability.reason ?? "", /introuvable dans PATH/);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it("runInSandbox refuse de démarrer quand le client Docker est absent", async () => {
    const root = tempRoot("boby-nodocker-");
    await assert.rejects(
      () => runInSandbox({
        worktreePath: root,
        workspaceMode: "ro",
        command: "/bin/sh",
        args: ["-c", "true"],
        dockerBin: join(root, "docker-absent"),
        noSudo: true,
      }),
      (error: Error) => {
        assert.match(error.message, /runInSandbox: Docker indisponible/);
        assert.match(error.message, /introuvable dans PATH/);
        return true;
      },
    );
  });
});

describe("cage Docker — racine du fichier-clé gateway", () => {
  it("refuse une racine de clé située sous le worktree monté", () => {
    const worktree = tempRoot("boby-keydir-worktree-");
    // Deux arguments seulement : la racine dédiée par défaut est la racine
    // demandée, donc seule la relation avec le worktree décide.
    assert.throws(
      () => assertKeyDirOutsideWorktree(join(worktree, "sandbox-gw-tmp"), worktree),
      (error: Error) => {
        assert.match(error.message, /^egressGateway\.keyDir refusé : /);
        assert.match(error.message, /racine de worktrees/);
        return true;
      },
    );
  });

  it("refuse une racine dont le nom n'est pas un nom runtime dédié", () => {
    const root = tempRoot("boby-keydir-nom-");
    const worktree = tempRoot("boby-keydir-hors-");
    assert.throws(
      () => assertKeyDirOutsideWorktree(join(root, "cles"), worktree),
      /egressGateway\.keyDir refusé : .*nom dédié reconnu/,
    );
    // Contre-épreuve : le nom dédié attendu passe la garde et rend le chemin
    // canonique, seul chemin transmis ensuite au writer de clé.
    const accepted = join(root, "sandbox-gw-tmp");
    assert.equal(assertKeyDirOutsideWorktree(accepted, worktree), accepted);
  });
});
