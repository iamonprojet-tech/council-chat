// PR-UX-V2 — Test : extraction du reasoning depuis la sortie JSONL de
// `codex exec --json`. Le shape exact varie d'une version codex à l'autre :
// on couvre les 3 formats connus pour ne pas casser silencieusement.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { extractCodexAnswerAndReasoning } from "../../../src/server/connectors/codex-cli.ts";

describe("extractCodexAnswerAndReasoning", () => {
  it("récupère reasoning depuis ev.type = agent_reasoning", () => {
    const stdout =
      JSON.stringify({ type: "agent_reasoning", text: "je réfléchis A" }) +
      "\n" +
      JSON.stringify({ type: "agent_message", text: "réponse finale" });
    const r = extractCodexAnswerAndReasoning(stdout);
    assert.equal(r.answer, "réponse finale");
    assert.equal(r.reasoning, "je réfléchis A");
  });

  it("récupère reasoning depuis item.type contenant 'reasoning'", () => {
    const stdout =
      JSON.stringify({ item: { type: "reasoning_step", text: "étape 1" } }) +
      "\n" +
      JSON.stringify({ item: { type: "reasoning_step", text: "étape 2" } }) +
      "\n" +
      JSON.stringify({ item: { type: "agent_message", text: "OK" } });
    const r = extractCodexAnswerAndReasoning(stdout);
    assert.equal(r.answer, "OK");
    assert.match(r.reasoning, /étape 1/);
    assert.match(r.reasoning, /étape 2/);
  });

  it("answer-only → reasoning vide", () => {
    const stdout = JSON.stringify({ type: "agent_message", text: "salut" });
    const r = extractCodexAnswerAndReasoning(stdout);
    assert.equal(r.answer, "salut");
    assert.equal(r.reasoning, "");
  });

  it("stdout vide → answer = stdout brut", () => {
    const r = extractCodexAnswerAndReasoning("bonjour brut\n");
    assert.equal(r.answer, "bonjour brut");
    assert.equal(r.reasoning, "");
  });
});
