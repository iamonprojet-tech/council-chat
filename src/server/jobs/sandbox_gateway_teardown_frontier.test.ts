/**
 * Teardown strict de la topologie cage+gateway : ce que Boby rapporte quand
 * Docker refuse SANS rien dire, et quand une ressource survit à sa suppression.
 * Aucun daemon réel : le runner est injecté.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  strictCleanupGatewayByLabel,
  type CmdRunner,
} from "./sandbox_gateway.ts";

test("un refus Docker sans stderr ni stdout est rapporté par son statut brut", () => {
  const calls: string[][] = [];
  const mute: CmdRunner = (_bin, args) => {
    calls.push(args);
    // Refus applicatif franc (pas un transport inconnu) et totalement muet.
    return args[0] === "ps"
      ? { status: 4, stdout: "", stderr: "" }
      : { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupGatewayByLabel("boby-sandbox-gw=mute", mute),
    /liste conteneurs teardown a échoué : 4/,
  );
  // Aucune suppression n'est tentée tant que la liste n'est pas connue.
  assert.deepEqual(calls.filter((args) => args[0] === "rm"), []);
  assert.deepEqual(calls.filter((args) => args[0] === "network" && args[1] === "rm"), []);
  assert.equal(calls.length, 2, "deux tentatives de listage, rien d'autre");
});

test("une ressource qui survit à sa suppression interdit de conclure au teardown", () => {
  const removals: string[][] = [];
  // Le conteneur est listé, supprimé sans erreur… et toujours listé ensuite.
  const stubborn: CmdRunner = (_bin, args) => {
    if (args[0] === "ps") return { status: 0, stdout: "container-1\n", stderr: "" };
    if (args[0] === "rm") { removals.push(args); return { status: 0, stdout: "", stderr: "" }; }
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupGatewayByLabel("boby-sandbox-gw=stubborn", stubborn),
    /ressources Docker encore présentes après teardown/,
  );
  // Les deux tentatives complètes ont eu lieu : aucune n'a été déclarée réussie.
  assert.equal(removals.length, 2);
  assert.deepEqual(removals[0], ["rm", "-f", "container-1"]);
});
