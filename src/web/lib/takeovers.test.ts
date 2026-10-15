import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { canTakeOver, parseTakeovers, takenLine, type Takeover } from "./takeovers.ts";

const NOW = new Date("2026-10-15T10:00:00.000Z");
const t = (over: Partial<Takeover> = {}): Takeover => ({
  id: "t1", item_key: "workflow:w1", kind: "workflow", title: "Archiver", taken_at: "2026-10-15T09:55:00.000Z", ...over,
});

describe("takeovers", () => {
  it("canTakeOver : seuls les types que le serveur retire de la file", () => {
    assert.deepEqual(["agentic_run", "workflow", "engine_plan", "question", "approval", "broker", "job"].filter(canTakeOver),
      ["agentic_run", "workflow", "engine_plan"]);
  });

  it("parseTakeovers : réponse validée, élément mal formé écarté, réponse illisible = null", () => {
    const ok = { ...t(), status: "taken", source_id: "w1", done_at: null };
    assert.deepEqual(parseTakeovers({ ok: true, takeovers: [ok, { id: "x" }, null, { ...ok, id: "" }] }), [t()]);
    assert.deepEqual(parseTakeovers({ ok: true, takeovers: [] }), []);
    for (const bad of [null, [], { ok: false, takeovers: [] }, { ok: true }, { ok: true, takeovers: {} }]) {
      assert.equal(parseTakeovers(bad), null);
    }
  });

  it("takenLine : type et moment ; type inconnu ou date illisible sans invention", () => {
    assert.equal(takenLine(t(), NOW), "Workflow, pris en charge il y a 5 min");
    assert.equal(takenLine(t({ kind: "engine_plan" }), NOW), "Mission, pris en charge il y a 5 min");
    assert.equal(takenLine(t({ kind: "agentic_run", taken_at: "n/a" }), NOW), "Run agentique, pris en charge");
    assert.equal(takenLine(t({ kind: "autre" }), NOW), "Pris en charge il y a 5 min");
  });
});
