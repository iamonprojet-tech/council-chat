import { strict as assert } from "node:assert";
import { afterEach, test } from "node:test";

import {
  acquireSandboxLifecycleLease,
  beginSandboxLifecycleDrain,
  getSandboxLifecycleActiveCount,
  getSandboxLifecycleState,
  resetSandboxLifecycleForTests,
  setSandboxLifecycleTaintHandler,
} from "./sandbox_lifecycle.ts";

afterEach(() => {
  setSandboxLifecycleTaintHandler(null);
  resetSandboxLifecycleForTests();
});

test("une terminaison Docker inconnue annule seulement sa lease puis quiesce les autres", () => {
  const events: Array<{ runId: string; kind: string }> = [];
  setSandboxLifecycleTaintHandler((event) => events.push({ runId: event.runId, kind: event.kind }));
  const first = acquireSandboxLifecycleLease();
  const second = acquireSandboxLifecycleLease();
  try {
    first.taint({
      kind: "docker-client-signal",
      status: null,
      signal: "SIGKILL",
      error: null,
    });
    first.taint({
      kind: "docker-command-unknown",
      status: null,
      signal: null,
      error: null,
    });

    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, false);
    assert.deepEqual(events, [{ runId: first.runId, kind: "docker-client-signal" }]);
    assert.throws(() => acquireSandboxLifecycleLease(), /indisponible \(tainted\)/);
    assert.throws(() => first.markClean(), /transport Docker inconnu/);

    const drain = beginSandboxLifecycleDrain();
    assert.equal(drain.cancelActive, false);
    assert.equal(second.signal.aborted, false);
    second.markClean();
  } finally {
    second.release();
    first.release();
  }
  assert.equal(getSandboxLifecycleActiveCount(), 0);
  assert.equal(getSandboxLifecycleState(), "tainted");
});

test("le drain normal annule les leases et refuse les nouveaux runs", () => {
  const lease = acquireSandboxLifecycleLease();
  const drain = beginSandboxLifecycleDrain();
  assert.equal(drain.cancelActive, true);
  assert.equal(getSandboxLifecycleState(), "draining");
  assert.equal(lease.signal.aborted, true);
  assert.throws(() => acquireSandboxLifecycleLease(), /indisponible \(draining\)/);
  lease.release();
});
