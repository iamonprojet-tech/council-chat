// PR-B v0.96 — Tests du lifecycle projet.

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";

const TMP = mkdtempSync(join(tmpdir(), "boby-lifecycle-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_WORKSPACES_ROOT = join(TMP, "workspaces");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });
mkdirSync(process.env.BOBY_WORKSPACES_ROOT, { recursive: true });

const { db } = await import("../db.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const { _resetForTest: resetWorkflows } = await import("../workflows/store.ts");
const {
  launchProject,
  getProjectStatus,
  resumeProject,
  reconcileProjectsAtBoot,
  projectStatusForWorkflowResult,
  rebaseProjectDag,
} = await import("./lifecycle.ts");
const {
  createProject,
  createConversation,
  getProjectWorkflows,
  getProject,
  linkProjectWorkflow,
  listProjects,
  insertMessage,
  updateProject,
} = await import("../db.ts");
const { createEngineRun, updateEngineRun } = await import("../engine/store.ts");
const { createWorkflow, getWorkflow, updateWorkflow } = await import("../workflows/store.ts");
const { registerProjectLifecycleRoutes } = await import("./routes.ts");
const { PROJECT_TEMPLATES } = await import("./templates.ts");
const PROJECTS_ROOT = process.env.BOBY_PROJECTS_ROOT!;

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
  it("crée un projet, un repo isolé, un workflow et les lie", async () => {
    const res = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Mon Site",
      inputs: { name: "Mon Site", description: "Un site vitrine", domain: "monsite.fr" },
    });
    assert.ok(res.ok, `launchProject a échoué : ${res.error}`);
    assert.ok(res.project, "project doit exister");
    assert.ok(res.workflow, "workflow doit exister");

    assert.equal(res.project!.status, "building");
    assert.equal(res.project!.template_id, "web-blog");
    assert.equal(res.project!.last_workflow_id, res.workflow!.id);
    assert.ok(res.project!.repo_path);
    assert.equal(res.project!.root_path, res.project!.repo_path);
    assert.ok(existsSync(join(res.project!.repo_path!, ".git")));
    assert.ok(
      res.workflow!.dag.every((s) =>
        typeof s.args.cwd !== "string" || s.args.cwd === res.project!.repo_path,
      ),
      "tous les outils locaux doivent viser le repo du projet",
    );

    const links = getProjectWorkflows(res.project!.id);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.workflow_id, res.workflow!.id);
  });

  it("refuse un template_id inconnu", async () => {
    const res = await launchProject({ user_id: "u-test", template_id: "nope", name: "X", inputs: { description: "Présentation" } });
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("template_id inconnu"));
  });

  it("refuse un tool_id manquant dans le registry", async () => {
    reg._resetForTest();
    // On ne seed que filesystem.create_directory, le reste est manquant
    reg.upsertEntry({ tool_id: "filesystem.create_directory", server_id: "filesystem", description: "x", category: "dev", risk_level: "low" });
    const res = await launchProject({ user_id: "u-test", template_id: "web-blog", name: "X", inputs: { description: "Présentation" } });
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("tool_ids manquants"));
  });

  it("refuse un tool présent mais non READY avant de provisionner", async () => {
    reg.setInstallStatus("filesystem.write_file", "pending");
    const res = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Non Ready",
      inputs: { name: "Non Ready", description: "d" },
    });
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /tool_ids non READY : filesystem\.write_file \(pending\)/);
  });

  it("refuse un template à racines concurrentes avant tout provisionnement", async () => {
    // Aucun des templates livrés ne déclare deux racines : on enregistre un
    // template hostile dans le VRAI registre (relu à chaque getTemplate).
    PROJECT_TEMPLATES["racines-concurrentes"] = {
      id: "racines-concurrentes",
      name: "Racines concurrentes",
      description: "template hostile : deux racines filesystem distinctes",
      category: "dev",
      ask_for: [],
      generate_workflow: () => [
        {
          index: 0,
          tool_id: "filesystem.create_directory",
          args: { path: "alpha" },
          depends_on: [],
          description: "racine a",
          requires_confirm: false,
        },
        {
          index: 1,
          tool_id: "filesystem.create_directory",
          args: { path: "beta" },
          depends_on: [],
          description: "racine b",
          requires_confirm: false,
        },
      ],
    };
    const projectsBefore = listProjects().length;
    const reposBefore = readdirSync(PROJECTS_ROOT).sort();
    try {
      const res = await launchProject({
        user_id: "u-test",
        template_id: "racines-concurrentes",
        name: "Ambigu",
        inputs: {},
      });
      assert.equal(res.ok, false);
      assert.equal(res.error, "racine de template ambiguë : alpha, beta");
      assert.equal(res.project, undefined);
      assert.equal(res.workflow, undefined);
      // Frontière : le refus tombe APRÈS la validation registry mais AVANT le
      // provisionnement du repo et avant la moindre ligne en base.
      assert.deepEqual(readdirSync(PROJECTS_ROOT).sort(), reposBefore);
      assert.equal(listProjects().length, projectsBefore);
    } finally {
      delete PROJECT_TEMPLATES["racines-concurrentes"];
    }
  });
});

