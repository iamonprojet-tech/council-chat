// Tests pour agent-builder.ts.
//
// Tests UNITAIRES uniquement : on vérifie la construction du RunAgentOptions
// renvoyé (command, args, env, timeout), pas l'exécution effective de claude
// (qui demande creds + network). L'exécution est testée bout-en-bout
// manuellement en E2E live via Telegram.

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  buildAgentForJob,
  buildClaudeAgent,
  buildStubAgent,
  extractUserPrompt,
} from "./agent-builder.ts";

// Snapshot/restore de l'env autour de chaque test pour ne pas leaker
// d'état entre tests (les builders lisent process.env).
const SAVED_KEYS = [
  "BOBY_AGENT",
  "BOBY_CLAUDE_BIN",
  "BOBY_CLAUDE_TIMEOUT_MS",
  "BOBY_CLAUDE_MODEL",
  "HOME",
];

let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const k of SAVED_KEYS) savedEnv[k] = process.env[k];
  // Reset à un état connu pour les tests
  delete process.env.BOBY_AGENT;
  delete process.env.BOBY_CLAUDE_BIN;
  delete process.env.BOBY_CLAUDE_TIMEOUT_MS;
  delete process.env.BOBY_CLAUDE_MODEL;
});

afterEach(() => {
  for (const k of SAVED_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("extractUserPrompt", () => {
  it("returns string intent as-is", () => {
    assert.equal(extractUserPrompt("hello"), "hello");
  });

  it("extracts .intent from Telegram-shaped object", () => {
    assert.equal(
      extractUserPrompt({ intent: "fais X", source: "telegram", chat_id: 42 }),
      "fais X",
    );
  });

  it("falls back to .prompt then .text", () => {
    assert.equal(extractUserPrompt({ prompt: "p" }), "p");
    assert.equal(extractUserPrompt({ text: "t" }), "t");
  });

  it("falls back to JSON.stringify for unknown shapes", () => {
    assert.equal(extractUserPrompt({ foo: 1 }), '{"foo":1}');
    assert.equal(extractUserPrompt(null), "null");
    assert.equal(extractUserPrompt(42), "42");
  });
});

describe("buildStubAgent", () => {
  it("builds a node -e command writing boby-task.md", () => {
    const opts = buildStubAgent({ id: "abc-123", intent: "hello" });
    assert.equal(opts.command, "node");
    assert.equal(opts.args[0], "-e");
    assert.match(opts.args[1] as string, /boby-task\.md/);
    assert.equal(opts.env?.BOBY_JOB_ID, "abc-123");
    assert.equal(opts.env?.BOBY_INTENT_JSON, '"hello"');
  });

  it("has a finite timeout (no surprise hang)", () => {
    const opts = buildStubAgent({ id: "x", intent: {} });
    assert.ok(opts.timeoutMs && opts.timeoutMs > 0 && opts.timeoutMs < 5 * 60_000);
  });
});

describe("buildClaudeAgent", () => {
  it("uses absolute claude binary path by default", () => {
    const opts = buildClaudeAgent({ id: "j1", intent: "écris hello.py" });
    assert.equal(opts.command, "/home/ubuntu/.local/bin/claude");
  });

  it("honors BOBY_CLAUDE_BIN override", () => {
    process.env.BOBY_CLAUDE_BIN = "/usr/local/bin/claude";
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/usr/local/bin/claude");
  });

  it("passes --print and --dangerously-skip-permissions", () => {
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.ok(opts.args.includes("--print"));
    assert.ok(opts.args.includes("--dangerously-skip-permissions"));
  });

  it("includes --model when BOBY_CLAUDE_MODEL is set", () => {
    process.env.BOBY_CLAUDE_MODEL = "claude-sonnet-4-6";
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    const idx = opts.args.indexOf("--model");
    assert.ok(idx >= 0);
    assert.equal(opts.args[idx + 1], "claude-sonnet-4-6");
  });

  it("does NOT include --model when env unset", () => {
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.ok(!opts.args.includes("--model"));
  });

  it("wraps the user prompt with worktree context", () => {
    const opts = buildClaudeAgent({ id: "abc12345-foo", intent: "écris hello.py" });
    const prompt = opts.args[opts.args.length - 1] as string;
    assert.match(prompt, /écris hello\.py/);
    assert.match(prompt, /worktree/i);
    assert.match(prompt, /abc12345/); // job id slice
  });

  it("extracts prompt from Telegram intent shape", () => {
    const opts = buildClaudeAgent({
      id: "j1",
      intent: { intent: "TELEGRAM-PROMPT", source: "telegram", chat_id: 1 },
    });
    const prompt = opts.args[opts.args.length - 1] as string;
    assert.match(prompt, /TELEGRAM-PROMPT/);
  });

  it("uses default timeout 10 min", () => {
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.equal(opts.timeoutMs, 10 * 60 * 1000);
  });

  it("honors BOBY_CLAUDE_TIMEOUT_MS override", () => {
    process.env.BOBY_CLAUDE_TIMEOUT_MS = "60000";
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.equal(opts.timeoutMs, 60_000);
  });

  it("passes HOME env var so claude finds its credentials", () => {
    process.env.HOME = "/home/ubuntu";
    const opts = buildClaudeAgent({ id: "j1", intent: "x" });
    assert.equal(opts.env?.HOME, "/home/ubuntu");
  });

  it("passes BOBY_JOB_ID env var for traceability", () => {
    const opts = buildClaudeAgent({ id: "trace-job-id", intent: "x" });
    assert.equal(opts.env?.BOBY_JOB_ID, "trace-job-id");
  });
});

describe("buildAgentForJob (selector)", () => {
  it("defaults to stub when BOBY_AGENT unset", () => {
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "node");
  });

  it("returns stub when BOBY_AGENT=stub", () => {
    process.env.BOBY_AGENT = "stub";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "node");
  });

  it("returns claude builder when BOBY_AGENT=claude", () => {
    process.env.BOBY_AGENT = "claude";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/home/ubuntu/.local/bin/claude");
  });

  it("is case-insensitive for BOBY_AGENT", () => {
    process.env.BOBY_AGENT = "CLAUDE";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/home/ubuntu/.local/bin/claude");
  });

  it("treats unknown values as stub (safe default)", () => {
    process.env.BOBY_AGENT = "gpt-9000";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "node");
  });
});
