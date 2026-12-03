import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractCodexAnswerAndReasoning,
  extractCodexFailure,
} from "./codex-cli.ts";

describe("Codex CLI — vérité des réponses", () => {
  it("extrait la réponse et le raisonnement d'un run réussi", () => {
    const out = [
      JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "analyse" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "réponse" } }),
    ].join("\n");
    assert.deepEqual(extractCodexAnswerAndReasoning(out), {
      answer: "réponse",
      reasoning: "analyse",
    });
    assert.equal(extractCodexFailure(out), null);
  });

  it("ne transforme jamais un turn.failed JSONL en réponse", () => {
    const out = [
      JSON.stringify({ type: "thread.started", thread_id: "t" }),
      JSON.stringify({ type: "turn.failed", error: { message: "HTTP 500 request id secret" } }),
    ].join("\n");
    assert.equal(extractCodexAnswerAndReasoning(out).answer, "");
    assert.equal(extractCodexFailure(out), "Codex n'a pas pu répondre. Reteste le connecteur dans Réglages.");
  });

  it("résume une erreur d'authentification sans exposer URL ni request id", () => {
    const raw = JSON.stringify({
      type: "turn.failed",
      error: { message: "401 Unauthorized at https://api.openai.com request id abc" },
    });
    const message = extractCodexFailure(raw);
    assert.match(String(message), /pas authentifié/i);
    assert.doesNotMatch(String(message), /https:|request id|abc/i);
  });

  it("préserve une sortie texte simple compatible avec les anciens CLI", () => {
    assert.equal(extractCodexAnswerAndReasoning("réponse simple\n").answer, "réponse simple");
  });
});

describe("Codex CLI : lecture seule dans la copie jetable", () => {
  it("R8 : la lecture seule coupe la recherche web, la construction normale ne change pas", async () => {
    const { buildCodexCliArgs } = await import("./codex-cli.ts");
    const normal = buildCodexCliArgs("/a", "m", true, false, [], ["-c", "pont"]);
    assert.ok(normal.includes('web_search="live"'));
    assert.ok(normal.includes("pont"));
    const seule = buildCodexCliArgs("/a", "m", true, true, [], [], true);
    assert.ok(seule.includes('web_search="disabled"'));
    assert.ok(!seule.includes('web_search="live"'));
    assert.ok(!seule.includes("--search"));
  });
});
