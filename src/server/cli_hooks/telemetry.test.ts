// Spec 008 — coût et jauge : `result` du stream-json (source de vérité) et payload statusLine (flux live).
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { claudeResultText, parseClaudeResultLine, parseStatusPayload } from "./telemetry.ts";

test("claudeResultText : sortie `--output-format json` → texte du champ result ; sinon null (texte brut, result sans texte, JSON invalide)", () => {
  // Revue Codex PR #196 (P2) : les consommateurs du texte final (stdout_tail du runner) doivent
  // retrouver le résumé lisible quand le pont impose la sortie structurée.
  const json = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "résumé final\nligne 2", session_id: "s", total_cost_usd: 0.1 });
  assert.equal(claudeResultText(`${json}\n`), "résumé final\nligne 2");
  // Lignes parasites avant l'objet (bannière, warning) : seule la dernière ligne non vide compte.
  assert.equal(claudeResultText(`warning: x\n${json}\n\n`), "résumé final\nligne 2");
  assert.equal(claudeResultText("ok\n"), null);
  assert.equal(claudeResultText(""), null);
  assert.equal(claudeResultText("{pas du json"), null);
  assert.equal(claudeResultText(JSON.stringify({ type: "result", result: 42 })), null);
  assert.equal(claudeResultText(JSON.stringify({ type: "assistant", result: "x" })), null);
});

test("result : extrait session_id, total_cost_usd, is_error, num_turns et usage ; champ absent → null, jamais inventé", () => {
  const r = parseClaudeResultLine(JSON.stringify({
    type: "result",
    subtype: "success",
    session_id: "7c0d-sess",
    total_cost_usd: 0.0123,
    is_error: false,
    num_turns: 3,
    duration_ms: 4200,
    usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 },
    result: "ok",
  }));
  assert.deepEqual(r, {
    sessionId: "7c0d-sess",
    costUsd: 0.0123,
    isError: false,
    numTurns: 3,
    durationMs: 4200,
    usage: { inputTokens: 10, outputTokens: 20, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 },
  });
  const sparse = parseClaudeResultLine('{"type":"result"}');
  assert.deepEqual(sparse, { sessionId: null, costUsd: null, isError: null, numTurns: null, durationMs: null, usage: null });
});

test("result : types stricts — coût négatif/infini, session non-string ou trop longue → null sur le champ", () => {
  const r = parseClaudeResultLine(JSON.stringify({
    type: "result", session_id: 42, total_cost_usd: -1, num_turns: "3", usage: { input_tokens: "x", output_tokens: 5 },
  }));
  assert.ok(r);
  assert.equal(r.sessionId, null);
  assert.equal(r.costUsd, null);
  assert.equal(r.numTurns, null);
  assert.deepEqual(r.usage, { inputTokens: null, outputTokens: 5, cacheCreationInputTokens: null, cacheReadInputTokens: null });
  const longSid = parseClaudeResultLine(JSON.stringify({ type: "result", session_id: "s".repeat(129) }));
  assert.equal(longSid?.sessionId, null);
});

test("result : les autres lignes (assistant, texte, JSON cassé, vide) → null", () => {
  assert.equal(parseClaudeResultLine('{"type":"assistant","message":{}}'), null);
  assert.equal(parseClaudeResultLine("=== Résultat ==="), null);
  assert.equal(parseClaudeResultLine("{pas fini"), null);
  assert.equal(parseClaudeResultLine(""), null);
  assert.equal(parseClaudeResultLine("   "), null);
  assert.equal(parseClaudeResultLine("[1,2]"), null);
});

test("status : jauge depuis current_usage, coût depuis cost ; nombres finis ≥ 0, fenêtre > 0", () => {
  const s = parseStatusPayload({
    hook_event_name: "Status",
    cost: { total_cost_usd: 0.5, total_duration_ms: 9000 },
    context_window: {
      total_input_tokens: 150_000,
      total_output_tokens: 4_000,
      context_window_size: 200_000,
      used_percentage: 21,
      current_usage: { input_tokens: 2_000, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 30_000, output_tokens: 500 },
    },
  });
  assert.deepEqual(s, {
    usedTokens: 42_000,
    windowSize: 200_000,
    usedPct: 21,
    costUsd: 0.5,
    durationMs: 9000,
    tokensIn: 150_000,
    tokensOut: 4_000,
  });
});

test("status : sans current_usage → used_percentage × fenêtre ; sans pourcentage → ratio ; valeurs invalides → null", () => {
  const pctOnly = parseStatusPayload({ context_window: { context_window_size: 1_000_000, used_percentage: 12.5 } });
  assert.deepEqual(pctOnly, { usedTokens: 125_000, windowSize: 1_000_000, usedPct: 12.5, costUsd: null, durationMs: null, tokensIn: null, tokensOut: null });
  const ratio = parseStatusPayload({ context_window: { context_window_size: 200_000, current_usage: { input_tokens: 50_000 } } });
  assert.equal(ratio?.usedPct, 25);
  assert.equal(parseStatusPayload({ context_window: { context_window_size: 0, used_percentage: 10 } }), null);
  assert.equal(parseStatusPayload({ context_window: { context_window_size: -5 } }), null);
  assert.equal(parseStatusPayload({ context_window: { context_window_size: 200_000 } }), null);
  assert.equal(parseStatusPayload({}), null);
  assert.equal(parseStatusPayload({ context_window: "oui" }), null);
  const negCost = parseStatusPayload({ cost: { total_cost_usd: -3 }, context_window: { context_window_size: 10, used_percentage: 10 } });
  assert.equal(negCost?.costUsd, null);
  const infPct = parseStatusPayload({ context_window: { context_window_size: 10, used_percentage: Infinity } });
  assert.equal(infPct, null);
});
