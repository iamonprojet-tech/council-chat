import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClaudeCliToolDriver,
  flattenMessagesForCli,
  reduceStreamEvents,
  stripMcpPrefix,
} from "./cli_driver.ts";
import type { OpenAITool } from "../connectors/openrouter_base.ts";
import { setSetting } from "../db.ts";
import type { SandboxRunOptions, SandboxRunResult } from "../jobs/docker-sandbox.ts";

test("stripMcpPrefix retire mcp__boby__ et laisse le reste intact", () => {
  assert.equal(stripMcpPrefix("mcp__boby__tavily__search"), "tavily__search");
  assert.equal(stripMcpPrefix("mcp__boby__gh__create_pr"), "gh__create_pr");
  assert.equal(stripMcpPrefix("deja_nu"), "deja_nu");
});

test("reduceStreamEvents capture le 1er tool_use et signale shouldStop", () => {
  const events = [
    { type: "system", subtype: "init" },
    {
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Je cherche." },
          { type: "tool_use", id: "toolu_1", name: "mcp__boby__tavily__search", input: { query: "boby" } },
        ],
      },
    },
    { type: "result", result: "ne doit pas être atteint" },
  ];
  const action = reduceStreamEvents(events);
  assert.equal(action.shouldStop, true);
  assert.equal(action.content, "Je cherche.");
  assert.equal(action.tool_calls.length, 1);
  assert.equal(action.tool_calls[0].name, "tavily__search");
  assert.deepEqual(JSON.parse(action.tool_calls[0].arguments), { query: "boby" });
});

test("reduceStreamEvents : texte final (aucun tool_use) → result", () => {
  const events = [
    { type: "assistant", message: { content: [{ type: "text", text: "partiel" }] } },
    { type: "result", result: "Réponse finale complète." },
  ];
  const action = reduceStreamEvents(events);
  assert.equal(action.shouldStop, true);
  assert.equal(action.tool_calls.length, 0);
  assert.equal(action.content, "Réponse finale complète.");
});

test("reduceStreamEvents IGNORE les outils natifs (ToolSearch) et capture le vrai mcp__boby__", () => {
  const events = [
    // Le CLI diffère les schémas MCP : Claude appelle d'abord ToolSearch (natif).
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "ts_1", name: "ToolSearch", input: { query: "select:mcp__boby__tavily__search" } }] },
    },
    // Résultat de ToolSearch injecté par le CLI (event user) — ignoré.
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "ts_1", content: "schema chargé" }] } },
    // PUIS Claude appelle le vrai outil boby → c'est ÇA qu'on capture.
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "real_1", name: "mcp__boby__tavily__search", input: { query: "boby" } }] },
    },
  ];
  const action = reduceStreamEvents(events);
  assert.equal(action.shouldStop, true);
  assert.equal(action.tool_calls.length, 1);
  assert.equal(action.tool_calls[0].name, "tavily__search");
  assert.deepEqual(JSON.parse(action.tool_calls[0].arguments), { query: "boby" });
});

test("reduceStreamEvents : un message 100% natif (ToolSearch seul) ne stoppe pas", () => {
  const events = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "ts_1", name: "ToolSearch", input: {} }] } },
  ];
  const action = reduceStreamEvents(events);
  assert.equal(action.shouldStop, false);
  assert.equal(action.tool_calls.length, 0);
});

test("reduceStreamEvents capture thinking + génère un id si absent", () => {
  const events = [
    {
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "raisonnement" },
          { type: "tool_use", name: "mcp__boby__npm__test", input: {} },
        ],
      },
    },
  ];
  const action = reduceStreamEvents(events);
  assert.equal(action.thinking, "raisonnement");
  assert.equal(action.tool_calls[0].name, "npm__test");
  assert.ok(action.tool_calls[0].id.length > 0);
});

