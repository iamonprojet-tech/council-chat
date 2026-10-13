// Spec 008 — fin et attente d'un run détectées par les hooks, sans heuristique sur le texte.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { nextRunState, type CliRunState } from "./state.ts";

/** État APRÈS chaque événement (un `null` de nextRunState = l'état courant est conservé). */
function replay(events: Array<[string, Record<string, unknown>?]>): CliRunState[] {
  let state: CliRunState = "registered";
  const out: CliRunState[] = [];
  for (const [event, payload] of events) {
    const next = nextRunState(state, event, payload ?? {});
    if (next) state = next;
    out.push(state);
  }
  return out;
}

test("state : SessionStart → PreToolUse → PostToolUse → Notification(idle_prompt) → Stop → SessionEnd", () => {
  assert.deepEqual(
    replay([
      ["SessionStart"],
      ["PreToolUse"],
      ["PostToolUse"],
      ["Notification", { notification_type: "idle_prompt" }],
      ["Stop"],
      ["SessionEnd"],
    ]),
    ["started", "working", "working", "waiting_human", "stopped", "ended"],
  );
});

test("state : Notification permission_prompt → waiting_permission ; agent_needs_input → waiting_human ; autre → inchangé", () => {
  assert.equal(nextRunState("working", "Notification", { notification_type: "permission_prompt" }), "waiting_permission");
  assert.equal(nextRunState("working", "Notification", { notification_type: "agent_needs_input" }), "waiting_human");
  assert.equal(nextRunState("working", "Notification", { notification_type: "auth_success" }), null);
  assert.equal(nextRunState("working", "Notification", {}), null);
});

test("state : UserPromptSubmit → working ; PreCompact → compacting ; PostCompact → working", () => {
  assert.deepEqual(replay([["UserPromptSubmit"], ["PreCompact"], ["PostCompact"]]), ["working", "compacting", "working"]);
});

test("state : Stop avec stop_hook_active:true ne change rien ; SubagentStop et Status non plus", () => {
  assert.equal(nextRunState("working", "Stop", { stop_hook_active: true }), null);
  assert.equal(nextRunState("working", "Stop", { stop_hook_active: false }), "stopped");
  assert.equal(nextRunState("working", "SubagentStop", {}), null);
  assert.equal(nextRunState("working", "Status", {}), null);
});

test("state : `close` du processus → ended (autoritaire), même déjà stopped ; ended est terminal", () => {
  assert.equal(nextRunState("stopped", "close", {}), "ended");
  assert.equal(nextRunState("working", "close", {}), "ended");
  assert.equal(nextRunState("ended", "PreToolUse", {}), null);
  assert.equal(nextRunState("ended", "SessionStart", {}), null);
});

test("state : une transition vers l'état courant est un non-événement (null)", () => {
  assert.equal(nextRunState("working", "PostToolUse", {}), null);
  assert.equal(nextRunState("started", "SessionStart", {}), null);
});

test("state : événement inconnu → null", () => {
  assert.equal(nextRunState("working", "Inconnu", {}), null);
});
