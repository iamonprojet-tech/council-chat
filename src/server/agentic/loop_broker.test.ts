// Spec 025 PR 7a : contexte d'origine autoritaire construit par la boucle (§5.2) et garde-fou 007 sur `effect_proposal` (T-PROV).
// Driver et dispatch simulés, aucun réseau.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-agentic-broker-")), "test.sqlite");
const { runAgenticLoop } = await import("./loop.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");

type Opts = Parameters<typeof runAgenticLoop>[0];
type Resp = Awaited<ReturnType<Opts["driver"]["complete"]>>;
const call = (name: string, args: object, id: string): Resp =>
  ({ content: "", thinking: "", tool_calls: [{ id, name, arguments: JSON.stringify(args) }], finish_reason: "tool_calls" });
const done: Resp = { content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" };
const driver = (queue: Resp[]) => ({ model: "mock", complete: async () => queue.shift() ?? done }) as unknown as Opts["driver"];
const toolSpecs = { specs: [], reverseMap: new Map([["broker__propose", "broker.propose_pr_comment"], ["tavily__search", "tavily.search"]]),
  flatFns: new Set(["broker__propose", "tavily__search"]) } as unknown as Opts["toolSpecs"];
upsertEntry({ tool_id: "broker.propose_pr_comment", server_id: "broker", description: "", required_scopes: [], category: "dev",
  capabilities: ["effect_proposal"], tags: [], source: "builtin", install_status: "ready", risk_level: "medium", requires_confirm: false });
const recorder = { run_id: "run-1", onEvent() {}, onPause() {}, onTerminal() {}, onGuard() {} };
const comment = { repo: "o/r", pr_number: 221, body: "x" };

it("origine autoritaire : conversation, run, simulation tirée de test_mode et palier courant ; aucune pause de confirmation", async () => {
  for (const test_mode of [false, true]) {
    const seen: unknown[] = [];
    const res = await runAgenticLoop({ goal: "g", user_id: "bibi", conversation_id: "agentic:c1", driver: driver([call("broker__propose", comment, "p1")]),
      toolSpecs, recorder, test_mode, dispatch: async (_tool, _args, ctx) => { seen.push(ctx.origin); return { ok: true, data: {} }; } });
    assert.equal(res.status, "done", res.error);
    assert.deepEqual(seen, [{ kind: "chat", user_id: "bibi", conversation_id: "agentic:c1", run_id: "run-1", simulation: test_mode, guard_level: "healthy" }]);
  }
});

it("T-PROV-2 : palier constrained → la proposition est refusée par la boucle, jamais dispatchée", async () => {
  const seen: string[] = [];
  const errors = [1, 2, 3, 4, 5].map((i) => call("tavily__search", { q: `r${i}` }, `e${i}`)); // erreurs distinctes → constrained
  await runAgenticLoop({ goal: "g", user_id: "bibi", conversation_id: "agentic:c2", driver: driver([...errors, call("broker__propose", comment, "p1")]),
    toolSpecs, recorder, maxIterations: 12, dispatch: async (tool, args) => {
      seen.push(tool);
      return tool === "tavily.search" ? { ok: false, error: `échec ${String((args as { q: string }).q)}` } : { ok: true, data: {} };
    } });
  assert.ok(!seen.includes("broker.propose_pr_comment"));
});
