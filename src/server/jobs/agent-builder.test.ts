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
  buildClaudeAgentSandboxed,
  buildClaudeReviewerSandboxed,
  buildCodexAgent,
  buildCodexAgentSandboxed,
  buildCodexReviewerSandboxed,
  buildStubAgent,
  extractUserPrompt,
} from "./agent-builder.ts";

describe("buildClaudeAgentSandboxed", () => {
  it("prompt en STDIN, pas en argv (anti-fuite audit)", () => {
    const o = buildClaudeAgentSandboxed({ id: "j1", intent: "écris hello.py" });
    assert.equal(o.command, "bash");
    // le prompt est dans stdin…
    assert.ok((o.stdin ?? "").includes("hello.py"));
    // …et JAMAIS dans les args (qui ne contiennent que le wrapper + flags claude).
    assert.ok(!o.args.some((a) => a.includes("hello.py")));
    assert.ok(o.args.includes("--print"));
    // acceptEdits (PAS --dangerously-* qui est refusé en root par claude).
    assert.ok(o.args.includes("--permission-mode") && o.args.includes("acceptEdits"));
    assert.ok(!o.args.includes("--dangerously-skip-permissions"));
  });
  it("args claude positionnels (injection-safe), HOME tmpfs", () => {
    const o = buildClaudeAgentSandboxed({ id: "j1", intent: "x" });
    assert.equal(o.args[0], "-c");
    assert.match(o.args[1], /mkdir -p "\$HOME" && exec claude "\$@"/);
    assert.equal(o.env?.HOME, "/tmp/agent-home");
  });
});

describe("buildCodexAgentSandboxed", () => {
  const SAVED = ["BOBY_SANDBOX_CODEX_MODEL", "BOBY_CODEX_MODEL", "BOBY_CODEX_TIMEOUT_MS"];
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = {};
    for (const k of SAVED) { saved[k] = process.env[k]; delete process.env[k]; }
  });
  afterEach(() => {
    for (const k of SAVED) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it("prompt en STDIN, jamais en argv (anti-fuite audit)", () => {
    const o = buildCodexAgentSandboxed({ id: "j1", intent: "écris hello.py" });
    assert.equal(o.command, "bash");
    assert.ok((o.stdin ?? "").includes("hello.py"));
    assert.ok(!o.args.some((a) => a.includes("hello.py")));
    assert.equal(o.env?.HOME, "/tmp/agent-home");
  });

  it("invocation codex : provider gw custom, base_url via $OPENAI_BASE_URL, bypass sandbox, prompt en stdin (-)", () => {
    const o = buildCodexAgentSandboxed({ id: "j1", intent: "x" });
    assert.equal(o.args[0], "-c");
    const script = o.args[1];
    assert.match(script, /exec codex exec/);
    assert.match(script, /--dangerously-bypass-approvals-and-sandbox/);
    assert.match(script, /--ignore-user-config/);
    assert.match(script, /--skip-git-repo-check/);
    assert.match(script, /model_provider="gw"/);
    // base_url référence l'env injecté au run (adresse du sidecar) + suffixe /v1 obligatoire.
    assert.match(script, /model_providers\.gw\.base_url=\\"\$OPENAI_BASE_URL\/v1\\"/);
    assert.match(script, /model_providers\.gw\.env_key="OPENAI_API_KEY"/);
    assert.match(script, /model_providers\.gw\.wire_api="responses"/);
    assert.match(script, /model_providers\.gw\.requires_openai_auth=false/);
    // prompt lu sur stdin → le script finit par " -".
    assert.match(script, /\s-\s*$/);
  });

  it("modèle : défaut gpt-5.6-sol, configurable via BOBY_SANDBOX_CODEX_MODEL, rejette un charset invalide", () => {
    assert.match(buildCodexAgentSandboxed({ id: "j", intent: "x" }).args[1], /-m 'gpt-5\.6-sol' -/);
    process.env.BOBY_SANDBOX_CODEX_MODEL = "gpt-5.4-mini";
    assert.match(buildCodexAgentSandboxed({ id: "j", intent: "x" }).args[1], /-m 'gpt-5\.4-mini' -/);
    // Charset dangereux (espace/quote) → fallback sûr (jamais d'injection shell).
    process.env.BOBY_SANDBOX_CODEX_MODEL = "evil'; rm -rf /";
    assert.match(buildCodexAgentSandboxed({ id: "j", intent: "x" }).args[1], /-m 'gpt-5\.6-sol' -/);
  });
});

