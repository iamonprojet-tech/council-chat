// Attribution réelle : IA du pilote, fusion sans doublon, persistance des runs,
// workflows et missions, historique laissé « sans IA identifiée ».

import { test } from "node:test";
import assert from "node:assert/strict";

import { agentIdForDriver, mergeAgentIds, parseAgentIds } from "./attribution.ts";
import { db, migrateAddColumn } from "../db.ts";
import { createRun, getRun } from "../agentic/store.ts";
import { addEngineRunAgents, createEngineRun, getEngineRun } from "../engine/store.ts";
import { createWorkflow, getWorkflow } from "../workflows/store.ts";
import { tryCreateProposalFromMessage } from "../workflows/from_chat.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";

const endpoint = "https://openrouter.ai/api/v1";
const openrouter = (model: string) => ({ version: 1, provider: "openrouter", model, endpoint }) as const;

test("IA du pilote : CLI = Claude, OpenRouter = fournisseur du modèle, sinon aucune", () => {
  assert.equal(agentIdForDriver({ version: 1, provider: "cli", model: "opus", executable: "claude" }), "claude");
  const cases: Array<[string, string | null]> = [
    ["anthropic/claude-opus-5", "claude"], ["openai/gpt-5", "codex"], ["google/gemini-2.5-pro", "gemini"],
    ["moonshotai/kimi-k2", "kimi"], ["deepseek/deepseek-chat", "deepseek_api"], ["x-ai/grok-4", "grok_api"],
    ["z-ai/glm-4.6", "glm_api"], ["meta-llama/llama-4", null], ["claude-sans-prefixe", null],
  ];
  for (const [model, id] of cases) assert.equal(agentIdForDriver(openrouter(model)), id, model);
  assert.equal(agentIdForDriver({ version: 1, provider: "simulation", model: "simulation:local" }), null);
  assert.equal(agentIdForDriver(undefined), null);
});

test("fusion : sans doublon ni vide, ordre d'entrée ; colonne illisible = vide", () => {
  assert.deepEqual(mergeAgentIds(["claude"], ["gemini", null, "", "claude", "codex"]), ["claude", "gemini", "codex"]);
  assert.deepEqual(parseAgentIds('["kimi","kimi",3,"codex"]'), ["kimi", "codex"]);
  for (const raw of [null, undefined, "", "{", '{"a":1}']) assert.deepEqual(parseAgentIds(raw), []);
});

test("migration idempotente : rejouée sans erreur, l'historique reste sans IA", () => {
  db.prepare(`INSERT INTO agentic_runs (id,user_id,conversation_id,goal,model,status,created_at,updated_at)
    VALUES ('legacy-run','bibi','c','g','anthropic/claude-opus-5','done','2026-01-01','2026-01-01')`).run();
  migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN agent_ids_json TEXT NOT NULL DEFAULT '[]'", "agent_ids_json");
  assert.deepEqual(getRun("legacy-run")?.agent_ids, [], "pas de rétro-déduction depuis le modèle");
});

test("run agentique : IA dérivée de l'identité du pilote à la création", () => {
  const base = { user_id: "bibi", conversation_id: "c", goal: "g" };
  assert.deepEqual(createRun({ ...base, model: "x-ai/grok-4", driver_identity: openrouter("x-ai/grok-4") }).agent_ids, ["grok_api"]);
  assert.deepEqual(createRun({ ...base, model: "simulation:local", driver_identity: { version: 1, provider: "simulation", model: "simulation:local" } }).agent_ids, []);
  assert.deepEqual(createRun({ ...base, model: "m" }).agent_ids, []);
});

test("mission : IA ajoutées au fil de l'exécution, sans doublon", () => {
  const run = createEngineRun({ conversation_id: "c", goal: "g" });
  assert.deepEqual(run.agent_ids, []);
  addEngineRunAgents(run.id, ["claude", "gemini"]);
  addEngineRunAgents(run.id, ["claude", null, "codex"]);
  assert.deepEqual(getEngineRun(run.id)?.agent_ids, ["claude", "gemini", "codex"]);
  addEngineRunAgents("absente", ["claude"]);
  assert.equal(getEngineRun("absente"), null);
});

test("workflow : l'IA auteure de la proposition, rien pour les étapes", () => {
  assert.deepEqual(createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [] }).agent_ids, []);
  upsertEntry({ tool_id: "attr.read", server_id: "attr", description: "lecture", risk_level: "low", requires_confirm: false, install_status: "ready" });
  try {
    const content = "```workflow\n" + JSON.stringify({ goal: "x", summary: "y", steps: [{ step: 1, tool_id: "attr.read", args: {}, depends_on: [] }] }) + "\n```";
    const r = tryCreateProposalFromMessage({ user_id: "bibi", content, message_id: "m-attr", conversation_id: "c", agent_id: "gemini" });
    assert.equal(r.ok, true);
    assert.deepEqual(getWorkflow(r.workflow!.id)?.agent_ids, ["gemini"]);
    const anonymous = tryCreateProposalFromMessage({ user_id: "bibi", content, message_id: "m-attr-2", conversation_id: "c" });
    assert.deepEqual(anonymous.workflow?.agent_ids, []);
  } finally {
    db.prepare("DELETE FROM tools_registry WHERE tool_id = ?").run("attr.read");
  }
});
