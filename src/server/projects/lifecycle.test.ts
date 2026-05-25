// PR-B v0.96 — Tests du lifecycle projet.

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = mkdtempSync(join(tmpdir(), "boby-lifecycle-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const { _resetForTest: resetWorkflows } = await import("../workflows/store.ts");
const { launchProject, getProjectStatus, resumeProject, reconcileProjectsAtBoot } = await import("./lifecycle.ts");
const { getProjectWorkflows, getProject, updateProject } = await import("../db.ts");
const { updateWorkflow } = await import("../workflows/store.ts");

beforeEach(() => {
  reg._resetForTest();
  resetWorkflows();
  // Seed registry avec les tools utilisés par les templates
  const tools = [
    { tool_id: "filesystem.create_directory", server_id: "filesystem" },
    { tool_id: "filesystem.write_file", server_id: "filesystem" },
    { tool_id: "git.commit", server_id: "git" },
    { tool_id: "gh.create_pr", server_id: "gh" },
    { tool_id: "npm.test", server_id: "npm" },
    { tool_id: "browser:navigate", server_id: "playwright" },
    { tool_id: "browser:get_text", server_id: "playwright" },
    { tool_id: "tavily.search", server_id: "tavily" },
    { tool_id: "slack.post_message", server_id: "slack" },
    { tool_id: "telegram.send_message", server_id: "telegram" },
    { tool_id: "media.fal.flux-2", server_id: "media" },
    { tool_id: "media.fal.veo-3-1", server_id: "media" },
    { tool_id: "gmail.send", server_id: "gmail" },
    { tool_id: "notion.create_page", server_id: "notion" },
    { tool_id: "boby_local.chat", server_id: "boby_local" },
  ];
  for (const t of tools) {
    reg.upsertEntry({ tool_id: t.tool_id, server_id: t.server_id, description: t.tool_id, category: "dev", risk_level: "low" });
  }
});

function cleanup() {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
}
process.on("exit", cleanup);

describe("lifecycle.launchProject", () => {
  it("crée un projet, un workflow et les lie", () => {
    const res = launchProject({
      user_id: "u-test",
      template_id: "web-vitrine",
      name: "Mon Site",
      inputs: { name: "Mon Site", description: "Un site vitrine", domain: "monsite.fr" },
    });
    assert.ok(res.ok, `launchProject a échoué : ${res.error}`);
    assert.ok(res.project, "project doit exister");
    assert.ok(res.workflow, "workflow doit exister");

    assert.equal(res.project!.status, "building");
    assert.equal(res.project!.template_id, "web-vitrine");
    assert.equal(res.project!.last_workflow_id, res.workflow!.id);

    const links = getProjectWorkflows(res.project!.id);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.workflow_id, res.workflow!.id);
  });

  it("refuse un template_id inconnu", () => {
    const res = launchProject({ user_id: "u-test", template_id: "nope", name: "X", inputs: {} });
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("template_id inconnu"));
  });

  it("refuse un tool_id manquant dans le registry", () => {
    reg._resetForTest();
    // On ne seed que filesystem.create_directory, le reste est manquant
    reg.upsertEntry({ tool_id: "filesystem.create_directory", server_id: "filesystem", description: "x", category: "dev", risk_level: "low" });
    const res = launchProject({ user_id: "u-test", template_id: "web-vitrine", name: "X", inputs: {} });
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("tool_ids manquants"));
  });
});

describe("lifecycle.getProjectStatus", () => {
  it("retourne le statut complet d'un projet", () => {
    const launched = launchProject({
      user_id: "u-test",
      template_id: "cli-node",
      name: "Mon CLI",
      inputs: { name: "Mon CLI", command_purpose: "do things" },
    });
    assert.ok(launched.ok);
    const status = getProjectStatus(launched.project!.id);
    assert.ok(status);
    assert.equal(status!.project.id, launched.project!.id);
    assert.ok(status!.last_workflow);
    assert.equal(status!.steps_progress.total, launched.workflow!.dag.length);
  });

  it("retourne null pour un projet inexistant", () => {
    assert.equal(getProjectStatus("nope"), null);
  });
});

describe("lifecycle.reconcileProjectsAtBoot", () => {
  it("met à jour les projets building dont le workflow est done/failed", () => {
    const launched = launchProject({
      user_id: "u-test",
      template_id: "web-vitrine",
      name: "Reconcile Test",
      inputs: { name: "Reconcile Test", description: "d" },
    });
    assert.ok(launched.ok);
    const pid = launched.project!.id;

    // Simule un workflow terminé en base (on force le status du workflow à done)
    updateWorkflow(launched.workflow!.id, { status: "done" });

    reconcileProjectsAtBoot();
    const p = getProject(pid);
    assert.equal(p!.status, "deployed");
  });
});
