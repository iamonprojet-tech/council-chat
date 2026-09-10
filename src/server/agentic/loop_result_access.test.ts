import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-context-loop-"));
process.env.NODE_ENV = "test";
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_DB_PATH = join(scratch, "db.sqlite");
process.env.BOBY_LOG_DIR = join(scratch, "logs");
process.env.BOBY_GATEWAY_KEY = "b".repeat(64);
globalThis.fetch = async () => { throw new Error("NETWORK_DISABLED_BY_TEST"); };
const { runAgenticLoop, resumeAgenticLoop } = await import("./loop.ts");
const { createRun, getRun, listEvents } = await import("./store.ts");
const { dbRecorder } = await import("./run_recorder.ts");
const { setSetting } = await import("../db.ts");
const { UNTRUSTED_TOOL_OUTPUT_GUARD } = await import("../security/tool_output_guard.ts");
type Options = Parameters<typeof runAgenticLoop>[0];
type Response = Awaited<ReturnType<Options["driver"]["complete"]>>;
const finish = (): Response => ({ content: "Preuve centrale retrouvée", thinking: "", finish_reason: "stop", tool_calls: [] });
const call = (name: string, args: object, id: string): Response => ({ content: "", thinking: "", finish_reason: "tool_calls",
  tool_calls: [{ id, name, arguments: JSON.stringify(args) }] });
function fixture() {
  setSetting("autonomy.halt", "0");
  const run = createRun({ user_id: "bibi", conversation_id: "agentic:context", goal: "Retrouve la preuve", model: "fixture" });
  const toolSpecs: NonNullable<Options["toolSpecs"]> = {
    specs: [{ type: "function", function: { name: "fixture__read", description: "lecture", parameters: {} } }],
    reverseMap: new Map([["fixture__read", "fixture.read"]]),
  };
  return { run, toolSpecs, recorder: dbRecorder(run.id) };
}

test("vraie boucle : retrouve le milieu, protège les données et conserve une référence consultable", async () => {
  const { run, toolSpecs, recorder } = fixture();
  let step = 0;
  let dispatches = 0;
  let reference = "";
  const content = "avant ".repeat(4000) + "PREUVE_CENTRALE: 47" + " après".repeat(4000);
  const driver: Options["driver"] = { model: "fixture", async complete(messages, tools) {
    step++;
    if (step === 1) return call("fixture__read", {}, "call-source");
    const observation = String(messages.findLast((m) => m.role === "tool")!.content);
    assert.ok(observation.startsWith(UNTRUSTED_TOOL_OUTPUT_GUARD + "\n\n"));
    assert.ok(observation.length <= 8000);
    if (step === 2) {
      assert.ok(!observation.includes("PREUVE_CENTRALE"), "la fenêtre seule perd le milieu");
      const ref = JSON.parse(/RÉSULTAT COMPLET (\{.*\}) —/.exec(observation)![1]!);
      reference = ref.result_id;
      assert.ok(tools.some((t) => t.function.name === "boby__read_result"));
      return call("boby__read_result", { result_id: reference, query: "PREUVE_CENTRALE" }, "call-passage");
    }
    const passage = JSON.parse(observation.slice(UNTRUSTED_TOOL_OUTPUT_GUARD.length + 2));
    assert.ok(passage.ok && passage.data.found);
    assert.ok(passage.data.text.includes("PREUVE_CENTRALE: 47"));
    assert.equal(passage.data.result_id, reference);
    return finish();
  } };
  const result = await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
    driver, toolSpecs, recorder, dispatch: async () => { dispatches++; return { ok: true, data: content }; } });
  assert.equal(result.status, "done");
  assert.equal(dispatches, 1, "lire un résultat n'exécute pas un outil extérieur");
  assert.equal(recorder.results!.list().length, 1);
  assert.equal(toolSpecs.specs.length, 1, "le bundle fourni n'est pas muté");
  assert.deepEqual(listEvents(run.id).map((e) => e.tool_id), ["fixture.read", "boby.read_result"]);
  assert.equal(getRun(run.id)!.final_text, "Preuve centrale retrouvée");
});

test("échec ou saturation du stockage : aucune référence fictive", async () => {
  for (const fail of [false, true]) {
    const { run, toolSpecs, recorder } = fixture();
    recorder.results!.save = () => { if (fail) throw new Error("disque indisponible"); return null; };
    let step = 0;
    const driver: Options["driver"] = { model: "fixture", async complete(messages) {
      if (++step === 1) return call("fixture__read", {}, "read");
      const text = String(messages.findLast((m) => m.role === "tool")!.content);
      assert.match(text, /RÉSULTAT COMPLET NON CONSERVÉ/);
      assert.ok(!text.includes('"result_id"'));
      return finish();
    } };
    await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
      driver, recorder, toolSpecs, dispatch: async () => ({ ok: true, data: "x".repeat(20000) }) });
  }
});