describe("contre-revues read-only", () => {
  const SAVED = [
    "BOBY_SANDBOX_CODEX_MODEL",
    "BOBY_CODEX_MODEL",
    "BOBY_CODEX_TIMEOUT_MS",
    "BOBY_CLAUDE_MODEL",
    "BOBY_CLAUDE_TIMEOUT_MS",
  ];
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = {};
    for (const k of SAVED) { saved[k] = process.env[k]; delete process.env[k]; }
  });
  afterEach(() => {
    for (const k of SAVED) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it("le prompt de revue impose la lecture seule et porte l'ID tronqué", () => {
    const job = { id: "0123456789abcdef", intent: "vérifie hello.py" };
    for (const build of [buildClaudeReviewerSandboxed, buildCodexReviewerSandboxed]) {
      const o = build(job);
      const prompt = o.stdin ?? "";
      assert.match(prompt, /juge technique indépendant/);
      assert.match(prompt, /Review ID : 01234567$/m);
      assert.ok(!prompt.includes("0123456789abcdef"), "l'ID complet ne doit pas fuiter");
      assert.match(prompt, /lecture seule ; ne modifie, ne crée et ne supprime aucun fichier/);
      assert.match(prompt, /uniquement le worktree courant \/workspace/);
      assert.match(prompt, /n'exécute aucune action réseau, publication ou déploiement\./);
      // La mission utilisateur reste en fin de prompt, jamais en argv.
      assert.match(prompt, /Mission de revue :\nvérifie hello\.py$/);
      assert.ok(!o.args.some((a) => a.includes("hello.py")));
      assert.equal(o.env?.HOME, "/tmp/agent-home");
      assert.equal(o.env?.BOBY_JOB_ID, "0123456789abcdef");
      assert.equal(o.command, "bash");
    }
  });

  it("Claude revue : mode plan, jamais acceptEdits, modèle optionnel", () => {
    const o = buildClaudeReviewerSandboxed({ id: "j1", intent: "x" });
    assert.deepEqual(
      [...o.args],
      ["-c", 'mkdir -p "$HOME" && exec claude "$@"', "bash", "--print", "--permission-mode", "plan"],
    );
    assert.equal(o.env?.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.equal(o.timeoutMs, 10 * 60_000);

    process.env.BOBY_CLAUDE_MODEL = "opus-review";
    process.env.BOBY_CLAUDE_TIMEOUT_MS = "1234";
    const tuned = buildClaudeReviewerSandboxed({ id: "j1", intent: "x" });
    assert.deepEqual([...tuned.args].slice(-2), ["--model", "opus-review"]);
    assert.equal(tuned.timeoutMs, 1234);
  });

  it("Codex revue : sandbox read-only côté CLI et modèle assaini", () => {
    const o = buildCodexReviewerSandboxed({ id: "j1", intent: "x" });
    assert.equal(o.args[0], "-c");
    const script = o.args[1];
    assert.match(script, /exec codex exec --sandbox read-only/);
    assert.ok(!script.includes("--dangerously-bypass-approvals-and-sandbox"));
    assert.match(script, /--ignore-user-config --skip-git-repo-check/);
    assert.match(script, /model_providers\.gw\.base_url=\\"\$OPENAI_BASE_URL\/v1\\"/);
    assert.match(script, /-m 'gpt-5\.6-sol' -$/);
    assert.equal(o.timeoutMs, 10 * 60_000);

    process.env.BOBY_SANDBOX_CODEX_MODEL = "evil'; rm -rf /";
    process.env.BOBY_CODEX_TIMEOUT_MS = "4321";
    const tuned = buildCodexReviewerSandboxed({ id: "j1", intent: "x" });
    assert.match(tuned.args[1], /-m 'gpt-5\.6-sol' -$/);
    assert.equal(tuned.timeoutMs, 4321);
  });
});

// Snapshot/restore de l'env autour de chaque test pour ne pas leaker
// d'état entre tests (les builders lisent process.env).
const SAVED_KEYS = [
  "BOBY_AGENT",
  "BOBY_CLAUDE_BIN",
  "BOBY_CLAUDE_TIMEOUT_MS",
  "BOBY_CLAUDE_MODEL",
  "BOBY_CODEX_BIN",
  "BOBY_CODEX_TIMEOUT_MS",
  "BOBY_CODEX_MODEL",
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
  delete process.env.BOBY_CODEX_BIN;
  delete process.env.BOBY_CODEX_TIMEOUT_MS;
  delete process.env.BOBY_CODEX_MODEL;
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
    assert.equal(opts.trustedStub, true);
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

describe("buildCodexAgent", () => {
  it("uses absolute codex binary path by default", () => {
    const opts = buildCodexAgent({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/usr/bin/codex");
  });

  it("honors BOBY_CODEX_BIN override", () => {
    process.env.BOBY_CODEX_BIN = "/usr/local/bin/codex";
    const opts = buildCodexAgent({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/usr/local/bin/codex");
  });

  it("passes exec and --full-auto", () => {
    const opts = buildCodexAgent({ id: "j1", intent: "x" });
    assert.equal(opts.args[0], "exec");
    assert.ok(opts.args.includes("--full-auto"));
  });

  it("includes -c model=... when BOBY_CODEX_MODEL is set", () => {
    process.env.BOBY_CODEX_MODEL = "gpt-5";
    const opts = buildCodexAgent({ id: "j1", intent: "x" });
    const idx = opts.args.indexOf("-c");
    assert.ok(idx >= 0);
    assert.equal(opts.args[idx + 1], "model=gpt-5");
  });

  it("wraps the prompt with worktree context", () => {
    const opts = buildCodexAgent({ id: "j1", intent: "écris hello.py" });
    const prompt = opts.args[opts.args.length - 1] as string;
    assert.match(prompt, /écris hello\.py/);
    assert.match(prompt, /worktree/i);
  });

  it("honors BOBY_CODEX_TIMEOUT_MS override", () => {
    process.env.BOBY_CODEX_TIMEOUT_MS = "120000";
    const opts = buildCodexAgent({ id: "j1", intent: "x" });
    assert.equal(opts.timeoutMs, 120_000);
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

  it("returns codex builder when BOBY_AGENT=codex", () => {
    process.env.BOBY_AGENT = "codex";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/usr/bin/codex");
  });

  it("is case-insensitive for BOBY_AGENT", () => {
    process.env.BOBY_AGENT = "CLAUDE";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "/home/ubuntu/.local/bin/claude");

    process.env.BOBY_AGENT = "CODEX";
    const opts2 = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts2.command, "/usr/bin/codex");
  });

  it("treats unknown values as stub (safe default)", () => {
    process.env.BOBY_AGENT = "gpt-9000";
    const opts = buildAgentForJob({ id: "j1", intent: "x" });
    assert.equal(opts.command, "node");
  });
});
