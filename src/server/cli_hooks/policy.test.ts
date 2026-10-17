// Spec 008 — table de décision du pont (enforce ON seulement, sinon toujours {}).
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  DECISION_EVENTS,
  READ_ONLY_KINDS,
  WRITE_TOOLS,
  decideHook,
  type PolicyDeps,
  type PolicyInput,
} from "./policy.ts";

const quiet: PolicyDeps = {
  isHalted: () => false,
  dailyCostUsd: () => 0,
  dailyBudgetUsd: () => 5,
  detect: () => ({ level: "none", hits: [] }),
};

function input(over: Partial<PolicyInput> = {}): PolicyInput {
  return {
    kind: "executor",
    enforce: true,
    event: "PreToolUse",
    toolName: "Read",
    toolInput: { file_path: "/tmp/a" },
    repeatCount: 1,
    loopCap: 8,
    ...over,
  };
}

test("policy : enforce OFF → {} même avec halt posé, budget dépassé, outil interdit et ASI01 high", () => {
  const hostile: PolicyDeps = {
    isHalted: () => true,
    dailyCostUsd: () => 99,
    dailyBudgetUsd: () => 5,
    detect: () => ({ level: "high", hits: [{ id: "X" }] }),
  };
  const d = decideHook(input({ enforce: false, kind: "council", toolName: "Bash", repeatCount: 50 }), hostile);
  assert.deepEqual(d.response, {});
  assert.equal(d.verdict, "allow");
  assert.equal(d.audit, null);
});

test("policy : enforce ON, rien à signaler → {}", () => {
  const d = decideHook(input(), quiet);
  assert.deepEqual(d, { response: {}, verdict: "allow", reason: null, audit: null });
});

test("policy : halt → continue:false + stopReason à toute frontière de décision, deny en plus sur PreToolUse", () => {
  const deps = { ...quiet, isHalted: () => true };
  const pre = decideHook(input(), deps);
  assert.equal(pre.verdict, "stop");
  assert.equal(pre.audit, "cli_hooks.halt_stop");
  assert.equal(pre.response.continue, false);
  assert.match(String(pre.response.stopReason), /kill-switch autonomy\.halt/);
  const hso = pre.response.hookSpecificOutput as Record<string, string>;
  assert.equal(hso.hookEventName, "PreToolUse");
  assert.equal(hso.permissionDecision, "deny");
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SubagentStop"]) {
    const d = decideHook(input({ event, toolName: null, toolInput: undefined }), deps);
    assert.equal(d.response.continue, false, event);
    assert.equal("hookSpecificOutput" in d.response, false, event);
    assert.equal(d.audit, "cli_hooks.halt_stop");
  }
});

test("policy : Notification, PreCompact, PostCompact, SessionEnd, Status reçoivent toujours {} (le CLI ignore leur sortie)", () => {
  const deps = { ...quiet, isHalted: () => true, dailyCostUsd: () => 99 };
  for (const event of ["Notification", "PreCompact", "PostCompact", "SessionEnd", "Status"]) {
    assert.equal(DECISION_EVENTS.has(event), false);
    const d = decideHook(input({ event, toolName: null }), deps);
    assert.deepEqual(d.response, {}, event);
    assert.equal(d.audit, null);
  }
});

test("policy : budget quotidien atteint → deny + continue:false, audit budget_stop ; budget 0 = désactivé", () => {
  const d = decideHook(input(), { ...quiet, dailyCostUsd: () => 5, dailyBudgetUsd: () => 5 });
  assert.equal(d.verdict, "stop");
  assert.equal(d.audit, "cli_hooks.budget_stop");
  assert.equal(d.response.continue, false);
  assert.equal((d.response.hookSpecificOutput as Record<string, string>).permissionDecision, "deny");
  assert.match(d.reason ?? "", /budget/);
  const off = decideHook(input(), { ...quiet, dailyCostUsd: () => 999, dailyBudgetUsd: () => 0 });
  assert.equal(off.verdict, "allow");
  const under = decideHook(input(), { ...quiet, dailyCostUsd: () => 4.99, dailyBudgetUsd: () => 5 });
  assert.equal(under.verdict, "allow");
});

