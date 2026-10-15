import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createSupervisor, type ChildLike, type SupervisorDeps } from "./supervisor.ts";

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Processus factice : `kill` enregistre le signal ; se ferme seul sauf s'il est sourd. */
class FakeChild implements ChildLike {
  signals: string[] = [];
  private cbs: ((code: number | null, signal: string | null) => void)[] = [];
  private deafTo: string[];
  constructor(deafTo: string[] = []) {
    this.deafTo = deafTo;
  }
  kill(signal: "SIGTERM" | "SIGKILL"): boolean {
    this.signals.push(signal);
    if (!this.deafTo.includes(signal)) setTimeout(() => this.close(null, signal), 1);
    return true;
  }
  once(_e: "close", cb: (code: number | null, signal: string | null) => void): void {
    this.cbs.push(cb);
  }
  close(code: number | null, signal: string | null = null): void {
    const cbs = this.cbs;
    this.cbs = [];
    for (const cb of cbs) cb(code, signal);
  }
}

function harness(over: Partial<SupervisorDeps> & { up?: boolean; children?: FakeChild[]; spawnDelay?: number } = {}) {
  const state = { up: over.up ?? false, spawns: 0, children: [] as FakeChild[], logs: [] as string[] };
  const sup = createSupervisor({
    spawn: async () => {
      state.spawns++;
      if (over.spawnDelay) await tick(over.spawnDelay);
      const c = over.children?.shift() ?? new FakeChild();
      state.children.push(c);
      return c;
    },
    healthy: async () => state.up,
    log: (l) => state.logs.push(l),
    bootTimeoutMs: 300,
    stopTimeoutMs: 50,
    pollMs: 5,
    stableMs: 10_000,
    restartDelay: (n) => (n > 2 ? null : 10),
    ...over,
  });
  return { sup, state };
}

test("serveur déjà lancé (à la main) : rien n'est démarré ni arrêté", async () => {
  const { sup, state } = harness({ up: true });
  assert.equal(await sup.ensure(() => {}), true);
  assert.equal(state.spawns, 0);
  assert.equal(sup.owns(), false);
  await sup.stop();
});

test("démarrage, santé, puis arrêt propre", async () => {
  const { sup, state } = harness();
  const p = sup.ensure(() => assert.fail("pas d'abandon"));
  await tick(20);
  state.up = true;
  assert.equal(await p, true);
  assert.equal(sup.owns(), true);
  await sup.stop();
  assert.deepEqual(state.children[0].signals, ["SIGTERM"]);
  assert.equal(sup.owns(), false);
});

test("deux demandes simultanées : un seul serveur", async () => {
  const { sup, state } = harness({ spawnDelay: 20 });
  const a = sup.ensure(() => {});
  const b = sup.ensure(() => {});
  await tick(40);
  state.up = true;
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.equal(state.spawns, 1);
  await sup.stop();
});

test("plantage : relancé ; relances épuisées : abandon signalé", async () => {
  let gaveUp = 0;
  const { sup, state } = harness();
  const p = sup.ensure(() => gaveUp++);
  for (let i = 0; i < 3; i++) {
    await tick(30);
    state.children.at(-1)?.close(1);
  }
  assert.equal(await p, false);
  assert.equal(state.spawns, 3);
  assert.equal(gaveUp, 1);
  assert.equal(sup.owns(), false);
});

test("lancement impossible : abandon immédiat", async () => {
  let gaveUp = 0;
  const { sup } = harness({ spawn: async () => null });
  assert.equal(await sup.ensure(() => gaveUp++), false);
  assert.equal(gaveUp, 1);
  const thrown = harness({ spawn: async () => { throw new Error("EACCES"); } });
  assert.equal(await thrown.sup.ensure(() => gaveUp++), false);
  assert.equal(gaveUp, 2);
  assert.ok(thrown.state.logs.some((l) => l.includes("EACCES")));
});

test("arrêt pendant le démarrage : le serveur lancé est arrêté, aucune relance", async () => {
  const { sup, state } = harness({ spawnDelay: 30 });
  const p = sup.ensure(() => {});
  await tick(5);
  await sup.stop();
  assert.equal(await p, false);
  await tick(40);
  assert.equal(state.spawns, 1);
  assert.deepEqual(state.children[0].signals, ["SIGTERM"]);
  assert.equal(sup.owns(), false);
});

test("arrêt pendant le lancement d'un serveur sourd au SIGTERM : forcé, puis plus rien", async () => {
  const deaf = new FakeChild(["SIGTERM"]);
  const { sup, state } = harness({ spawnDelay: 30, children: [deaf] });
  void sup.ensure(() => {});
  await tick(5);
  await sup.stop();
  assert.deepEqual(deaf.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(sup.owns(), false);
  assert.equal(state.spawns, 1);
});

test("une relance saine après une première tentative ratée suffit", async () => {
  const { sup, state } = harness();
  const p = sup.ensure(() => assert.fail("pas d'abandon"));
  await tick(250);
  state.children[0].close(1);
  await tick(400);
  state.up = true;
  assert.equal(await p, true);
  await sup.stop();
});

test("lancements ratés longs : le compteur d'échecs ne repart pas à zéro", async () => {
  let gaveUp = 0;
  const { sup, state } = harness({ stableMs: 1 });
  const p = sup.ensure(() => gaveUp++);
  for (let i = 0; i < 3; i++) {
    await tick(30);
    state.children.at(-1)?.close(1);
  }
  assert.equal(await p, false);
  assert.equal(gaveUp, 1);
});

test("serveur démarré devenu muet : relancé à la demande suivante", async () => {
  const { sup, state } = harness();
  const first = sup.ensure(() => {});
  await tick(20);
  state.up = true;
  assert.equal(await first, true);
  await tick(20);
  state.up = false;
  const again = sup.ensure(() => {});
  await tick(100);
  assert.deepEqual(state.children[0].signals, ["SIGTERM"]);
  assert.equal(state.spawns, 2);
  state.up = true;
  assert.equal(await again, true);
  await sup.stop();
});

test("jamais prêt : arrêté, forcé s'il est sourd au SIGTERM, puis relancé", async () => {
  const { sup, state } = harness({ children: [new FakeChild(["SIGTERM"])] });
  assert.equal(await sup.ensure(() => {}), false);
  await tick(100);
  assert.deepEqual(state.children[0].signals, ["SIGTERM", "SIGKILL"]);
  assert.ok(state.spawns >= 2);
  await sup.stop();
});
