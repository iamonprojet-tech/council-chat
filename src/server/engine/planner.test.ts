import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_LINKS, reduceLinks } from "../../web/lib/bureau_links.ts";
import { runEnginePlan } from "./planner.ts";
import type { Connector, AskRequest, ReplyHandle } from "../connectors/types.ts";

function mockConn(id: string, displayName: string, responder: (prompt: string) => string): Connector {
  return {
    id,
    displayName,
    async sendMessage(req: AskRequest): Promise<ReplyHandle> {
      return { connectorId: id, internal: { prompt: req.prompt } } as ReplyHandle;
    },
    async *fetchReply(handle: ReplyHandle) {
      const prompt = (handle.internal as { prompt: string }).prompt;
      yield { delta: responder(prompt) };
    },
  } as unknown as Connector;
}

test("runEnginePlan : chef propose → auditeurs critiquent → chef synthétise", async () => {
  let chefCalls = 0;
  const chef = mockConn("claude", "Claude", () => {
    chefCalls++;
    return chefCalls === 1 ? "PLAN initial: 1. créer X" : "PLAN FINAL: 1. créer X (avec gestion erreur)";
  });
  const aud1 = mockConn("codex", "Codex", () => "Angle mort: gestion d'erreur manquante.");
  const aud2 = mockConn("gemini", "Gemini", () => "Risque: pas de tests.");
  const res = await runEnginePlan({ goal: "fais un truc", participants: [chef, aud1, aud2] });
  assert.equal(res.chefId, "claude");
  assert.deepEqual(res.auditorIds, ["codex", "gemini"]);
  assert.match(res.plan, /PLAN FINAL/);
  assert.equal(chefCalls, 2); // propose + synthèse
});

test("runEnginePlan : un seul participant → plan du chef, pas de synthèse", async () => {
  const chef = mockConn("claude", "Claude", () => "PLAN: 1. X");
  const res = await runEnginePlan({ goal: "g", participants: [chef] });
  assert.match(res.plan, /PLAN: 1\. X/);
  assert.deepEqual(res.auditorIds, []);
});

test("runEnginePlan : chef = 1er si 'claude' absent", async () => {
  const c = mockConn("grok_api", "Grok", () => "PLAN grok");
  const res = await runEnginePlan({ goal: "g", participants: [c] });
  assert.equal(res.chefId, "grok_api");
});

test("runEnginePlan : aucun participant utilisable → throw", async () => {
  await assert.rejects(
    () => runEnginePlan({ goal: "g", participants: [mockConn("mock", "Mock", () => "x")] }),
    /aucun participant/,
  );
});

test("Bureau : seuls les auditeurs ayant contribué transmettent un relais", async () => {
  for (const answer of [null, "", "critique utile"]) {
    let cast: string[] = [];
    const result = await runEnginePlan({ goal: "g", participants: [
      mockConn("claude", "Claude", () => "plan"),
      mockConn("gemini", "Gemini", () => { if (answer === null) throw new Error("indisponible"); return answer; }),
    ], onCast: ids => { cast = ids; } });
    assert.deepEqual(cast, ["claude", "gemini"]);
    assert.deepEqual(result.auditorIds, answer ? ["gemini"] : []);
    const known = { agentic: null, engine: null, workflows: null };
    const plan = reduceLinks(EMPTY_LINKS, { type: "engine.phase", runId: "m", phase: "plan", status: "done", agents: [result.chefId, ...result.auditorIds] }, known);
    const execution = reduceLinks(plan.memory, { type: "engine.phase", runId: "m", phase: "execute", status: "started", agents: ["codex"] }, known);
    assert.deepEqual(execution.links.map(l => l.from), answer ? ["claude", "gemini"] : ["claude"]);
  }
});
