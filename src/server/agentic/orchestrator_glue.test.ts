// P1 v1 — Tests du glue orchestrateur ↔ boucle agentique (driver/dispatch mockés).

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import Fastify from "fastify";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-glue-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_GATEWAY_KEY = "b".repeat(64);

const { runAgenticDirectTurn } = await import("./orchestrator_glue.ts");
const { createConversation } = await import("../db.ts");
const { upsertEntry, _resetForTest } = await import("../mcp/gateway/tools_registry.ts");
const { registerAgenticRoutes } = await import("./routes.ts");
const { getRun, listRuns } = await import("./store.ts");
const { setAutonomyHalt } = await import("../autonomy/halt.ts");

type ToolDriver = Parameters<typeof runAgenticDirectTurn>[2]["driver"];
type Emit = Parameters<typeof runAgenticDirectTurn>[1];
type Resp = Awaited<ReturnType<ToolDriver["complete"]>>;

class MockDriver {
  readonly model = "mock/driver";
  private readonly queue: Resp[];
  constructor(queue: Resp[]) {
    this.queue = queue;
  }
  async complete(): Promise<Resp> {
    const n = this.queue.shift();
    if (!n) throw new Error("exhausted");
    return n;
  }
}
function toolCall(name: string, argsObj: Record<string, unknown>): Resp {
  return {
    content: "",
    thinking: "",
    tool_calls: [{ id: "c1", name, arguments: JSON.stringify({ args: argsObj }) }],
    finish_reason: "tool_calls",
  };
}
function finalText(t: string): Resp {
  return { content: t, thinking: "", tool_calls: [], finish_reason: "stop" };
}
function newConv(): string {
  return createConversation("test", "direct").id;
}
function collector() {
  const events: Array<Record<string, unknown>> = [];
  const emit = ((e: unknown) => events.push(e as Record<string, unknown>)) as Emit;
  return { events, emit };
}

