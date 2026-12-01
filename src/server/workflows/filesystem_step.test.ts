// Une étape filesystem d'un workflow ne doit pas échouer APRÈS la validation humaine (« unknown server "filesystem" »).
import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";

import { createProject, linkProjectWorkflow } from "../db.ts";
import { _resetFilesystemPool, getExistingFilesystemAdapter } from "../mcp/gateway/state.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { execute } from "./executor.ts";
import { createWorkflow, getWorkflow, _resetForTest as resetStore } from "./store.ts";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function seed(id: string): void {
  resetStore();
  upsertEntry({
    tool_id: "filesystem.create_directory",
    server_id: "filesystem",
    description: "Créer un dossier",
    install_status: "ready",
    requires_confirm: true,
  });
  createWorkflow({
    id,
    user_id: "bibi",
    title: "dossier",
    goal: "créer un dossier",
    dag: [{ index: 0, tool_id: "filesystem.create_directory", args: { path: "a" }, depends_on: [], description: "créer", requires_confirm: true }],
  });
}

afterEach(() => _resetFilesystemPool());

describe("étape filesystem d'un workflow", () => {
  it("hors projet : l'atelier de la conversation est ouvert avant de demander l'accord", async () => {
    seed("wf-fs-libre");
    const r = await execute("wf-fs-libre");
    assert.ok(r.needs_human, "la validation humaine est demandée");
    assert.ok(getExistingFilesystemAdapter("workflow:wf-fs-libre"), "l'adaptateur existe : l'étape approuvée pourra s'exécuter");
  });

  it("projet dont le dépôt isolé n'est plus ouvert : échec clair AVANT toute validation", async () => {
    seed("wf-fs-projet");
    linkProjectWorkflow(createProject("p", "/tmp/p-fs").id, "wf-fs-projet");
    const r = await execute("wf-fs-projet");
    assert.equal(r.needs_human, undefined, "aucun accord demandé pour une étape impossible");
    assert.equal(getWorkflow("wf-fs-projet")?.status, "failed");
    assert.match(r.error ?? "", /dossier isolé/);
    assert.equal(getExistingFilesystemAdapter("workflow:wf-fs-projet"), undefined, "jamais d'adaptateur hors du dépôt isolé");
  });
});