test("reprise avec les mêmes références et refus d'une capacité étrangère", async () => {
  const { run, toolSpecs, recorder } = fixture();
  const ref = recorder.results!.save("contenu utile retrouvé après pause", { tool_call_id: "before", tool_id: "fixture.read", iteration: 1 })!;
  let step = 0;
  const driver: Options["driver"] = { model: "fixture", async complete(messages) {
    if (++step === 1) return call("boby__read_result", { result_id: ref.result_id }, "read-after");
    assert.ok(String(messages.at(-1)!.content).includes("retrouvé après pause"));
    return finish();
  } };
  const result = await resumeAgenticLoop({ user_id: run.user_id, conversation_id: run.conversation_id,
    driver, toolSpecs, recorder: dbRecorder(run.id), messages: [],
    pending: { queue: [], iteration: 1, total_tool_calls: 1 }, headDecision: "denied",
    dispatch: async () => { throw new Error("aucun dispatch attendu"); } });
  assert.equal(result.status, "done");
  await assert.rejects(runAgenticLoop({ goal: "g", user_id: "autre", conversation_id: run.conversation_id,
    driver, toolSpecs, recorder }), /étrangère/);
});

test("lectures soumises au compteur partagé, noms sans collision et erreur de lecture explicite", async () => {
  for (const cap of [1, 2]) {
    const { run, toolSpecs, recorder } = fixture();
    toolSpecs.reverseMap.set("boby__read_result", "fixture.other");
    toolSpecs.specs.push({ type: "function", function: { name: "boby__read_result", description: "externe", parameters: {} } });
    recorder.results!.read = () => { throw new Error("base indisponible"); };
    let step = 0;
    const driver: Options["driver"] = { model: "fixture", async complete(messages, tools) {
      assert.ok(tools.some((t) => t.function.name === "boby__read_result_"));
      if (++step === 1) return call("fixture__read", {}, "source");
      if (step === 2) return call("boby__read_result_", { result_id: "absent" }, "passage");
      assert.match(String(messages.at(-1)!.content), cap === 1 ? /limite d'appels/ : /Lecture du résultat indisponible/);
      return finish();
    } };
    await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
      driver, toolSpecs, recorder, maxToolCalls: cap, dispatch: async () => ({ ok: true, data: "court" }) });
    assert.equal(recorder.results!.list().length, 0);
  }
});

test("les secrets reconnus sont masqués avant stockage et affichage", async () => {
  const { run, toolSpecs, recorder } = fixture();
  const fake = "sk-" + "q".repeat(30);
  let step = 0;
  const driver: Options["driver"] = { model: "fixture", async complete(messages) {
    if (++step === 1) return call("fixture__read", {}, "read");
    assert.ok(!String(messages.at(-1)!.content).includes(fake));
    return finish();
  } };
  const result = await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
    driver, toolSpecs, recorder, dispatch: async () => ({ ok: true, data: fake + "x ".repeat(10000) }) });
  const ref = recorder.results!.list()[0]!;
  const read = recorder.results!.read({ result_id: ref.result_id });
  assert.ok(read.ok && !read.data.text.includes(fake));
  assert.ok(!JSON.stringify(result.tool_events).includes(fake), "les événements publics masquent aussi le secret");
  assert.ok(!JSON.stringify(listEvents(run.id)).includes(fake), "les aperçus persistés masquent aussi le secret");
});

test("une erreur d'outil terminale masque les secrets dans les événements et la fin persistée", async () => {
  const { run, toolSpecs, recorder } = fixture();
  const fake = "sk-" + "v".repeat(30);
  const result = await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
    driver: { model: "fixture", async complete() { return call("fixture__read", {}, "error"); } },
    toolSpecs, recorder, dispatch: async () => ({ ok: false, terminal: true, error: "Échec pour " + fake }) });
  assert.equal(result.status, "error");
  assert.ok(!JSON.stringify(result).includes(fake));
  assert.ok(!JSON.stringify(listEvents(run.id)).includes(fake));
  assert.ok(!JSON.stringify(getRun(run.id)).includes(fake));
});


test("une erreur d’outil sans diagnostic reste une erreur observable sans faire tomber la boucle", async () => {
  const { run, toolSpecs, recorder } = fixture();
  let step = 0;
  const result = await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
    driver: { model: "fixture", async complete() { return ++step === 1 ? call("fixture__read", {}, "error-no-detail") : finish(); } },
    toolSpecs, recorder, dispatch: async () => ({ ok: false }) });
  assert.equal(result.tool_events[0]!.ok, false);
  assert.equal(result.tool_events[0]!.result_preview, "error: ");
  assert.equal(listEvents(run.id)[0]!.ok, false);
});
