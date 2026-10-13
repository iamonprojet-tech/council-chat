// Audit ticket unique 2026-08-10, P0 #10a.
//
// Le brouillon de cible d'un ordre de travail n'était persisté nulle part :
// générer un ordre puis naviguer ailleurs perdait la saisie sans avertir. Le
// ticket demande localStorage ET API — ce fichier couvre le versant serveur,
// dont la tolérance aux valeurs absentes ou corrompues (un brouillon ne doit
// jamais faire échouer GET /api/settings).

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-wo-draft-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const { setSetting } = await import("./db.ts");
const { readWorkOrderDraft } = await import("./app.ts");

describe("readWorkOrderDraft", () => {
  it("rend un brouillon vide quand rien n'est enregistré", () => {
    assert.deepEqual(readWorkOrderDraft(), { projectPath: "", executor: "claude-code" });
  });

  it("relit un brouillon enregistré", () => {
    setSetting("workorder.draft", JSON.stringify({ projectPath: "/home/ubuntu/x", executor: "codex" }));
    assert.deepEqual(readWorkOrderDraft(), { projectPath: "/home/ubuntu/x", executor: "codex" });
  });

  it("ne casse pas sur une valeur corrompue", () => {
    setSetting("workorder.draft", "{ceci n'est pas du JSON");
    assert.deepEqual(readWorkOrderDraft(), { projectPath: "", executor: "claude-code" });
  });

  it("refuse un exécutant hors liste (le brouillon ne doit pas injecter n'importe quoi)", () => {
    setSetting("workorder.draft", JSON.stringify({ projectPath: "/tmp/a", executor: "rm -rf" }));
    assert.equal(readWorkOrderDraft().executor, "claude-code");
  });

  it("ignore un projectPath non-string", () => {
    setSetting("workorder.draft", JSON.stringify({ projectPath: 42, executor: "gemini" }));
    assert.deepEqual(readWorkOrderDraft(), { projectPath: "", executor: "claude-code" });
  });
});