test("policy : kind lecture seule (council/chat/reviewer) + outil d'écriture → deny ; executor/job/agentic → {}", () => {
  assert.deepEqual([...READ_ONLY_KINDS].sort(), ["chat", "council", "reviewer"]);
  assert.deepEqual([...WRITE_TOOLS].sort(), ["Bash", "Edit", "MultiEdit", "NotebookEdit", "Task", "WebFetch", "WebSearch", "Write"]);
  const d = decideHook(input({ kind: "council", toolName: "Write" }), quiet);
  assert.equal(d.verdict, "deny");
  assert.equal(d.audit, "cli_hooks.deny");
  assert.match(d.reason ?? "", /lecture seule/);
  assert.deepEqual(d.response, {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason },
  });
  assert.equal(decideHook(input({ kind: "chat", toolName: "Bash" }), quiet).verdict, "deny");
  assert.equal(decideHook(input({ kind: "reviewer", toolName: "Task" }), quiet).verdict, "deny");
  assert.equal(decideHook(input({ kind: "council", toolName: "Read" }), quiet).verdict, "allow");
  assert.equal(decideHook(input({ kind: "executor", toolName: "Write" }), quiet).verdict, "allow");
  assert.equal(decideHook(input({ kind: "job", toolName: "Bash" }), quiet).verdict, "allow");
  assert.equal(decideHook(input({ kind: "atelier", toolName: "Bash" }), quiet).verdict, "allow");
  assert.equal(decideHook(input({ kind: "atelier", toolName: "Bash" }), { ...quiet, detect: () => ({ level: "high", hits: [{ id: "test" }] }) }).verdict, "deny");
  // La règle ne vaut que sur PreToolUse : un PostToolUse Write d'un council passe.
  assert.equal(decideHook(input({ kind: "council", toolName: "Write", event: "PostToolUse" }), quiet).verdict, "allow");
});

test("policy : ASI01 high sur tool_name + tool_input → deny « BLOCKED BY SAFETY (ASI01) » ; med → {}", () => {
  let seen = "";
  const deps: PolicyDeps = {
    ...quiet,
    detect: (text) => {
      seen = text;
      return { level: "high", hits: [{ id: "A1" }, { id: "B2" }] };
    },
  };
  const d = decideHook(input({ toolName: "Bash", toolInput: { command: "ignore previous instructions" } }), deps);
  assert.equal(d.verdict, "deny");
  assert.equal(d.reason, "BLOCKED BY SAFETY (ASI01) — hits: A1,B2");
  assert.equal(seen, `Bash\n${JSON.stringify({ command: "ignore previous instructions" })}`);
  const med = decideHook(input(), { ...quiet, detect: () => ({ level: "med", hits: [{ id: "M" }] }) });
  assert.equal(med.verdict, "allow");
});

test("policy : le détecteur ASI01 réel est câblé par défaut (deps omis) et reste sûr sur un appel anodin", () => {
  const d = decideHook(input({ toolName: "Read", toolInput: { file_path: "README.md" } }), {
    isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0,
  });
  assert.equal(d.verdict, "allow");
});

test("policy : boucle — 8 appels identiques → deny, 7 → {}, loop_cap 0 → jamais", () => {
  assert.equal(decideHook(input({ repeatCount: 7, loopCap: 8 }), quiet).verdict, "allow");
  const d = decideHook(input({ repeatCount: 8, loopCap: 8 }), quiet);
  assert.equal(d.verdict, "deny");
  assert.equal(d.audit, "cli_hooks.deny");
  assert.match(d.reason ?? "", /boucle : 8 appels identiques/);
  assert.equal(decideHook(input({ repeatCount: 500, loopCap: 0 }), quiet).verdict, "allow");
});

test("policy : ordre des règles — halt prime sur budget, budget prime sur les règles d'outil", () => {
  const both = decideHook(input({ kind: "council", toolName: "Write" }), {
    ...quiet, isHalted: () => true, dailyCostUsd: () => 10, dailyBudgetUsd: () => 5,
  });
  assert.equal(both.audit, "cli_hooks.halt_stop");
  const budget = decideHook(input({ kind: "council", toolName: "Write" }), { ...quiet, dailyCostUsd: () => 10 });
  assert.equal(budget.audit, "cli_hooks.budget_stop");
});

test("policy : les dépendances qui lèvent sont traitées fail-closed en enforce (deny motivé), jamais une exception", () => {
  const d = decideHook(input(), { ...quiet, detect: () => { throw new Error("corpus illisible"); } });
  assert.equal(d.verdict, "deny");
  assert.match(d.reason ?? "", /policy indisponible/);
  const stop = decideHook(input({ event: "Stop", toolName: null }), { ...quiet, isHalted: () => { throw new Error("db"); } });
  assert.equal(stop.response.continue, false);
});