test("flattenMessagesForCli sépare system et aplatit la conv + tool results", () => {
  const { systemPrompt, userPrompt } = flattenMessagesForCli([
    { role: "system", content: "Tu es l'exécuteur." },
    { role: "user", content: "Cherche X." },
    { role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", function: { name: "tavily__search", arguments: '{"query":"X"}' } }] },
    { role: "tool", tool_call_id: "t1", content: '{"ok":true,"data":[]}' },
  ]);
  assert.equal(systemPrompt, "Tu es l'exécuteur.");
  assert.match(userPrompt, /\[Bibi\]\nCherche X\./);
  assert.match(userPrompt, /tu as appelé l'outil tavily__search/);
  assert.match(userPrompt, /\[Résultat de l'outil t1\]/);
  assert.match(userPrompt, /Instruction/);
});

test("flattenMessagesForCli : {agentic:false} omet le suffixe [Instruction], conv préservée", () => {
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "salut" },
  ];
  const agentic = flattenMessagesForCli(msgs); // défaut = true
  assert.match(agentic.userPrompt, /Instruction/);
  const non = flattenMessagesForCli(msgs, { agentic: false });
  assert.doesNotMatch(non.userPrompt, /Instruction/); // pas de pollution agentique
  assert.match(non.userPrompt, /\[Bibi\]\nsalut/); // la conv reste intacte
  assert.equal(non.systemPrompt, "sys");
});

// --- Intégration : faux binaire `claude` émettant du stream-json canné --------

function writeFakeClaude(dir: string, body: string): string {
  const path = join(dir, "fake-claude.sh");
  writeFileSync(path, `#!/bin/sh\ncat > /dev/null\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const TOOLS: OpenAITool[] = [
  {
    type: "function",
    function: {
      name: "tavily__search",
      description: "recherche",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
];

test("ClaudeCliToolDriver capture un tool_use et TUE le process (pas d'attente du sleep)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-fake-claude-"));
  // Émet un tool_use puis dort 30s : si la capture-and-kill marche, le test
  // revient en <2s. Sinon il dépasserait (timeoutMs réduit à 5s → échec net).
  const fake = writeFakeClaude(
    dir,
    `printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_9","name":"mcp__boby__tavily__search","input":{"query":"boby"}}]}}'\nsleep 30\n`,
  );
  const driver = new ClaudeCliToolDriver({ cli: fake, timeoutMs: 5000 });
  const t0 = Date.now();
  const res = await driver.complete(
    [{ role: "system", content: "sys" }, { role: "user", content: "go" }],
    TOOLS,
  );
  const elapsed = Date.now() - t0;
  assert.equal(res.tool_calls.length, 1);
  assert.equal(res.tool_calls[0].name, "tavily__search");
  assert.equal(res.finish_reason, "tool_calls");
  assert.ok(elapsed < 4000, `attendu <4s (kill effectif), eu ${elapsed}ms`);
});

test("ClaudeCliToolDriver : réponse finale en texte → tool_calls vide", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-fake-claude2-"));
  const fake = writeFakeClaude(
    dir,
    `printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"fini"}]}}'\nprintf '%s\\n' '{"type":"result","result":"Objectif atteint."}'\n`,
  );
  const driver = new ClaudeCliToolDriver({ cli: fake, timeoutMs: 5000 });
  const res = await driver.complete(
    [{ role: "system", content: "sys" }, { role: "user", content: "go" }],
    TOOLS,
  );
  assert.equal(res.tool_calls.length, 0);
  assert.equal(res.content, "Objectif atteint.");
  assert.equal(res.finish_reason, "stop");
});