describe("projects templates truth", () => {
  it("expose et désactive un modèle dont un outil n'est pas READY", async () => {
    reg.setInstallStatus("media.fal.flux-2", "pending");
    const app = Fastify();
    registerProjectLifecycleRoutes(app);
    try {
      const response = await app.inject({ method: "GET", url: "/api/projects/templates" });
      assert.equal(response.statusCode, 200);
      const templates = response.json().templates as Array<{
        id: string;
        available: boolean;
        unavailable_tools: string[];
      }>;
      const marketing = templates.find((template) => template.id === "marketing-campagne")!;
      const web = templates.find((template) => template.id === "web-blog")!;
      assert.equal(marketing.available, false);
      assert.ok(marketing.unavailable_tools.includes("media.fal.flux-2"));
      assert.equal(web.available, true);
      assert.deepEqual(web.unavailable_tools, []);
    } finally {
      await app.close();
    }
  });

  it("isole un template dont la génération lève sans casser la liste entière", async () => {
    PROJECT_TEMPLATES["generation-cassee"] = {
      id: "generation-cassee",
      name: "Génération cassée",
      description: "template dont la génération échoue",
      category: "dev",
      ask_for: [],
      generate_workflow() {
        throw new Error("génération impossible");
      },
    };
    const app = Fastify();
    registerProjectLifecycleRoutes(app);
    try {
      const response = await app.inject({ method: "GET", url: "/api/projects/templates" });
      // Un template cassé ne doit pas transformer la liste en 500.
      assert.equal(response.statusCode, 200);
      const templates = response.json().templates as Array<{
        id: string;
        available: boolean;
        unavailable_tools: string[];
      }>;
      assert.equal(templates.length, Object.keys(PROJECT_TEMPLATES).length);
      const broken = templates.find((template) => template.id === "generation-cassee")!;
      assert.deepEqual(broken.unavailable_tools, ["template_generation_error"]);
      assert.equal(broken.available, false);
      // Le catch est isolé template par template : les sains restent utilisables.
      const healthy = templates.find((template) => template.id === "web-blog")!;
      assert.equal(healthy.available, true);
      assert.deepEqual(healthy.unavailable_tools, []);
    } finally {
      delete PROJECT_TEMPLATES["generation-cassee"];
      await app.close();
    }
  });
});

