// Bords de la frontière causale du client Docker : valeurs d'erreur non-Error,
// motif inconnu sans classification déductible, et commandes dont l'argv est
// tronqué. Ces entrées viennent du transport réel (spawnSync peut rendre un
// `error` non-Error, un appelant peut passer un argv vide) et décident si une
// mutation Docker est déclarée causalement inconnue.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  dockerCommandHasControlMutationOutcome,
  normalizeDockerCommandResult,
  normalizeDockerCommandResultForArgs,
  normalizeSpawnSyncResult,
} from "./docker_transport.ts";

describe("docker transport — normalisation des valeurs hétérogènes", () => {
  it("convertit une erreur non-Error en Error sans perdre le message", () => {
    // spawnSync/exec peuvent rendre un `error` qui n'est pas une instance Error
    // (chaîne d'un binding natif). Le classifieur doit quand même déclarer le
    // transport inconnu, et le message doit rester lisible dans le journal.
    const fromString = normalizeSpawnSyncResult({ status: null, error: "spawn EACCES" });
    assert.ok(fromString.error instanceof Error);
    assert.equal(fromString.error.message, "spawn EACCES");
    assert.equal(fromString.transportUnknown, true);
    assert.equal(fromString.transportUnknownKind, "docker-client-spawn-error");

    // Une vraie Error est conservée telle quelle (identité, pas une copie).
    const real = new Error("boom");
    const fromError = normalizeSpawnSyncResult({ status: 0, error: real });
    assert.equal(fromError.error, real);

    // Absence d'erreur = null, jamais undefined : le journal sérialise ce champ.
    const clean = normalizeSpawnSyncResult({ status: 0, stdout: "ok" });
    assert.equal(clean.error, null);
    assert.equal(clean.transportUnknown, false);
  });

  it("retombe sur docker-command-unknown quand aucun motif n'est déductible", () => {
    // status 0 + aucun signal/erreur : rien à classifier. Si l'appelant force
    // quand même transportUnknown, le motif doit exister — sans quoi la taint
    // du lifecycle serait enregistrée avec un kind nul.
    const forced = normalizeDockerCommandResult({ status: 0, transportUnknown: true });
    assert.equal(forced.transportUnknown, true);
    assert.equal(forced.transportUnknownKind, "docker-command-unknown");

    // Un motif explicite n'est jamais écrasé par la déduction.
    const explicit = normalizeDockerCommandResult({
      status: null,
      signal: "SIGKILL",
      transportUnknownKind: "docker-daemon-epoch-changed",
    });
    assert.equal(explicit.transportUnknownKind, "docker-daemon-epoch-changed");

    // Sans forçage ni motif explicite, la déduction fait autorité.
    const inferred = normalizeDockerCommandResult({ status: null, signal: "SIGKILL" });
    assert.equal(inferred.transportUnknownKind, "docker-client-signal");
  });
});

describe("docker transport — argv incomplet", () => {
  it("ne classe aucune mutation de contrôle sur un argv vide", () => {
    assert.equal(dockerCommandHasControlMutationOutcome([]), false);
    // Un scope connu sans sous-commande ne doit pas être traité comme mutation :
    // `docker network` seul n'atteint jamais le daemon.
    assert.equal(dockerCommandHasControlMutationOutcome(["network"]), false);
    assert.equal(dockerCommandHasControlMutationOutcome(["image"]), false);
    // Un scope inconnu reste hors du jeu de mutations, même suivi d'un verbe
    // qui en est un pour un autre scope.
    assert.equal(dockerCommandHasControlMutationOutcome(["context", "create"]), false);
    // Contre-épreuve : le couple scope+verbe réellement mutant est bien classé.
    assert.equal(dockerCommandHasControlMutationOutcome(["network", "create", "x"]), true);
  });

  it("un argv vide en échec ne devient pas une mutation ambiguë", () => {
    const result = normalizeDockerCommandResultForArgs([], { status: 1, stderr: "usage" });
    assert.equal(result.transportUnknown, false);
    assert.equal(result.transportUnknownKind, null);

    // Contre-épreuve : la même sortie sur une commande mutante est ambiguë.
    const mutation = normalizeDockerCommandResultForArgs(["rm", "-f", "abc"], { status: 1, stderr: "usage" });
    assert.equal(mutation.transportUnknown, true);
    assert.equal(mutation.transportUnknownKind, "docker-mutation-failed");
  });
});
