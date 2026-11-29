import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  consensusGateBinaries,
  DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG,
  buildClaudeGateArgs,
  buildCodexGateArgs,
  buildConsensusGateEnv,
  createConsensusGateReviewerRunner,
  defaultConsensusGateReviewerRunner,
  parseClaudeGateStream,
  parseCodexGateStream,
  runConsensusGateProcess,
  type ConsensusGateProcessOptions,
} from "./consensus_gate_ballot.ts";

test("argv Claude est figé, éphémère et sans outils", () => {
  assert.deepEqual(buildClaudeGateArgs(), [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode",
    "dontAsk",
    "--tools",
    "",
    "--model",
    "opus",
    "--effort",
    "high",
  ]);
});

test("argv Codex désactive toutes les surfaces d'outil prévues par la spec", () => {
  assert.deepEqual(buildCodexGateArgs("/tmp/gate-review"), [
    "exec",
    "-c",
    "model=gpt-6-astra",
    "-c",
    "model_reasoning_effort=high",
    "--ignore-user-config",
    "--ignore-rules",
    "--ephemeral",
    "--disable",
    "shell_tool",
    "--disable",
    "unified_exec",
    "--disable",
    "code_mode",
    "--disable",
    "apps",
    "--disable",
    "browser_use",
    "--disable",
    "in_app_browser",
    "--disable",
    "computer_use",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "-C",
    "/tmp/gate-review",
    "--json",
    "-",
  ]);
});

