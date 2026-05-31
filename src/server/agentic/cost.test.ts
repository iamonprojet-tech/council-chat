// Tests de la comptabilité coût agentique (6.A.1).

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-cost-")), "test.sqlite");

const { priceForModel, estimateCallCostUsd, getRunCostCapUsd } = await import("./cost.ts");

describe("priceForModel", () => {
  it("reconnaît les familles principales", () => {
    assert.ok(priceForModel("claude-opus-4-8").out > priceForModel("claude-sonnet-4-6").out);
    assert.ok(priceForModel("anthropic/claude-haiku-4-5").in < priceForModel("opus").in);
    assert.equal(priceForModel("google/gemini-3-pro").in, 2.5);
  });
  it("modèle inconnu → tarif par défaut (cher, sûr)", () => {
    assert.deepEqual(priceForModel("un-modele-exotique"), { in: 5, out: 15 });
  });
});

describe("estimateCallCostUsd", () => {
  it("utilise le usage RÉEL si fourni", () => {
    // opus : in 15, out 75 $/Mtok. 1000 in + 2000 out = (1000*15 + 2000*75)/1e6
    const usd = estimateCallCostUsd("opus", [], null, { input_tokens: 1000, output_tokens: 2000 });
    assert.ok(Math.abs(usd - (1000 * 15 + 2000 * 75) / 1_000_000) < 1e-9);
  });
  it("supporte prompt_tokens/completion_tokens (format OpenAI)", () => {
    const usd = estimateCallCostUsd("gpt-5", [], null, { prompt_tokens: 100, completion_tokens: 50 });
    assert.ok(usd > 0);
  });
  it("estime par chars si pas de usage", () => {
    const msgs = [{ role: "user", content: "x".repeat(4000) }];
    const usd = estimateCallCostUsd("sonnet", msgs, { content: "y".repeat(400) });
    assert.ok(usd > 0, "coût estimé > 0 à partir des chars");
  });
  it("ne throw pas sur entrées vides", () => {
    assert.equal(typeof estimateCallCostUsd("x", [], null, null), "number");
  });
  it("retourne TOUJOURS un nombre fini ≥ 0 (jamais NaN — source du bypass kill-switch)", () => {
    const cases: Array<Parameters<typeof estimateCallCostUsd>> = [
      ["opus", [], null, null],
      ["", [{ role: "x" }], { content: "" }, {}],
      ["sonnet", [{ a: 1 } as unknown as Record<string, unknown>], null, { input_tokens: 0, output_tokens: 0 }],
      ["gpt-5", [{ role: "user", content: "z".repeat(10_000) }], { content: "w".repeat(5000), tool_calls: [{ x: 1 }] }, null],
    ];
    for (const c of cases) {
      const usd = estimateCallCostUsd(...c);
      assert.ok(Number.isFinite(usd) && usd >= 0, `coût doit être fini ≥0, obtenu ${usd}`);
    }
  });
});

describe("getRunCostCapUsd", () => {
  it("défaut 2.0 USD", () => {
    assert.equal(getRunCostCapUsd(), 2.0);
  });
});