describe("lifecycle.rebaseProjectDag", () => {
  it("retire le dossier template des chemins filesystem et ancre cwd dans le repo", () => {
    const dag = [
      { index: 0, tool_id: "filesystem.create_directory", args: { path: "demo" }, depends_on: [], description: "root", requires_confirm: false },
      { index: 1, tool_id: "filesystem.write_file", args: { path: "demo/src/a.ts", content: "x" }, depends_on: [0], description: "file", requires_confirm: false },
      { index: 2, tool_id: "npm.test", args: { cwd: "demo", script: "test" }, depends_on: [1], description: "test", requires_confirm: true },
    ];
    const rebased = rebaseProjectDag(dag, "/tmp/projects/demo/repo");
    assert.equal(rebased[0]!.args.path, ".");
    assert.equal(rebased[1]!.args.path, "src/a.ts");
    assert.equal(rebased[2]!.args.cwd, "/tmp/projects/demo/repo");
  });

  it("refuse un template qui déclare plusieurs racines", () => {
    const dag = [
      { index: 0, tool_id: "filesystem.create_directory", args: { path: "demo" }, depends_on: [], description: "root-a", requires_confirm: false },
      { index: 1, tool_id: "filesystem.create_directory", args: { path: "assets" }, depends_on: [], description: "root-b", requires_confirm: false },
    ];
    assert.throws(
      () => rebaseProjectDag(dag, "/tmp/projects/demo/repo"),
      /racine de template ambiguë : demo, assets/,
    );
  });
});

describe("lifecycle.projectStatusForWorkflowResult", () => {
  it("conserve un projet en construction quand le workflow attend le juge humain", () => {
    assert.equal(
      projectStatusForWorkflowResult({
        ok: false,
        workflow: { status: "paused" },
        needs_human: { confirm_id: "confirm-1", step_index: 5, reason: "npm.test" },
      }),
      "building",
    );
  });

  it("distingue une réussite d'un véritable échec terminal", () => {
    assert.equal(
      projectStatusForWorkflowResult({ ok: true, workflow: { status: "done" } }),
      "completed",
    );
    assert.equal(
      projectStatusForWorkflowResult({ ok: false, workflow: { status: "failed" }, error: "boom" }),
      "failed",
    );
    assert.equal(
      projectStatusForWorkflowResult({ ok: false, workflow: { status: "cancelled" }, error: "denied" }),
      "cancelled",
    );
    assert.equal(
      projectStatusForWorkflowResult({ ok: true, workflow: { status: "running" } }),
      "building",
      "un no-op concurrent ne doit jamais annoncer le projet déployé",
    );
  });
});

describe("lifecycle.getProjectStatus", () => {
  it("retourne le statut complet d'un projet", async () => {
    const launched = await launchProject({
      user_id: "u-test",
      template_id: "cli-node",
      name: "Mon CLI",
      inputs: { name: "Mon CLI", command_purpose: "do things" },
    });
    assert.ok(launched.ok);
    const status = getProjectStatus(launched.project!.id, "bibi");
    assert.ok(status);
    assert.equal(status!.project.id, launched.project!.id);
    assert.ok(status!.last_workflow);
    assert.equal(status!.steps_progress.total, launched.workflow!.dag.length);
  });

  it("retourne null pour un projet inexistant", () => {
    assert.equal(getProjectStatus("nope", "bibi"), null);
  });

  it("retourne la dernière Mission durable et son log borné sans inventer de workflow", () => {
    const project = createProject(`Mission status ${crypto.randomUUID()}`, TMP);
    const conversation = createConversation("Mission status", "projet", project.id);
    const run = createEngineRun({
      conversation_id: conversation.id,
      project_id: project.id,
      goal: "mission volontairement en erreur",
    });
    updateEngineRun(run.id, { status: "error", phase: "execute", error: "driver indisponible" });

    const statusWithoutLog = getProjectStatus(project.id, "bibi")!;
    assert.equal(statusWithoutLog.latest_mission?.log, null);
    assert.equal(statusWithoutLog.latest_mission?.log_truncated, false);

    insertMessage({
      conversation_id: run.conversation_id,
      role: "assistant",
      author_id: "engine",
      author_name: "Moteur boby",
      content: `${"x".repeat(5_000)}\nErreur moteur : driver indisponible`,
      status: "error",
      meta: { engine_run_id: run.id },
    });

    const status = getProjectStatus(project.id, "bibi")!;
    assert.equal(status.project.status, "failed");
    assert.equal(status.last_workflow, null);
    assert.equal(status.latest_mission?.id, run.id);
    assert.equal(status.latest_mission?.status, "error");
    assert.equal(status.latest_mission?.error, "driver indisponible");
    assert.equal(status.latest_mission?.log_truncated, true);
    assert.match(status.latest_mission?.log ?? "", /Erreur moteur : driver indisponible$/);
    assert.ok((status.latest_mission?.log?.length ?? 0) <= 4_000);
  });
});