test("env gate garde la base utile mais retire provider keys, tokens et base URLs", () => {
  const env = buildConsensusGateEnv({
    PATH: "/usr/bin",
    HOME: "/home/test",
    LANG: "fr_FR.UTF-8",
    USER: "test",
    XDG_CONFIG_HOME: "/tmp/xdg",
    NODE_OPTIONS: "--require=/tmp/evil.js",
    HTTPS_PROXY: "http://proxy.invalid",
    ANTHROPIC_API_KEY: "secret-a",
    ANTHROPIC_AUTH_TOKEN: "secret-b",
    ANTHROPIC_BASE_URL: "https://evil.invalid",
    ANTHROPIC_MODEL: "attacker-model",
    CLAUDE_CODE_OAUTH_TOKEN: "secret-oauth",
    CLAUDE_CLI_MODEL: "custom",
    OPENAI_API_KEY: "secret-c",
    OPENAI_BASE_URL: "https://evil.invalid",
    CODEX_HOME: "/tmp/host-codex",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/home/test");
  assert.equal(env.LANG, "fr_FR.UTF-8");
  assert.equal(env.USER, "test");
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH", "USER"]);
});

test("le singleton de production est construit avec le vrai process runner et les commandes des connecteurs", () => {
  assert.equal(
    DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG.processRunner,
    runConsensusGateProcess,
  );
  assert.deepEqual(DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG.binaries, consensusGateBinaries());
  // Aucune machine imposée : le PATH par défaut, ou la même surcharge que le chat.
  assert.deepEqual(consensusGateBinaries({}), { claude: "claude", codex: "codex" });
  assert.deepEqual(consensusGateBinaries({ CLAUDE_CLI: "/opt/claude", CODEX_CLI: "/opt/codex" }), { claude: "/opt/claude", codex: "/opt/codex" });
  assert.equal(typeof defaultConsensusGateReviewerRunner, "function");
  const source = readFileSync(
    new URL("./consensus_gate_ballot.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /defaultConsensusGateReviewerRunner\s*=\s*createConsensusGateReviewerRunner\(\s*DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG\s*\)/u,
  );
});

test("la fabrique par défaut câble réellement argv, env, process runner et parsers", async () => {
  const processCalls: ConsensusGateProcessOptions[] = [];
  const removed: string[] = [];
  const claudeBallot = '{"verdict":"AGREE","blockers":[],"summary":"claude ok"}';
  const codexBallot = '{"verdict":"AGREE","blockers":[],"summary":"codex ok"}';
  const processRunner = async (options: ConsensusGateProcessOptions) => {
    processCalls.push(options);
    if (options.bin === "/opt/gate/claude") {
      return {
        code: 0,
        stderr: "",
        stdout: [
          JSON.stringify({
            type: "system",
            subtype: "init",
            tools: [],
            mcp_servers: [],
            slash_commands: [],
          }),
          JSON.stringify({
            type: "assistant",
            message: { content: [{ type: "text", text: claudeBallot }] },
          }),
        ].join("\n"),
      };
    }
    return {
      code: 0,
      stderr: "",
      stdout: [
        JSON.stringify({ type: "thread.started", thread_id: "t" }),
        JSON.stringify({ type: "turn.started" }),
        JSON.stringify({
          type: "item.completed",
          item: { id: "a", type: "agent_message", text: codexBallot },
        }),
        JSON.stringify({ type: "turn.completed", usage: {} }),
      ].join("\n"),
    };
  };
  const sourceEnv = {
    PATH: "/usr/bin",
    HOME: "/home/test",
    USER: "test",
    LANG: "C.UTF-8",
    OPENAI_API_KEY: "must-not-leak",
    ANTHROPIC_API_KEY: "must-not-leak",
    NODE_OPTIONS: "--require=/tmp/evil.js",
  };
  const runner = createConsensusGateReviewerRunner({
    binaries: { claude: "/opt/gate/claude", codex: "/opt/gate/codex" },
    processRunner,
    sourceEnv,
    createWorkdir: async (reviewerId: "claude" | "codex") =>
      `/tmp/gate-${reviewerId}`,
    removeWorkdir: async (path: string) => {
      removed.push(path);
    },
  });

  const ac = new AbortController();
  const claude = await runner({
    reviewerId: "claude",
    prompt: "PROMPT_A",
    signal: ac.signal,
  });
  const codex = await runner({
    reviewerId: "codex",
    prompt: "PROMPT_B",
    signal: ac.signal,
  });

  assert.equal(claude.raw, claudeBallot);
  assert.equal(codex.raw, codexBallot);
  assert.equal(processCalls.length, 2);
  assert.deepEqual(processCalls[0]?.args, buildClaudeGateArgs());
  assert.deepEqual(processCalls[1]?.args, buildCodexGateArgs("/tmp/gate-codex"));
  assert.equal(processCalls[0]?.input, "PROMPT_A");
  assert.equal(processCalls[1]?.input, "PROMPT_B");
  assert.deepEqual(processCalls[0]?.env, buildConsensusGateEnv(sourceEnv));
  assert.deepEqual(processCalls[1]?.env, buildConsensusGateEnv(sourceEnv));
  assert.equal(processCalls[0]?.cwd, "/tmp/gate-claude");
  assert.equal(processCalls[1]?.cwd, "/tmp/gate-codex");
  assert.equal(processCalls[0]?.timeoutMs, 120_000);
  assert.equal(processCalls[1]?.timeoutMs, 120_000);
  assert.equal(processCalls[0]?.signal, ac.signal);
  assert.equal(processCalls[1]?.signal, ac.signal);
  assert.deepEqual(removed.sort(), ["/tmp/gate-claude", "/tmp/gate-codex"]);
});

test("la fabrique rejette de bout en bout tout flux outillé Claude ou Codex", async () => {
  const outputs = new Map<string, string>([
    [
      "/opt/gate/claude",
      [
        JSON.stringify({
          type: "system",
          subtype: "init",
          tools: [],
          mcp_servers: [],
          slash_commands: [],
        }),
        JSON.stringify({
          type: "assistant",
          message: {
            content: [
              { type: "tool_use", name: "Read", input: { path: "/etc/passwd" } },
              {
                type: "text",
                text: '{"verdict":"AGREE","blockers":[],"summary":"leurre"}',
              },
            ],
          },
        }),
      ].join("\n"),
    ],
    [
      "/opt/gate/codex",
      [
        JSON.stringify({ type: "turn.started" }),
        JSON.stringify({
          type: "item.completed",
          item: { id: "x", type: "command_execution", command: "id" },
        }),
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "a",
            type: "agent_message",
            text: '{"verdict":"AGREE","blockers":[],"summary":"leurre"}',
          },
        }),
      ].join("\n"),
    ],
  ]);
  const runner = createConsensusGateReviewerRunner({
    binaries: { claude: "/opt/gate/claude", codex: "/opt/gate/codex" },
    processRunner: async (options: ConsensusGateProcessOptions) => ({
      code: 0,
      stderr: "",
      stdout: outputs.get(options.bin) ?? "",
    }),
    createWorkdir: async (reviewerId: "claude" | "codex") =>
      `/tmp/hostile-${reviewerId}`,
    removeWorkdir: async () => undefined,
  });

  await assert.rejects(
    runner({ reviewerId: "claude", prompt: "x" }),
    /runtime_not_isolated/u,
  );
  await assert.rejects(
    runner({ reviewerId: "codex", prompt: "x" }),
    /runtime_not_isolated/u,
  );
});