describe("runAgenticDirectTurn", () => {
  it("émet message.created, une ligne par outil, puis le texte final", async () => {
    _resetForTest();
    upsertEntry({
      tool_id: "tavily.search",
      server_id: "tavily",
      description: "Recherche web",
      install_status: "ready",
      risk_level: "low",
      requires_confirm: false,
    });
    const { events, emit } = collector();
    const driver = new MockDriver([
      toolCall("tavily__search", { query: "x" }),
      finalText("Réponse finale au sujet."),
    ]) as ToolDriver;

    let dispatched = false;
    await runAgenticDirectTurn(
      { conversationId: newConv(), text: "cherche X" },
      emit,
      {
        driver,
        dispatch: async () => {
          dispatched = true;
          return { ok: true, data: { items: 1 } };
        },
      },
    );

    assert.equal(dispatched, true, "l'outil ready doit être dispatché");
    const types = events.map((e) => e.type);
    assert.ok(types.includes("message.created"));
    const done = events.find((e) => e.type === "message.done")!;
    assert.equal(done.status, "done");
    const chunks = events
      .filter((e) => e.type === "message.chunk.batch")
      .map((e) => e.delta as string)
      .join("");
    assert.match(chunks, /🔧 tavily\.search ✓/);
    assert.match(chunks, /Réponse finale/);
  });

  it("surfacing needs_confirm : message de pause pointant vers la reprise (L1.2)", async () => {
    _resetForTest();
    upsertEntry({
      tool_id: "danger.delete",
      server_id: "x",
      description: "supprime",
      install_status: "ready",
      risk_level: "high",
      requires_confirm: true,
    });
    const { events, emit } = collector();
    const driver = new MockDriver([toolCall("danger__delete", { id: 1 })]) as ToolDriver;

    await runAgenticDirectTurn({ conversationId: newConv(), text: "supprime" }, emit, {
      driver,
      dispatch: async () => ({ ok: true }),
    });

    const chunks = events
      .filter((e) => e.type === "message.chunk.batch")
      .map((e) => e.delta as string)
      .join("");
    assert.match(chunks, /votre accord/);
    // Le message renvoie à l'écran « À valider », sans adresse technique.
    assert.match(chunks, /À valider/);
    assert.doesNotMatch(chunks, /POST |\/api\//, "aucune adresse technique montrée à l'utilisateur");
    assert.match(chunks, /danger\.delete/);
    const done = events.find((e) => e.type === "message.done")!;
    assert.equal(done.status, "done");
  });

  it("reprend publiquement un run en pause et respecte immédiatement le kill-switch", async () => {
    _resetForTest();
    upsertEntry({
      tool_id: "danger.coverage_delete",
      server_id: "coverage",
      description: "action de test soumise à approbation",
      install_status: "ready",
      risk_level: "high",
      requires_confirm: true,
    });
    const conversationId = newConv();
    const { emit } = collector();
    const driver = new MockDriver([
      toolCall("danger__coverage_delete", { id: "fixture" }),
    ]) as ToolDriver;

    Object.defineProperty(driver, "identity", { value: { version: 1, provider: "cli", model: driver.model, executable: process.env.CLAUDE_CLI ?? "claude" } });
    await runAgenticDirectTurn({ conversationId, text: "action à confirmer" }, emit, {
      driver,
      dispatch: async () => ({ ok: true }),
    });
    const paused = listRuns("bibi", 20).find((run) => run.conversation_id === conversationId);
    assert.ok(paused);
    assert.equal(paused.status, "needs_confirm");
    assert.ok(paused.confirm_id);

    const app = Fastify({ logger: false });
    registerAgenticRoutes(app);
    setAutonomyHalt(true, "coverage-test");
    try {
      await app.ready();
      const response = await app.inject({
        method: "POST",
        url: `/api/agentic/runs/${paused.id}/approve`,
        headers: { "x-boby-user": "bibi", "content-type": "application/json" },
        payload: { decision: "denied" },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().status, "aborted");
      assert.equal(response.json().decision, "denied");
      assert.equal(response.json().run_id, paused.id);
      assert.deepEqual(response.json().approval_receipt, {
        run_id: paused.id,
        tool_id: "danger.coverage_delete",
        decision: "denied",
        status: "aborted",
      });
      assert.equal(getRun(paused.id)?.status, "aborted");
      assert.equal(getRun(paused.id)?.confirm_id, null);
      assert.equal(getRun(paused.id)?.pending_tool_id, null);

      // Un refresh du panneau relit le reçu depuis la trace persistée du même
      // run terminal ; il ne dépend pas du state React créé par le POST.
      const listing = await app.inject({
        method: "GET",
        url: "/api/agentic/runs",
        headers: { "x-boby-user": "bibi" },
      });
      assert.equal(listing.statusCode, 200, listing.body);
      const terminal = listing.json().runs.find((candidate: { id: string }) => candidate.id === paused.id);
      assert.deepEqual(terminal.approval_receipt, response.json().approval_receipt);

      const detail = await app.inject({
        method: "GET",
        url: `/api/agentic/runs/${paused.id}`,
        headers: { "x-boby-user": "bibi" },
      });
      assert.equal(detail.statusCode, 200, detail.body);
      assert.ok(detail.json().events.some((event: { fn_name: string; tool_id: string | null }) =>
        event.fn_name === "human_approval" && event.tool_id === "danger.coverage_delete"));
    } finally {
      setAutonomyHalt(false, "coverage-test");
      await app.close();
    }
  });
});

describe("reprise après accord : la suite rejoint la discussion", () => {
  it("écrit un nouveau message avec les outils appelés et la réponse finale", async () => {
    const { recordAgenticResume } = await import("./orchestrator_glue.ts");
    const { listMessages } = await import("../db.ts");
    const conv = createConversation("reprise", "agentique");
    recordAgenticResume(conv.id, "opus", {
      ok: true, status: "done", final_text: "Voici le résultat.", iterations: 2,
      tool_events: [{ iteration: 1, fn_name: "read", tool_id: "mcp:docs.read", args: {}, ok: true }],
    });
    const [msg] = listMessages(conv.id);
    assert.equal(msg!.role, "assistant");
    assert.equal(msg!.author_name, "Agent (opus)");
    assert.equal(msg!.status, "done");
    assert.match(msg!.content, /🔧 mcp:docs\.read ✓/);
    assert.match(msg!.content, /Voici le résultat\.$/);
  });

  it("dit chaque issue en clair, sans adresse technique", async () => {
    const { agenticOutcome } = await import("./orchestrator_glue.ts");
    const base = { ok: false, final_text: null, iterations: 1, tool_events: [] };
    const pause = agenticOutcome({ ...base, status: "needs_confirm", needs_confirm: { confirm_id: "c1", tool_id: "mcp:docs.read", reason: "r" } });
    assert.match(pause.text, /À valider/);
    assert.doesNotMatch(pause.text, /POST |\/api\//);
    assert.equal(agenticOutcome({ ...base, status: "error", error: "panne" }).status, "error");
    assert.match(agenticOutcome({ ...base, status: "error", error: "panne" }).text, /panne/);
    assert.equal(agenticOutcome({ ...base, ok: true, status: "done", final_text: null }).text, "(aucune réponse)");
  });
});
