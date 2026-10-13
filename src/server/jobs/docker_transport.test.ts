import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  classifyDockerTransportUnknown,
  dockerCommandHasControlMutationOutcome,
  dockerTransportUnknown,
  normalizeDockerCommandResult,
  normalizeDockerCommandResultForArgs,
  normalizeSpawnSyncResult,
} from "./docker_transport.ts";

describe("docker transport causal boundary", () => {
  it("refuse signal, timeout, annulation, erreur de spawn et status absent", () => {
    assert.equal(classifyDockerTransportUnknown({ status: null, signal: "SIGKILL" }), "docker-client-signal");
    assert.equal(classifyDockerTransportUnknown({ status: null, timedOut: true }), "docker-client-timeout");
    assert.equal(classifyDockerTransportUnknown({ status: null, cancelled: true }), "docker-client-cancelled");
    assert.equal(
      classifyDockerTransportUnknown({ status: null, error: new Error("ENOENT") }),
      "docker-client-spawn-error",
    );
    assert.equal(classifyDockerTransportUnknown({ status: null }), "docker-command-unknown");
  });

  it("ne taint pas un délai applicatif quand le client Docker a rendu un status", () => {
    const observation = { status: 1, signal: null, error: null, timedOut: true };
    assert.equal(classifyDockerTransportUnknown(observation), null);
    assert.equal(dockerTransportUnknown(observation), false);
    const normalized = normalizeDockerCommandResult(observation);
    assert.equal(normalized.transportUnknown, false);
    assert.equal(normalized.transportUnknownKind, null);
    assert.equal(normalized.timedOut, true);
  });

  it("traite les codes Docker réservés comme inconnus, sans confondre un exit agent normal", () => {
    for (const status of [125, 126, 127]) {
      assert.equal(classifyDockerTransportUnknown({ status }), "docker-client-reserved-status");
      assert.equal(dockerTransportUnknown({ status }), true);
    }
    for (const status of [0, 1, 2, 124, 128, 137]) {
      assert.equal(classifyDockerTransportUnknown({ status }), null);
      assert.equal(dockerTransportUnknown({ status }), false);
    }
  });

  it("normalise sans perdre signal, erreur, sorties Buffer ni motif forcé", () => {
    const killed = normalizeSpawnSyncResult({
      status: null,
      signal: "SIGKILL",
      stdout: Buffer.from("out"),
      stderr: Buffer.from("err"),
    });
    assert.equal(killed.transportUnknown, true);
    assert.equal(killed.transportUnknownKind, "docker-client-signal");
    assert.equal(killed.stdout, "out");
    assert.equal(killed.stderr, "err");

    const forced = normalizeDockerCommandResult({
      status: 0,
      transportUnknown: true,
      transportUnknownKind: "docker-command-unknown",
      stdout: "",
      stderr: "",
    });
    assert.equal(forced.transportUnknown, true);
    assert.equal(forced.transportUnknownKind, "docker-command-unknown");

    const known = normalizeSpawnSyncResult({ status: 0, stdout: "ok", stderr: "" });
    assert.equal(known.transportUnknown, false);
    assert.equal(known.transportUnknownKind, null);
    assert.equal(known.error, null);
  });

  it("ferme causalement toute commande de contrôle mutante non zéro", () => {
    for (const args of [
      ["create", "alpine"],
      ["rm", "-f", "deadbeef"],
      ["network", "create", "isolated"],
      ["network", "connect", "isolated", "deadbeef"],
      ["run", "--detach", "alpine"],
      ["container", "start", "deadbeef"],
    ]) {
      assert.equal(dockerCommandHasControlMutationOutcome(args), true, args.join(" "));
      const result = normalizeDockerCommandResultForArgs(args, {
        status: 1,
        stdout: "",
        stderr: "daemon disconnected",
      });
      assert.equal(result.transportUnknown, true, args.join(" "));
      assert.equal(result.transportUnknownKind, "docker-mutation-failed", args.join(" "));
    }
  });

  it("ne confond pas une lecture ni l'exit du process d'un run foreground", () => {
    for (const args of [
      ["info"],
      ["inspect", "deadbeef"],
      ["run", "--rm", "alpine", "false"],
      ["exec", "deadbeef", "false"],
    ]) {
      assert.equal(dockerCommandHasControlMutationOutcome(args), false, args.join(" "));
      const result = normalizeDockerCommandResultForArgs(args, {
        status: 1,
        stdout: "",
        stderr: "",
      });
      assert.equal(result.transportUnknown, false, args.join(" "));
      assert.equal(result.status, 1, args.join(" "));
    }
  });
});
