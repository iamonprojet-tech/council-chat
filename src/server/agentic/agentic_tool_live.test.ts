// Bureau v3 — `agentic.tool` : début (avant l'exécution) puis fin d'un outil d'un run
// agentique, IA réelles du run, `fnName` redigé, jamais `args` ni résultat ; l'objet
// court ne part que sur le WebSocket (jamais en base).
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-tool-live-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.NODE_ENV = "test";

const store = await import("./store.ts");
const { dbRecorder } = await import("./run_recorder.ts");
const { addLiveEmit } = await import("../live.ts");
const { runAgenticLoop } = await import("./loop.ts");
const { db } = await import("../db.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;
type Driver = Parameters<typeof runAgenticLoop>[0]["driver"];
type Resp = Awaited<ReturnType<Driver["complete"]>>;

const SECRET_FN = `${"sk"}-${"ant"}-api03-${"A".repeat(28)}`; // clé factice assemblée (gitleaks, §9)

test("agentic.tool : start avant l'exécution puis end avec ok ; agentIds du run ; ni args ni résultat ; objet hors base", async () => {
  store._resetForTest();
  const run = store.createRun({
    user_id: "bibi", conversation_id: "c", goal: "g", model: "opus",
    driver_identity: { version: 1, provider: "cli", model: "opus", executable: "claude" },
  });
  const emitted: Array<Extract<ServerEvent, { type: "agentic.tool" }>> = [];
  const off = addLiveEmit((e) => { if (e.type === "agentic.tool") emitted.push(e); });
  const queue: Resp[] = [
    { content: "", thinking: "", finish_reason: "tool_calls",
      tool_calls: [
        { id: "c1", name: "filesystem__read_text_file", arguments: JSON.stringify({ args: { path: "/home/bibi/docs/plan.md" } }) },
        { id: "c2", name: SECRET_FN, arguments: "{}" },
        { id: "c3", name: "jean@example.com /home/bibi/prive.txt", arguments: "{}" },
      ] },
    { content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" },
  ];
  const runIds: Array<string | undefined> = [];
  const driver: Driver = {
    model: "mock",
    async complete(_m, _t, _s, runId) {
      runIds.push(runId);
      return queue.shift()!;
    },
  };
  let startSeenAtDispatch = false;
  try {
    const result = await runAgenticLoop({
      goal: "lire le plan", user_id: "bibi", conversation_id: "c", driver,
      toolSpecs: {
        specs: [{ type: "function", function: { name: "filesystem__read_text_file", description: "", parameters: {} } }],
        reverseMap: new Map([["filesystem__read_text_file", "filesystem.read_text_file"], [SECRET_FN, "t.secret"]]),
      },
      dispatch: async () => {
        if (emitted.length === 1) startSeenAtDispatch = emitted[0].phase === "start";
        return { ok: true, data: "contenu confidentiel du plan" };
      },
      recorder: dbRecorder(run.id),
    });
    assert.equal(result.status, "done");
  } finally {
    off();
  }

  assert.deepEqual(runIds, [run.id, run.id], "le driver reçoit le run piloté (parentRunId du run CLI)");
  assert.equal(startSeenAtDispatch, true, "start émis AVANT l'exécution de l'outil");
  const [start, end, secretStart, secretEnd, unknown] = emitted;
  assert.equal(emitted.length, 5);
  assert.deepEqual({ ...start, at: "" }, {
    type: "agentic.tool", runId: run.id, agentIds: ["claude"], fnName: "filesystem__read_text_file",
    phase: "start", at: "", object: "plan.md",
  });
  assert.deepEqual({ ...end, at: "" }, {
    type: "agentic.tool", runId: run.id, agentIds: ["claude"], fnName: "filesystem__read_text_file",
    phase: "end", ok: true, at: "",
  });
  // Nom d'outil du catalogue : passé par redactText au début comme à la fin.
  assert.deepEqual([secretStart.phase, secretEnd.phase], ["start", "end"]);
  assert.equal([secretStart, secretEnd].some((e) => e.fnName.includes(SECRET_FN)), false, "fnName passé par redactText");
  // Outil inconnu : refusé avant toute exécution → seulement `end`, nom redigé.
  assert.equal(unknown.phase, "end");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.fnName, "outil_inconnu", "nom libre du modèle jamais diffusé");
  const wire = JSON.stringify(emitted);
  assert.equal(wire.includes("args"), false);
  assert.equal(wire.includes("jean@example.com"), false);
  assert.equal(wire.includes("/home/bibi"), false);
  assert.equal(wire.includes("contenu confidentiel"), false);
  assert.match(start.at, /^\d{4}-\d{2}-\d{2}T/);

  // L'objet court n'est écrit nulle part en base : aucune colonne ni valeur dédiée.
  const rows = db.prepare("SELECT * FROM agentic_run_events WHERE run_id=?").all(run.id) as Array<Record<string, unknown>>;
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(Object.hasOwn(row, "object"), false);
    assert.equal(Object.values(row).includes("plan.md"), false);
  }
});

test("agentic.tool : sans émetteur branché, la boucle et la persistance restent intactes", () => {
  store._resetForTest();
  const run = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  const rec = dbRecorder(run.id);
  rec.onToolStart?.({ fn_name: "x", tool_id: "x.y", args: {} });
  rec.onEvent({ iteration: 1, fn_name: "x", tool_id: "x.y", args: {}, ok: true });
  assert.equal(store.listEvents(run.id).length, 1);
});

test("agentic.tool : un crochet de début qui lève ne casse pas la boucle", async () => {
  const queue: Resp[] = [
    { content: "", thinking: "", finish_reason: "tool_calls", tool_calls: [{ id: "c1", name: "t__a", arguments: "{}" }] },
    { content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" },
  ];
  const ended: boolean[] = [];
  const result = await runAgenticLoop({
    goal: "g", user_id: "bibi", conversation_id: "c",
    driver: { model: "mock", complete: async () => queue.shift()! },
    toolSpecs: { specs: [{ type: "function", function: { name: "t__a", description: "", parameters: {} } }], reverseMap: new Map([["t__a", "t.a"]]) },
    dispatch: async () => ({ ok: true, data: "ok" }),
    recorder: {
      onToolStart() { throw new Error("diffusion en panne"); },
      onEvent(e) { ended.push(e.ok); },
      onPause() {},
      onTerminal() {},
    },
  });
  assert.equal(result.status, "done");
  assert.deepEqual(ended, [true]);
});
