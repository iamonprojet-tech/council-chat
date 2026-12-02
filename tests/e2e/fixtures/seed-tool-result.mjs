// Modèle scripté ; lecture filesystem MCP, dispatch Boby et persistance réels.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
const scratch = dirname(process.argv[2]);
process.env.NODE_ENV = "test";
process.env.BOBY_DB_PATH = process.argv[2];
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_LOG_DIR = join(scratch, "logs");
process.env.BOBY_WORKSPACES_ROOT = join(scratch, "workspaces");
process.env.BOBY_GATEWAY_KEY = "d".repeat(64);
globalThis.fetch = async () => { throw new Error("NETWORK_DISABLED_BY_FIXTURE"); };
const root = join(scratch, "context-source");
mkdirSync(root, { recursive: true });
const file = join(root, "rapport.txt");
const raw = "début normal\n".repeat(2000) + "PREUVE_CENTRALE: le contrôle B17 a échoué.\n" + "fin normale\n".repeat(2000);
writeFileSync(file, raw);
const { createRun, getRun, listEvents } = await import("../../../src/server/agentic/store.ts");
const { dbRecorder } = await import("../../../src/server/agentic/run_recorder.ts");
const { runAgenticLoop } = await import("../../../src/server/agentic/loop.ts");
const { setSetting } = await import("../../../src/server/db.ts");
const { getOrCreateFilesystemAdapter, closeFilesystemAdapter } = await import("../../../src/server/mcp/gateway/state.ts");
const { setServerStateForConv } = await import("../../../src/server/mcp/gateway/gateway.ts");
const { upsertEntry } = await import("../../../src/server/mcp/gateway/tools_registry.ts");
const { buildToolSpecs } = await import("../../../src/server/agentic/tool_specs.ts");
setSetting("autonomy.halt", "0");
const delayed = process.argv[3] === "--deferred";
const goal = delayed ? "Observer la nouvelle preuve dans la mission ouverte" : "Retrouver la preuve centrale";
const run = createRun({ user_id: "bibi", conversation_id: delayed ? "agentic:publication-visible" : "agentic:context-visible", goal, model: "fixture déterministe" });
if (delayed) {
  // La mission existe réellement, mais sa première observation attend que le navigateur la voie vide.
  const permission = new Promise(resolve => process.once("message", resolve));
  process.send({ runId: run.id, goal });
  if (await permission !== "publish") throw new Error("Signal de publication de la fixture invalide");
  process.disconnect();
}
const adapter = getOrCreateFilesystemAdapter(run.conversation_id, [root]);
const recorder = dbRecorder(run.id);
try {
  const connected = await adapter.connect();
  if (!connected.ok || !adapter.isConnected()) throw new Error("connexion filesystem refusée");
  const available = await adapter.listTools();
  if (!available.some((tool) => tool.name === "filesystem.read_text_file")) throw new Error("outil filesystem absent");
  upsertEntry({ tool_id: "filesystem.read_text_file", server_id: "filesystem", description: "Lire le rapport du laboratoire",
    install_status: "ready", risk_level: "low", capabilities: [], required_scopes: ["fs:read"], requires_confirm: false });
  setServerStateForConv(run.conversation_id, "filesystem", { enabled: true, grantedScopes: ["fs:read"] });
  let step = 0;
  let reference;
  const driver = { model: "fixture déterministe", async complete(messages) {
    step++;
    let name, args;
    if (step === 1) { name = "filesystem__read_text_file"; args = { path: file }; }
    else if (step === 2) {
      const observation = String(messages.at(-1).content);
      if (observation.includes("PREUVE_CENTRALE")) throw new Error("fixture mal positionnée");
      reference = JSON.parse(/RÉSULTAT COMPLET (\{.*\}) —/.exec(observation)?.[1] || "null");
      if (!reference) throw new Error("référence native absente");
      name = "boby__read_result"; args = { result_id: reference.result_id, query: "PREUVE_CENTRALE" };
    } else {
      if (!String(messages.at(-1).content).includes("le contrôle B17 a échoué")) throw new Error("preuve non récupérée");
      return { content: `Le contrôle B17 a échoué. Preuve : ${reference.result_id}.`, thinking: "", finish_reason: "stop", tool_calls: [] };
    }
    return { content: "", thinking: "", finish_reason: "tool_calls",
      tool_calls: [{ id: `call-${step}`, name, arguments: JSON.stringify(args) }] };
  } };
  const result = await runAgenticLoop({ goal: run.goal, user_id: run.user_id, conversation_id: run.conversation_id,
    driver, recorder, toolSpecs: buildToolSpecs() });
  if (result.status !== "done") throw new Error(result.error || result.status);
  const events = listEvents(run.id);
  if (events.length !== 2 || events.some((event) => !event.ok)) throw new Error("trace réelle inattendue");
  console.log(JSON.stringify({ run: getRun(run.id), reference, events,
    source_sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
    model: "SIMULATED", filesystem: "REAL_MCP", dispatch: "REAL_BOBY" }));
} finally { await closeFilesystemAdapter(run.conversation_id); }
