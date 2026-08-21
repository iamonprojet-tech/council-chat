// Câblage explicite « sandbox workspace » réservé aux tests : il n'est reconnu
// que sur un endpoint Docker DÉDIÉ. Toute lecture qui laisserait passer un
// endpoint absent ou le socket partagé ferait tourner un run d'écriture hors
// cage dédiée.
//
// Aucune socket n'est ouverte : la fonction ne fait que lire des chaînes d'env.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { _internals } from "./workspace-sandbox.ts";

const wired = _internals.isExplicitTestWorkspaceSandboxWired;
const DEDIE = "unix:///run/user/1000/boby-build-test/8f2a/docker.sock";

describe("workspace sandbox — reconnaissance du câblage de test", () => {
  it("accepte uniquement un endpoint dédié annoncé à l'identique", () => {
    assert.equal(wired({
      NODE_ENV: "test",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: DEDIE,
      DOCKER_HOST: ` ${DEDIE} `,
    }), true, "les espaces autour de l'endpoint ne changent pas l'identité");

    // Annonce et endpoint réel divergents : le câblage n'est pas prouvé.
    assert.equal(wired({
      NODE_ENV: "test",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: DEDIE,
      DOCKER_HOST: "unix:///run/user/1000/boby-build-test/autre/docker.sock",
    }), false);
  });

  it("refuse un endpoint absent, le socket partagé et la racine boby-docker", () => {
    // DOCKER_HOST absent : la valeur lue est vide et ne peut jamais égaler une
    // annonce dédiée — même si l'annonce est, elle, présente.
    assert.equal(wired({
      NODE_ENV: "test",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: DEDIE,
    }), false, "sans DOCKER_HOST, aucun câblage n'est prouvé");

    // Deux valeurs absentes ne doivent pas non plus « s'égaler » en vide.
    assert.equal(wired({ NODE_ENV: "test", BOBY_TEST_WORKSPACE_SANDBOX: "1" }), false);

    // Socket utilisateur partagé : interdit même parfaitement annoncé.
    const partage = "unix:///run/user/1000/docker.sock";
    assert.equal(wired({
      NODE_ENV: "test",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: partage,
      DOCKER_HOST: partage,
    }), false);

    // Runtime Boby persistant : interdit lui aussi.
    const bobyDocker = "unix:///run/user/1000/boby-docker/docker.sock";
    assert.equal(wired({
      NODE_ENV: "test",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: bobyDocker,
      DOCKER_HOST: bobyDocker,
    }), false);

    // Opt-in absent ou hors mode test : refus, quel que soit l'endpoint.
    assert.equal(wired({ NODE_ENV: "test", BOBY_BUILD_DOCKER_HOST: DEDIE, DOCKER_HOST: DEDIE }), false);
    assert.equal(wired({
      NODE_ENV: "production",
      BOBY_TEST_WORKSPACE_SANDBOX: "1",
      BOBY_BUILD_DOCKER_HOST: DEDIE,
      DOCKER_HOST: DEDIE,
    }), false);
  });
});
