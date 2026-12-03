import { strict as assert } from "node:assert";
import { mock, test } from "node:test";
import { coalesce, liveTopic } from "./live_refresh.ts";
import type { ServerEvent } from "./types.ts";
import type { Mission } from "../../server/mission/types.ts";

test("liveTopic : chaque événement temps réel vise sa relecture, les autres rien", () => {
  assert.equal(liveTopic({ type: "agentic.run", runId: "r", status: "done" }), "tasks");
  assert.equal(liveTopic({ type: "workflow.update", workflowId: "w", status: "paused" }), "tasks");
  assert.equal(liveTopic({ type: "engine.run", runId: "m", status: "error" }), "tasks");
  assert.equal(liveTopic({ type: "engine.phase", runId: "m", phase: "plan", status: "done" }), "tasks");
  assert.equal(liveTopic({ type: "routine.run", routineId: "a", runId: "b", status: "ok" }), "routines");
  assert.equal(liveTopic({ type: "to_validate.changed" }), "to_validate");
  // Un projet prêt arrive dans « À valider » ; ses phrases de travail ne relisent rien.
  const projet = (state: Mission["state"]): ServerEvent => ({ type: "mission.updated", mission: { state } as Mission });
  assert.equal(liveTopic(projet("ready")), "to_validate");
  assert.equal(liveTopic(projet("done")), "to_validate");
  assert.equal(liveTopic(projet("building")), null);
  assert.equal(liveTopic({ type: "turn.complete", conversationId: "c" }), null);
});

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

test("coalesce : une relecture à la fois, les demandes pendant fondues en une seule", async () => {
  const pending: Array<() => void> = [];
  let calls = 0;
  const refresh = coalesce(() => {
    calls += 1;
    return new Promise<void>((r) => pending.push(r));
  }, 0);
  refresh();
  refresh();
  refresh();
  assert.equal(calls, 1, "rafale pendant la première : pas de seconde lecture en parallèle");
  pending.shift()!();
  await tick();
  assert.equal(calls, 2, "les demandes arrivées pendant : une seule relecture ensuite");
  pending.shift()!();
  await tick();
  assert.equal(calls, 2, "rien de demandé entre-temps : on s'arrête");
  refresh();
  assert.equal(calls, 3);
});

test("coalesce : une lecture en échec libère la suivante", async () => {
  let calls = 0;
  const refresh = coalesce(() => {
    calls += 1;
    return Promise.reject(new Error("panne"));
  }, 0);
  refresh();
  refresh();
  await tick();
  await tick();
  assert.equal(calls, 2);
  refresh();
  assert.equal(calls, 3);
});

test("coalesce : au plus une relecture par écart, la dernière demande toujours suivie (constat Codex P2)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let calls = 0;
    const refresh = coalesce(() => {
      calls += 1;
      return Promise.resolve();
    }, 3_000);
    refresh();
    assert.equal(calls, 1, "la première part tout de suite");
    await Promise.resolve();
    for (let i = 0; i < 10; i++) refresh();
    mock.timers.tick(2_999);
    assert.equal(calls, 1, "rafale pendant l'écart : rien de plus");
    mock.timers.tick(1);
    assert.equal(calls, 2, "une seule relecture à la fin de l'écart");
    await Promise.resolve();
    mock.timers.tick(3_000);
    refresh();
    assert.equal(calls, 3, "écart écoulé sans demande : la suivante part tout de suite");
  } finally {
    mock.timers.reset();
  }
});

test("coalesce : stop() annule la relecture différée et les suivantes (constat Codex P2)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let calls = 0;
    const refresh = coalesce(() => {
      calls += 1;
      return Promise.resolve();
    }, 3_000);
    refresh();
    await Promise.resolve();
    refresh();
    refresh.stop();
    mock.timers.tick(3_000);
    refresh();
    assert.equal(calls, 1, "rien ne part après le démontage");
  } finally {
    mock.timers.reset();
  }
});