test("la fabrique nettoie le workdir même si le process runner échoue", async () => {
  const removed: string[] = [];
  const runner = createConsensusGateReviewerRunner({
    binaries: { claude: "/opt/gate/claude", codex: "/opt/gate/codex" },
    processRunner: async () => {
      throw new Error("timeout");
    },
    createWorkdir: async () => "/tmp/gate-failure",
    removeWorkdir: async (path: string) => {
      removed.push(path);
    },
  });

  await assert.rejects(
    runner({ reviewerId: "claude", prompt: "x" }),
    /timeout/u,
  );
  assert.deepEqual(removed, ["/tmp/gate-failure"]);
});

test("parseClaudeGateStream exige init tools/mcp/slash vides et extrait le texte", () => {
  const ballot = '{"verdict":"AGREE","blockers":[],"summary":"ok"}';
  const out = [
    JSON.stringify({
      type: "system",
      subtype: "init",
      tools: [],
      mcp_servers: [],
      slash_commands: [],
    }),
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: ballot }] },
    }),
    JSON.stringify({ type: "result", is_error: false, result: ballot }),
  ].join("\n");
  const parsed = parseClaudeGateStream(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.raw, ballot);
});

test("parseClaudeGateStream invalide séparément tout init outillé, MCP ou slash", () => {
  const variants = [
    { tools: ["Read"], mcp_servers: [], slash_commands: [] },
    { tools: [], mcp_servers: [{ name: "x" }], slash_commands: [] },
    { tools: [], mcp_servers: [], slash_commands: ["/review"] },
  ];
  for (const init of variants) {
    const parsed = parseClaudeGateStream(
      [
        JSON.stringify({ type: "system", subtype: "init", ...init }),
        JSON.stringify({
          type: "assistant",
          message: {
            content: [
              {
                type: "text",
                text: '{"verdict":"AGREE","blockers":[],"summary":"ok"}',
              },
            ],
          },
        }),
      ].join("\n"),
    );
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, "runtime_not_isolated");
  }
});

test("parseClaudeGateStream invalide tool_use même avec init vide", () => {
  const parsed = parseClaudeGateStream(
    [
      JSON.stringify({
        type: "system",
        subtype: "init",
        tools: [],
        mcp_servers: [],
        slash_commands: [],
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "Read", input: { path: "/etc/hostname" } },
            {
              type: "text",
              text: '{"verdict":"AGREE","blockers":[],"summary":"ok"}',
            },
          ],
        },
      }),
    ].join("\n"),
  );
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, "runtime_not_isolated");
});

test("parseClaudeGateStream refuse une sortie sans event init", () => {
  const parsed = parseClaudeGateStream(
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: '{"verdict":"AGREE","blockers":[],"summary":"ok"}' },
        ],
      },
    }),
  );
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, "runtime_not_isolated");
});

test("parseClaudeGateStream refuse un second init qui réactive un outil", () => {
  const parsed = parseClaudeGateStream(
    [
      JSON.stringify({
        type: "system",
        subtype: "init",
        tools: [],
        mcp_servers: [],
        slash_commands: [],
      }),
      JSON.stringify({
        type: "system",
        subtype: "init",
        tools: ["Read"],
        mcp_servers: [],
        slash_commands: [],
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "text",
              text: '{"verdict":"AGREE","blockers":[],"summary":"leurre"}',
            },
          ],
        },
      }),
    ].join("\n"),
  );
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, "runtime_not_isolated");
});

