// Spec 008 — validation structurelle des trames NDJSON (UNTRUSTED : reflet d'une sortie LLM/outil).
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  FRAME_MAX_BYTES,
  TOOL_INPUT_MAX_BYTES,
  clampStoredPayload,
  parseFrame,
} from "./frame.ts";

const base = { v: 1, run_id: "run-abc_1", token: "t".repeat(64) };
const line = (hook: unknown, over: Record<string, unknown> = {}): string => JSON.stringify({ ...base, hook, ...over });

test("frame : trame valide → run_id, token, hook normalisé", () => {
  const r = parseFrame(line({
    hook_event_name: "PreToolUse",
    session_id: "sess-1",
    tool_name: "Bash",
    tool_use_id: "toolu_01",
    tool_input: { command: "ls" },
    cwd: "/w",
  }));
  assert.ok(r.ok);
  assert.equal(r.runId, "run-abc_1");
  assert.equal(r.token, base.token);
  assert.equal(r.hook.event, "PreToolUse");
  assert.equal(r.hook.sessionId, "sess-1");
  assert.equal(r.hook.toolName, "Bash");
  assert.equal(r.hook.toolUseId, "toolu_01");
  assert.deepEqual(r.hook.toolInput, { command: "ls" });
  assert.equal(r.hook.raw.cwd, "/w");
});

test("frame : Status accepté comme événement (statusLine) ; événement inconnu refusé", () => {
  assert.ok(parseFrame(line({ hook_event_name: "Status", context_window: {} })).ok);
  assert.ok(parseFrame(line({ hook_event_name: "PostToolUseFailure" })).ok);
  const bad = parseFrame(line({ hook_event_name: "UnknownHook" }));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /hook_event_name/);
});

test("frame : rejets structurels — JSON invalide, non-objet, v ≠ 1, run_id/token absents ou mal formés", () => {
  for (const [input, motif] of [
    ["pas du json", /JSON/],
    ["[]", /objet/],
    ["42", /objet/],
    [JSON.stringify({ ...base, v: 2, hook: { hook_event_name: "Stop" } }), /v/],
    [JSON.stringify({ v: 1, token: "x", hook: { hook_event_name: "Stop" } }), /run_id/],
    [JSON.stringify({ v: 1, run_id: "a b", token: "x", hook: { hook_event_name: "Stop" } }), /run_id/],
    [JSON.stringify({ v: 1, run_id: "r".repeat(65), token: "x", hook: { hook_event_name: "Stop" } }), /run_id/],
    [JSON.stringify({ v: 1, run_id: "r", hook: { hook_event_name: "Stop" } }), /token/],
    [JSON.stringify({ v: 1, run_id: "r", token: "", hook: { hook_event_name: "Stop" } }), /token/],
    [JSON.stringify({ v: 1, run_id: "r", token: "x".repeat(300), hook: { hook_event_name: "Stop" } }), /token/],
    [JSON.stringify({ ...base, hook: "Stop" }), /hook/],
    [JSON.stringify({ ...base }), /hook/],
  ] as Array<[string, RegExp]>) {
    const r = parseFrame(input);
    assert.equal(r.ok, false, input.slice(0, 60));
    assert.match(r.error, motif, input.slice(0, 60));
  }
});

test("frame : bornes — session_id ≤ 128, tool_name ≤ 128, tool_input ≤ 64 Kio, trame ≤ 256 Kio", () => {
  assert.equal(parseFrame(line({ hook_event_name: "Stop", session_id: "s".repeat(128) })).ok, true);
  assert.equal(parseFrame(line({ hook_event_name: "Stop", session_id: "s".repeat(129) })).ok, false);
  assert.equal(parseFrame(line({ hook_event_name: "Stop", session_id: 12 })).ok, false);
  assert.equal(parseFrame(line({ hook_event_name: "PreToolUse", tool_name: "T".repeat(128) })).ok, true);
  assert.equal(parseFrame(line({ hook_event_name: "PreToolUse", tool_name: "T".repeat(129) })).ok, false);
  assert.equal(parseFrame(line({ hook_event_name: "PreToolUse", tool_name: ["Bash"] })).ok, false);
  const big = parseFrame(line({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { content: "x".repeat(TOOL_INPUT_MAX_BYTES) } }));
  assert.equal(big.ok, false);
  assert.match(big.error, /tool_input/);
  const huge = parseFrame(line({ hook_event_name: "Stop", note: "y".repeat(FRAME_MAX_BYTES) }));
  assert.equal(huge.ok, false);
  assert.match(huge.error, /256/);
});

test("frame : tool_use_id invalide est ignoré (null), pas une cause de rejet", () => {
  const r = parseFrame(line({ hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: { x: 1 } }));
  assert.ok(r.ok);
  assert.equal(r.hook.toolUseId, null);
});

test("clampStoredPayload : ≤ 8 Kio ; tool_input volumineux remplacé par un aperçu ; sinon squelette", () => {
  const small = clampStoredPayload({ hook_event_name: "Stop", session_id: "s" });
  assert.deepEqual(JSON.parse(small), { hook_event_name: "Stop", session_id: "s" });
  const big = clampStoredPayload({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { content: "z".repeat(20_000) } });
  assert.ok(Buffer.byteLength(big, "utf8") <= 8192);
  const parsed = JSON.parse(big) as { tool_input: { _truncated: boolean; preview: string }; tool_name: string };
  assert.equal(parsed.tool_name, "Write");
  assert.equal(parsed.tool_input._truncated, true);
  assert.ok(parsed.tool_input.preview.length <= 2048);
  const wide = clampStoredPayload({ hook_event_name: "Stop", a: "x".repeat(5000), b: "y".repeat(5000) });
  assert.ok(Buffer.byteLength(wide, "utf8") <= 8192);
  assert.deepEqual(JSON.parse(wide), { hook_event_name: "Stop", truncated: true });
});