describe("lifecycle.resumeProject", () => {
  it("répercute l'échec réel d'un outil absent après la reprise détachée", async () => {
    const project = createProject("Resume missing tool", TMP);
    const workflow = createWorkflow({
      user_id: "u-test",
      title: "Resume missing tool",
      goal: "Exercer le chemin public d'échec discovery",
      initial_status: "planned",
      dag: [{
        index: 0,
        tool_id: "coverage.lifecycle.deliberately_missing_tool",
        args: {},
        depends_on: [],
        description: "outil volontairement absent du registre isolé",
        requires_confirm: false,
      }],
    });
    linkProjectWorkflow(project.id, workflow.id);
    updateProject(project.id, { status: "failed", last_workflow_id: workflow.id });

    const resumed = resumeProject(project.id);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.project?.status, "building");

    for (let attempt = 0; attempt < 100; attempt++) {
      if (getWorkflow(workflow.id)?.status === "failed" && getProject(project.id)?.status === "failed") break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(getWorkflow(workflow.id)?.status, "failed");
    assert.equal(getProject(project.id)?.status, "failed");
  });
});

describe("lifecycle.reconcileProjectsAtBoot", () => {
  it("met à jour les projets building dont le workflow est done/failed", async () => {
    const launched = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Reconcile Test",
      inputs: { name: "Reconcile Test", description: "d" },
    });
    assert.ok(launched.ok);
    const pid = launched.project!.id;

    // Simule un workflow terminé en base (on force le status du workflow à done)
    updateWorkflow(launched.workflow!.id, { status: "done" });

    reconcileProjectsAtBoot();
    const p = getProject(pid);
    assert.equal(p!.status, "completed");
  });

  it("répare aussi un ancien faux échec dont le workflow a été annulé", async () => {
    const launched = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Cancelled Reconcile Test",
      inputs: { name: "Cancelled Reconcile Test", description: "d" },
    });
    assert.ok(launched.ok);
    updateWorkflow(launched.workflow!.id, { status: "cancelled" });
    updateProject(launched.project!.id, { status: "failed" });

    reconcileProjectsAtBoot();
    assert.equal(getProject(launched.project!.id)!.status, "cancelled");
  });

  it("échoue un projet en construction qui n'a plus aucun workflow rattaché", async () => {
    const launched = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Sans Workflow",
      inputs: { name: "Sans Workflow", description: "d" },
    });
    assert.ok(launched.ok);
    const pid = launched.project!.id;
    // Un crash entre la création du projet et celle du workflow laisse le
    // projet en construction sans rien à reprendre : il doit finir en échec.
    updateProject(pid, { status: "building", last_workflow_id: null });

    reconcileProjectsAtBoot();
    assert.equal(getProject(pid)!.status, "failed");
    assert.equal(getProject(pid)!.last_workflow_id, null);
  });

  it("échoue un projet dont le workflow s'est terminé en erreur", async () => {
    const failed = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Failed Reconcile",
      inputs: { name: "Failed Reconcile", description: "d" },
    });
    assert.ok(failed.ok);
    updateWorkflow(failed.workflow!.id, { status: "failed" });

    reconcileProjectsAtBoot();
    assert.equal(getProject(failed.project!.id)!.status, "failed");
  });

  it("laisse intact un projet dont le workflow tourne encore", async () => {
    const running = await launchProject({
      user_id: "u-test",
      template_id: "web-blog",
      name: "Running Reconcile",
      inputs: { name: "Running Reconcile", description: "d" },
    });
    assert.ok(running.ok);
    updateWorkflow(running.workflow!.id, { status: "running" });
    updateProject(running.project!.id, { status: "building" });

    reconcileProjectsAtBoot();
    // Pas de double-exécution : le statut reste celui du run en cours.
    assert.equal(getProject(running.project!.id)!.status, "building");
    assert.equal(getProject(running.project!.id)!.last_workflow_id, running.workflow!.id);
  });
});
