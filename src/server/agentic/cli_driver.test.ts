import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClaudeCliToolDriver,
  flattenMessagesForCli,
  reduceStreamEvents,
  stripMcpPrefix,
} from "./cli_driver.ts";
import type { OpenAITool } from "../connectors/openrouter_base.ts";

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