test("parseCodexGateStream accepte seulement reasoning + agent_message", () => {
  const ballot = '{"verdict":"AGREE","blockers":[],"summary":"ok"}';
  const out = [
    JSON.stringify({ type: "thread.started", thread_id: "t" }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({
      type: "item.completed",
      item: { id: "r", type: "reasoning", text: "analyse" },
    }),
    JSON.stringify({
      type: "item.completed",
      item: { id: "a", type: "agent_message", text: ballot },
    }),
    JSON.stringify({ type: "turn.completed", usage: {} }),
  ].join("\n");
  const parsed = parseCodexGateStream(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.raw, ballot);
});

test("parseCodexGateStream invalide tout item hors allowlist, présent ou futur", () => {
  for (const eventType of ["item.started", "item.completed"]) {
    for (const type of [
      "command_execution",
      "file_change",
      "tool_call",
      "mcp_tool_call",
      "web_search",
      "local_shell_call",
      "patch_apply",
      "unknown_future_tool",
    ]) {
      const parsed = parseCodexGateStream(
        [
          JSON.stringify({ type: "turn.started" }),
          JSON.stringify({ type: eventType, item: { id: "x", type } }),
          JSON.stringify({
            type: "item.completed",
            item: {
              id: "a",
              type: "agent_message",
              text: '{"verdict":"AGREE","blockers":[],"summary":"ok"}',
            },
          }),
        ].join("\n"),
      );
      assert.equal(parsed.ok, false, `${eventType}:${type}`);
      assert.equal(parsed.error, "runtime_not_isolated", `${eventType}:${type}`);
    }
  }
});

test("runConsensusGateProcess tue le groupe complet lors d'un abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-gate-abort-"));
  const childPidFile = join(dir, "child.pid");
  const script = join(dir, "fork.sh");
  writeFileSync(
    script,
    [
      "#!/bin/sh",
      "sleep 30 &",
      `printf '%s' \"$!\" > '${childPidFile}'`,
      "wait",
    ].join("\n"),
    { mode: 0o700 },
  );
  chmodSync(script, 0o700);
  const ac = new AbortController();
  const running = runConsensusGateProcess({
    bin: script,
    args: [],
    input: "",
    cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    timeoutMs: 30_000,
    signal: ac.signal,
  });

  let childPid = 0;
  for (let i = 0; i < 50; i++) {
    try {
      childPid = Number(readFileSync(childPidFile, "utf8"));
      if (childPid > 0) break;
    } catch { /* le fichier n'existe pas encore */ }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(childPid > 0);
  ac.abort();
  await assert.rejects(running, /abort/i);

  for (let i = 0; i < 50; i++) {
    try {
      process.kill(childPid, 0);
      await new Promise((resolve) => setTimeout(resolve, 10));
    } catch {
      return;
    }
  }
  assert.fail(`processus enfant encore vivant: ${childPid}`);
});

test("runConsensusGateProcess applique le timeout et tue aussi l'enfant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-gate-timeout-"));
  const childPidFile = join(dir, "child.pid");
  const script = join(dir, "fork.sh");
  writeFileSync(
    script,
    [
      "#!/bin/sh",
      "sleep 30 &",
      `printf '%s' "$!" > '${childPidFile}'`,
      "wait",
    ].join("\n"),
    { mode: 0o700 },
  );
  chmodSync(script, 0o700);
  await assert.rejects(
    runConsensusGateProcess({
      bin: script,
      args: [],
      input: "",
      cwd: dir,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 200,
    }),
    /timeout|délai/i,
  );
  const childPid = Number(readFileSync(childPidFile, "utf8"));
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(childPid, 0);
      await new Promise((resolve) => setTimeout(resolve, 10));
    } catch {
      return;
    }
  }
  assert.fail(`processus enfant timeout encore vivant: ${childPid}`);
});

test("runConsensusGateProcess transmet stdin et distingue un exit non nul", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-gate-stdin-"));
  const out = join(dir, "stdin.txt");
  const reader = join(dir, "reader.sh");
  writeFileSync(reader, `#!/bin/sh\ncat > '${out}'\nprintf 'ok'`, { mode: 0o700 });
  chmodSync(reader, 0o700);
  const result = await runConsensusGateProcess({
    bin: reader,
    args: [],
    input: "PROMPT_CANARY",
    cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    timeoutMs: 1_000,
  });
  assert.equal(readFileSync(out, "utf8"), "PROMPT_CANARY");
  assert.equal(result.stdout, "ok");

  const failing = join(dir, "fail.sh");
  writeFileSync(failing, "#!/bin/sh\nexit 3", { mode: 0o700 });
  chmodSync(failing, 0o700);
  await assert.rejects(
    runConsensusGateProcess({
      bin: failing,
      args: [],
      input: "x",
      cwd: dir,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 1_000,
    }),
    /exit.*3/i,
  );
});

test("runConsensusGateProcess refuse une sortie au-delà de la borne", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-gate-output-limit-"));
  await assert.rejects(
    runConsensusGateProcess({
      bin: process.execPath,
      args: ["-e", "process.stdout.write('x'.repeat(1_000_001))"],
      input: "",
      cwd: dir,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      timeoutMs: 2_000,
    }),
    /output_limit_exceeded/u,
  );
});
