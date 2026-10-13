// GC global des ressources egress orphelines (appelé au boot, après un crash).
// Runner injecté : aucun Docker réel, conformément à la convention du module.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  EGRESS_LABEL_KEY,
  gcAllEgressOrphans,
  type CmdResult,
} from "./egress_net.ts";

function recordingRunner(outputs: Record<string, string>) {
  const calls: string[][] = [];
  const run = (bin: string, args: string[]): CmdResult => {
    calls.push([bin, ...args]);
    const key = args.slice(0, 2).join(" ");
    return { status: 0, stdout: outputs[key] ?? "", stderr: "" };
  };
  return { run, calls };
}

describe("egress_net — GC global des orphelins", () => {
  it("balaie TOUS les runs par la clé de label, pas un run particulier", () => {
    const { run, calls } = recordingRunner({
      "ps -aq": "c0ffee111111\nbeef22222222\n",
      "network ls": "netaaaa1111\n",
    });
    gcAllEgressOrphans(run);
    // Le filtre porte sur la CLÉ seule : `label=boby-egress-run` matche toute
    // valeur, donc les orphelins de n'importe quel run passé sont couverts.
    assert.deepEqual(calls[0], [
      "docker", "ps", "-aq", "--filter", `label=${EGRESS_LABEL_KEY}`,
    ]);
    // Conteneurs supprimés avant les réseaux : un réseau encore attaché ne
    // peut pas être détruit.
    assert.deepEqual(calls[1], ["docker", "rm", "-f", "c0ffee111111", "beef22222222"]);
    assert.deepEqual(calls[2], [
      "docker", "network", "ls", "-q", "--filter", `label=${EGRESS_LABEL_KEY}`,
    ]);
    assert.deepEqual(calls[3], ["docker", "network", "rm", "netaaaa1111"]);
    assert.equal(calls.length, 4);
  });

  it("ne lance aucune suppression quand rien n'est orphelin", () => {
    const { run, calls } = recordingRunner({});
    gcAllEgressOrphans(run);
    assert.deepEqual(calls.map((c) => c[1]), ["ps", "network"]);
  });
});