test("ClaudeCliToolDriver : tools=[] ⇒ appel non-agentique (pas de MCP, garde --disallowedTools, stdin sans [Instruction])", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-fake-claude-na-"));
  const argsFile = join(dir, "args.txt");
  const stdinFile = join(dir, "stdin.txt");
  // fake claude : dump args ($@) + stdin, puis émet un result final JSON.
  const fake = join(dir, "fake-na.sh");
  writeFileSync(
    fake,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\ncat > "${stdinFile}"\n` +
      `printf '%s\\n' '{"type":"result","result":"{\\"mode\\":\\"direct\\"}"}'\n`,
  );
  chmodSync(fake, 0o755);
  const driver = new ClaudeCliToolDriver({ cli: fake, timeoutMs: 5000 });
  const res = await driver.complete(
    [{ role: "system", content: "BRAIN" }, { role: "user", content: '{"user_text":"salut"}' }],
    [], // NON-agentique (le routeur cerveau)
  );
  const args = readFileSync(argsFile, "utf8");
  const stdin = readFileSync(stdinFile, "utf8");
  // plomberie MCP retirée
  assert.doesNotMatch(args, /--mcp-config/);
  assert.doesNotMatch(args, /--strict-mcp-config/);
  assert.doesNotMatch(args, /--allowedTools/);
  // garde-fous natifs CONSERVÉS (audit Codex MEDIUM 6-juin) — args = 1/ligne,
  // on vérifie le COUPLE option/valeur (pas juste la présence : audit APRÈS LOW).
  assert.match(args, /--disallowedTools/);
  assert.match(args, /--permission-mode\ndefault/);
  // suffixe agentique omis dans le prompt envoyé
  assert.doesNotMatch(stdin, /Instruction/);
  assert.equal(res.content, '{"mode":"direct"}');
});

test("ClaudeCliToolDriver : model par défaut = opus (Max)", () => {
  const d = new ClaudeCliToolDriver({ cli: "x" });
  assert.equal(d.model, "opus");
});

function sandboxResult(overrides: Partial<SandboxRunResult> = {}): SandboxRunResult {
  return {
    exitCode: 0,
    signal: null,
    error: null,
    timedOut: false,
    cancelled: false,
    transportUnknown: false,
    transportUnknownKind: null,
    stdout: "",
    stderr: "",
    invocation: "docker run [redacted]",
    ...overrides,
  };
}

test("containment requis : tools=[] passe par la cage rootless RO, jamais par le CLI hôte", async () => {
  setSetting("sandbox.egress.enabled", "1");
  let received: SandboxRunOptions | null = null;
  let terminalResultAborted = false;
  try {
    const driver = new ClaudeCliToolDriver({
      cli: "/chemin/hote/interdit",
      sourceEnv: {
        ANTHROPIC_API_KEY: "test-provider-key",
        BOBY_SANDBOX_GATEWAY_KEY_DIR: "/trusted/gateway-keys",
        BOBY_SANDBOX_GW_MAX_REQUESTS: "-1",
        BOBY_EXECUTOR_DOCKER_BIN: " /trusted/docker ",
      },
      sandboxRunner: async (opts) => {
        received = opts;
        opts.onStdout?.('{"type":"result","result":"objectif terminé"}\n');
        terminalResultAborted = opts.signal?.aborted === true;
        return sandboxResult({ stdout: '{"type":"result","result":"objectif terminé"}\n' });
      },
    });
    const result = await driver.complete([{ role: "user", content: "objectif" }], []);
    assert.equal(result.content, "objectif terminé");
    const options = received as SandboxRunOptions | null;
    assert.ok(options);
    assert.equal(options.command, "claude");
    assert.equal(options.dockerBin, "/trusted/docker");
    assert.equal(options.workspaceMode, "ro");
    assert.equal(options.noSudo, true);
    assert.equal(options.requireRootless, true);
    assert.equal(options.user, "rootless");
    assert.equal(options.egressGateway?.provider, "anthropic");
    assert.equal(options.egressGateway?.apiKey, "test-provider-key");
    assert.equal(options.egressGateway?.maxRequests, 200);
    assert.equal(terminalResultAborted, false, "un résultat final doit laisser la cage finir naturellement");
    assert.doesNotMatch(options.args.join(" "), /mcp-config|objectif|test-provider-key/);
    assert.equal(existsSync(options.worktreePath), false, "workspace de transport nettoyé");
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis : un résultat texte suivi d'une sortie non nulle reste un échec", async () => {
  setSetting("sandbox.egress.enabled", "1");
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async (opts) => {
        assert.equal(opts.dockerBin, "docker");
        opts.onStdout?.('{"type":"result","result":"FAUX_SUCCES"}\n');
        return sandboxResult({
          exitCode: 42,
          stdout: '{"type":"result","result":"FAUX_SUCCES"}\n',
          stderr: "provider failed",
        });
      },
    });
    await assert.rejects(
      driver.complete([{ role: "user", content: "objectif" }], []),
      /cage CLI terminée sans succès.*code 42/,
    );
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis : tool_use est capturé puis la cage est annulée et nettoyée", async () => {
  setSetting("sandbox.egress.enabled", "1");
  let config: unknown = null;
  let specs: unknown = null;
  let serverPresent = false;
  let internallyAborted = false;
  let cageArgs: readonly string[] = [];
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: {
        ANTHROPIC_API_KEY: "test-provider-key",
        BOBY_SANDBOX_GATEWAY_KEY_DIR: "/trusted/gateway-keys",
      },
      sandboxRunner: async (opts) => {
        cageArgs = opts.args;
        config = JSON.parse(readFileSync(join(opts.worktreePath, "mcp-config.json"), "utf8"));
        specs = JSON.parse(readFileSync(join(opts.worktreePath, "specs.json"), "utf8"));
        serverPresent = existsSync(join(opts.worktreePath, "mcp_tool_server.ts"));
        opts.onStdout?.(
          '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"c1","name":"mcp__boby__tavily__search","input":{"query":"boby"}}]}}\n',
        );
        internallyAborted = opts.signal?.aborted === true;
        return sandboxResult({ cancelled: true, signal: "SIGTERM" });
      },
    });
    const result = await driver.complete([{ role: "user", content: "cherche" }], TOOLS);
    assert.equal(result.finish_reason, "tool_calls");
    assert.equal(result.tool_calls[0].name, "tavily__search");
    assert.equal(internallyAborted, true);
    assert.equal(serverPresent, true);
    assert.ok(cageArgs.includes("/workspace/mcp-config.json"));
    assert.doesNotMatch(cageArgs.join(" "), /boby-agentic-cli-/);
    assert.deepEqual(specs, [TOOLS[0].function]);
    assert.deepEqual(config, {
      mcpServers: {
        boby: {
          command: "node",
          args: ["/workspace/mcp_tool_server.ts", "/workspace/specs.json"],
        },
      },
    });
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis ferme avant le runner sans clé fournisseur", async () => {
  setSetting("sandbox.egress.enabled", "1");
  let called = false;
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: {},
      sandboxRunner: async () => {
        called = true;
        return sandboxResult();
      },
    });
    await assert.rejects(
      driver.complete([{ role: "user", content: "objectif" }], []),
      /egress containment requis mais non vérifié.*ANTHROPIC_API_KEY absente/,
    );
    assert.equal(called, false);
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis ne livre pas une action si le transport Docker est inconnu", async () => {
  setSetting("sandbox.egress.enabled", "1");
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async (opts) => {
        opts.onStdout?.(
          '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__boby__tavily__search","input":{}}]}}\n',
        );
        return sandboxResult({
          cancelled: true,
          transportUnknown: true,
          transportUnknownKind: "docker-command-unknown",
        });
      },
    });
    await assert.rejects(
      driver.complete([{ role: "user", content: "cherche" }], TOOLS),
      /transport Docker non prouvé/,
    );
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis respecte le répertoire de transport configuré", async () => {
  setSetting("sandbox.egress.enabled", "1");
  const root = mkdtempSync(join(tmpdir(), "boby-contained-root-"));
  let receivedWorkspace = "";
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: {
        ANTHROPIC_API_KEY: "test-provider-key",
        BOBY_AGENTIC_SANDBOX_INPUT_DIR: `  ${root}  `,
      },
      sandboxRunner: async (opts) => {
        receivedWorkspace = opts.worktreePath;
        return sandboxResult({
          stdout: '{"type":"result","result":"ok configuré"}',
        });
      },
    });
    const result = await driver.complete([{ role: "user", content: "objectif" }], []);
    assert.equal(result.content, "ok configuré");
    assert.equal(receivedWorkspace.startsWith(`${root}/boby-agentic-cli-`), true);
    assert.equal(existsSync(receivedWorkspace), false, "workspace possédé nettoyé");
  } finally {
    setSetting("sandbox.egress.enabled", "0");
    rmSync(root, { recursive: true, force: true });
  }
});

test("containment requis propage abort, timeout et erreur du runner", async () => {
  setSetting("sandbox.egress.enabled", "1");
  try {
    const aborted = new AbortController();
    aborted.abort();
    const abortDriver = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult(),
    });
    await assert.rejects(
      abortDriver.complete([{ role: "user", content: "objectif" }], [], aborted.signal),
      /driver CLI aborté/,
    );

    const timeoutDriver = new ClaudeCliToolDriver({
      timeoutMs: 17,
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult({ timedOut: true }),
    });
    await assert.rejects(
      timeoutDriver.complete([{ role: "user", content: "objectif" }], []),
      /driver CLI: timeout 17ms/,
    );

    const runnerError = new Error("runner cassé");
    const errorDriver = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult({ error: runnerError }),
    });
    await assert.rejects(
      errorDriver.complete([{ role: "user", content: "objectif" }], []),
      (error: unknown) => error === runnerError,
    );
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis refuse une cage muette avec preuve causale connue", async () => {
  setSetting("sandbox.egress.enabled", "1");
  try {
    const driver = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult({ stderr: "aucun événement terminal" }),
    });
    await assert.rejects(
      driver.complete([{ role: "user", content: "objectif" }], []),
      /sans sortie exploitable: aucun événement terminal/,
    );
  } finally {
    setSetting("sandbox.egress.enabled", "0");
  }
});

test("containment requis normalise les sorties rares sans livrer un faux succès", async () => {
  setSetting("sandbox.egress.enabled", "1");
  const previousCwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "boby-contained-rare-"));
  try {
    process.chdir(root);
    const productionDriver = new ClaudeCliToolDriver({
      sourceEnv: { NODE_ENV: "production", ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async (opts) => {
        opts.onStdout?.("json invalide\n");
        return sandboxResult({
          stdout: '{"type":"result","result":"sortie de secours"}\n',
        });
      },
    });
    assert.equal(
      (await productionDriver.complete([{ role: "user", content: "objectif" }], [])).content,
      "sortie de secours",
    );

    const unknownTransport = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult({ transportUnknown: true }),
    });
    await assert.rejects(
      unknownTransport.complete([{ role: "user", content: "objectif" }], []),
      /transport Docker non prouvé \(inconnu\)/,
    );

    const signalled = new ClaudeCliToolDriver({
      sourceEnv: { ANTHROPIC_API_KEY: "test-provider-key" },
      sandboxRunner: async () => sandboxResult({
        exitCode: 9,
        signal: "SIGTERM",
        cancelled: true,
      }),
    });
    await assert.rejects(
      signalled.complete([{ role: "user", content: "objectif" }], []),
      /signal SIGTERM, annulée/,
    );
  } finally {
    process.chdir(previousCwd);
    setSetting("sandbox.egress.enabled", "0");
    rmSync(root, { recursive: true, force: true });
  }
});
