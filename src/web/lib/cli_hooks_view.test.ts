// Spec 008 — réducteur cockpit des événements cli.* (timeline, jauge, état).
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  MAX_TIMELINE_ENTRIES,
  applyCliEvent,
  emptyCliRunView,
  formatContextGauge,
  formatCost,
  gaugeTone,
  isCliEvent,
  isWaitingState,
  stateLabel,
  timelineLabel,
  type CliEvent,
} from "./cli_hooks_view.ts";

const hook = (seq: number, over: Partial<Extract<CliEvent, { type: "cli.hook" }>> = {}): CliEvent => ({
  type: "cli.hook", runId: "r", kind: "executor", seq, ts: `2026-10-13T00:00:${String(seq).padStart(2, "0")}.000Z`, event: "PreToolUse", toolName: "Read", decision: "allow", ...over,
});

test("applyCliEvent : timeline ordonnée par seq, doublons ignorés, deny compté, vue immuable", () => {
  const v0 = emptyCliRunView();
  const v1 = applyCliEvent(v0, hook(2));
  const v2 = applyCliEvent(v1, hook(1, { event: "SessionStart", toolName: undefined, decision: undefined }));
  const v3 = applyCliEvent(v2, hook(3, { toolName: "Bash", decision: "deny", reason: "outil interdit" }));
  const v4 = applyCliEvent(v3, hook(3));
  assert.notEqual(v1, v0);
  assert.deepEqual(v0.hooks, [], "la vue initiale n'est pas mutée");
  assert.deepEqual(v3.hooks.map((h) => h.seq), [1, 2, 3]);
  assert.equal(v3.hooks[0].event, "SessionStart");
  assert.equal("toolName" in v3.hooks[0], false);
  assert.equal(v3.deniedCount, 1);
  assert.equal(v3.hooks[2].reason, "outil interdit");
  assert.equal(v4, v3, "doublon de seq : même référence");
  assert.equal(applyCliEvent(undefined, hook(1)).hooks.length, 1);
});

test("applyCliEvent : plafond d'affichage, les plus anciennes sortent", () => {
  let v = emptyCliRunView();
  for (let seq = 1; seq <= MAX_TIMELINE_ENTRIES + 5; seq += 1) v = applyCliEvent(v, hook(seq));
  assert.equal(v.hooks.length, MAX_TIMELINE_ENTRIES);
  assert.equal(v.hooks[0].seq, 6);
});

test("applyCliEvent : contexte (dernier gagne) et état (sessionId conservé)", () => {
  let v = applyCliEvent(undefined, { type: "cli.context", runId: "r", usedTokens: 1000, windowSize: 200_000, usedPct: 0.5, costUsd: null });
  v = applyCliEvent(v, { type: "cli.context", runId: "r", usedTokens: 42_000, windowSize: 200_000, usedPct: 21, costUsd: 0.12 });
  assert.deepEqual(v.context, { usedTokens: 42_000, windowSize: 200_000, usedPct: 21, costUsd: 0.12 });
  v = applyCliEvent(v, { type: "cli.state", runId: "r", state: "started", sessionId: "sess-1" });
  v = applyCliEvent(v, { type: "cli.state", runId: "r", state: "waiting_human", notificationType: "idle_prompt" });
  assert.equal(v.state, "waiting_human");
  assert.equal(v.sessionId, "sess-1");
  assert.equal(isWaitingState(v.state), true);
  assert.equal(isWaitingState("working"), false);
  assert.equal(isWaitingState(null), false);
});

test("isCliEvent : ne reconnaît que cli.hook / cli.context / cli.state", () => {
  assert.equal(isCliEvent(hook(1)), true);
  assert.equal(isCliEvent({ type: "cli.state", runId: "r", state: "ended" }), true);
  assert.equal(isCliEvent({ type: "turn.complete", conversationId: "c" }), false);
  assert.equal(isCliEvent({ type: "executor.status", runId: "r", status: "done", exitCode: 0 }), false);
});

test("formatage : jauge, coût, tonalité, libellés d'état et de timeline", () => {
  assert.equal(formatContextGauge(null), "contexte inconnu");
  assert.equal(formatContextGauge({ usedTokens: 42_000, windowSize: 200_000, usedPct: 21, costUsd: null }), "42k / 200k (21 %)");
  assert.equal(formatContextGauge({ usedTokens: 1500, windowSize: 0, usedPct: 0, costUsd: 0.1 }), "2k jetons");
  assert.equal(formatContextGauge({ usedTokens: 0, windowSize: 0, usedPct: 0, costUsd: null }), "contexte inconnu");
  assert.equal(formatCost(null), "coût n/a");
  assert.equal(formatCost(undefined), "coût n/a");
  assert.equal(formatCost(Number.NaN), "coût n/a");
  assert.equal(formatCost(0.0123), "$0.0123");
  assert.equal(formatCost(1.5), "$1.500");
  assert.equal(gaugeTone(10), "ok");
  assert.equal(gaugeTone(70), "warn");
  assert.equal(gaugeTone(95), "over");
  assert.equal(stateLabel(null), "hooks en attente");
  assert.equal(stateLabel("waiting_permission"), "attend une permission");
  assert.equal(stateLabel("ended"), "terminé");
  assert.equal(timelineLabel({ seq: 1, ts: "t", event: "PreToolUse", toolName: "Read" }), "→ Read");
  assert.equal(timelineLabel({ seq: 2, ts: "t", event: "PostToolUse" }), "← outil");
  assert.equal(timelineLabel({ seq: 3, ts: "t", event: "Stop" }), "Stop");
});
