// Colonne OS — toolset du moteur (buildEngineToolSpecs) : les outils Gmail
// LECTURE sont exposés à la boucle agentique du moteur, les ÉCRITURES (confirm)
// sont exclues. Régression du câblage Gmail→moteur (31-mai).

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-engine-toolset-")), "test.sqlite");

const reg = await import("../mcp/gateway/tools_registry.ts");
const { buildEngineToolSpecs } = await import("./workspace_context.ts");

before(() => {
  reg._resetForTest();
  // Configuration RÉELLE du bootstrap : l'écriture filesystem exige une
  // confirmation globalement, mais le moteur doit l'exposer dans son clone car
  // l'approbation humaine porte sur le patch final.
  reg.upsertEntry({
    tool_id: "filesystem.write_file",
    server_id: "filesystem",
    description: "write",
    install_status: "ready",
    requires_confirm: true,
    capabilities: ["credential_required", "external_write"],
  });
  // Gmail LECTURE : ready + non-confirm → doit apparaître dans le bundle moteur.
  reg.upsertEntry({ tool_id: "gmail.GMAIL_FETCH_EMAILS", server_id: "gmail", description: "list emails", install_status: "ready", requires_confirm: false });
  reg.upsertEntry({ tool_id: "gmail.GMAIL_GET_PROFILE", server_id: "gmail", description: "profile", install_status: "ready", requires_confirm: false });
  // Gmail ÉCRITURE : ready mais requires_confirm → doit être EXCLU (gate humain).
  reg.upsertEntry({ tool_id: "gmail.GMAIL_SEND_EMAIL", server_id: "gmail", description: "send", install_status: "ready", requires_confirm: true });
});

test("buildEngineToolSpecs expose les lectures Gmail, exclut les écritures", () => {
  const names = new Set(buildEngineToolSpecs().specs.map((s) => s.function.name));
  // '.' est sanitizé en '__' pour les noms de fonction OpenAI.
  assert.ok(names.has("gmail__GMAIL_FETCH_EMAILS"), "GMAIL_FETCH_EMAILS exposé");
  assert.ok(names.has("gmail__GMAIL_GET_PROFILE"), "GMAIL_GET_PROFILE exposé");
  assert.ok(names.has("filesystem__write_file"), "filesystem.write_file exposé");
  assert.equal(names.has("gmail__GMAIL_SEND_EMAIL"), false, "GMAIL_SEND_EMAIL (confirm) EXCLU");
});

test("aucun outil d'écriture Gmail ne fuit dans le moteur", () => {
  const gmail = buildEngineToolSpecs().specs
    .map((s) => s.function.name)
    .filter((n) => n.toLowerCase().includes("gmail"));
  const writes = gmail.filter((n) => /SEND|DRAFT|REPLY|MODIFY|DELETE|TRASH/i.test(n));
  assert.deepEqual(writes, [], "aucune écriture gmail exposée");
});
