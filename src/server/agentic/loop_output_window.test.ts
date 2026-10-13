import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-output-window-"));
process.env.NODE_ENV = "test";
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_DB_PATH = join(scratch, "test.sqlite");
process.env.BOBY_LOG_DIR = join(scratch, "logs");
process.env.BOBY_GATEWAY_KEY = "a".repeat(64);
globalThis.fetch = async () => { throw new Error("NETWORK_DISABLED_BY_TEST"); };

const { runAgenticLoop } = await import("./loop.ts");
const { UNTRUSTED_TOOL_OUTPUT_GUARD } = await import("../security/tool_output_guard.ts");
const { _setPatternsForTest, _resetPatterns } = await import("../safety/asi01_detector.ts");
const { listAuditEvents, setSetting } = await import("../db.ts");
type Options = Parameters<typeof runAgenticLoop>[0];

async function observe(data: string): Promise<string> {
  setSetting("autonomy.halt", "0");
  let observation = "";
  let calls = 0;
  const driver: Options["driver"] = {
    model: "mock-driver",
    async complete(messages) {
      calls++;
      if (calls === 1) return {
        content: "", thinking: "", finish_reason: "tool_calls",
        tool_calls: [{ id: "read-result", name: "fixture__read", arguments: "{}" }],
      };
      observation = String(messages.findLast((m) => m.role === "tool")?.content ?? "");
      return { content: "fixture complete", thinking: "", finish_reason: "stop", tool_calls: [] };
    },
  };
  const result = await runAgenticLoop({
    user_id: "bibi", conversation_id: "agentic:output-window", goal: "Inspecte le résultat de test",
    driver, dispatch: async () => ({ ok: true, data }),
    toolSpecs: {
      specs: [{ type: "function", function: { name: "fixture__read", description: "", parameters: {} } }],
      reverseMap: new Map([["fixture__read", "fixture.read"]]),
    },
  });
  assert.equal(result.status, "done");
  assert.equal(calls, 2);
  return observation;
}

test("la véritable boucle transmet le verdict final d'une longue sortie avec une coupure explicite", async () => {
  const observation = await observe("DEBUT_RESULTAT\n" + "ligne de compilation\n".repeat(900) + "VERDICT_FINAL_ECHEC");
  assert.ok(observation.startsWith(UNTRUSTED_TOOL_OUTPUT_GUARD + "\n\n"));
  assert.ok(observation.includes("DEBUT_RESULTAT"));
  assert.ok(observation.includes("VERDICT_FINAL_ECHEC"), "le verdict terminal ne doit pas disparaître");
  assert.match(observation, /SORTIE TRONQUÉE/);
  assert.ok(observation.length <= 8000);
});

test("un résultat court est transmis à l'identique avec sa garde", async () => {
  const observation = await observe("court");
  assert.equal(observation, UNTRUSTED_TOOL_OUTPUT_GUARD + "\n\n" + JSON.stringify({ ok: true, data: "court" }));
});

test("une injection située au milieu omis est toujours détectée avant la réduction", async () => {
  _setPatternsForTest([{ id: "TEST_OUTPUT_MIDDLE", category: "test", risk: "high", regex: "MIDDLE_INJECTION_FIXTURE", description: "test" }]);
  try {
    const observation = await observe("début ".repeat(2000) + "MIDDLE_INJECTION_FIXTURE" + " fin".repeat(4000));
    assert.ok(!observation.includes("MIDDLE_INJECTION_FIXTURE"));
    assert.ok(observation.startsWith(UNTRUSTED_TOOL_OUTPUT_GUARD + "\n\n"));
    assert.ok(observation.length <= 8000);
    const audits = listAuditEvents(100);
    assert.ok(audits.some((e) => e.kind === "agentic.tool_output_flagged" && JSON.stringify(e).includes("TEST_OUTPUT_MIDDLE")));
  } finally {
    _resetPatterns();
  }
});
