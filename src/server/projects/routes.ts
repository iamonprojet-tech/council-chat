// PR-B v0.96 — Routes API pour le lifecycle projet.

import type { FastifyInstance } from "fastify";
import { listTemplates, getTemplate, type ProjectTemplate } from "./templates.ts";
import { launchProject, getProjectStatus, resumeProject } from "./lifecycle.ts";
import { listProjects, getProject } from "../db.ts";
import { insertAuditEvent } from "../db.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";

function unavailableToolsForTemplate(template: ProjectTemplate): string[] {
  if (template.id === "web-vitrine") return [];
  try {
    return Array.from(new Set(
      template.generate_workflow({})
        .map((step) => step.tool_id)
        .filter((toolId) => {
          const entry = getEntry(toolId);
          return !entry || !isToolSelectableForAgents(entry);
        }),
    ));
  } catch {
    return ["template_generation_error"];
  }
}

export function registerProjectLifecycleRoutes(app: FastifyInstance): void {
  // GET /api/projects/templates — liste les 7 templates avec ask_for fields
  app.get("/api/projects/templates", async (_req, reply) => {
    const templates = listTemplates().map((t) => {
      const unavailable_tools = unavailableToolsForTemplate(t);
      return {
        id: t.id,
        name: t.name,
        description: t.description,
        category: t.category,
        ask_for: t.ask_for,
        available: unavailable_tools.length === 0,
        unavailable_tools,
      };
    });
    return reply.send({ templates });
  });

  // GET /api/projects/lifecycle — liste des projets v0.96 (lifecycle Kimi).
  // Renommé pour éviter collision avec /api/projects existant (PR4 Memory).
  app.get("/api/projects/lifecycle", async (_req, reply) => {
    const projects = listProjects();
    return reply.send({ projects });
  });

  // POST /api/projects/launch — crée un projet et lance son workflow
  app.post("/api/projects/launch", async (req, reply) => {
    const body = req.body as Record<string, unknown>;
    const template_id = String(body.template_id ?? "");
    const name = String(body.name ?? "");
    const inputs = (body.inputs as Record<string, unknown>) ?? {};

    if (!template_id || !name) {
      return reply.status(400).send({ ok: false, error: "template_id et name sont requis" });
    }

    const template = getTemplate(template_id);
    if (!template) {
      return reply.status(400).send({ ok: false, error: `template_id inconnu : ${template_id}` });
    }

    // Fix cross-audit Gemini : user_id résolu via header x-boby-user (pattern
    // utilisé par les routes workflows existantes). Default "bibi" (single
    // tenant). Pas de fallback "anonymous" qui casse l'auditabilité.
    const headerUser = req.headers["x-boby-user"];
    const user_id = typeof headerUser === "string" && headerUser.length > 0 ? headerUser : "bibi";

    const result = await launchProject({ user_id, template_id, name, inputs });
    if (!result.ok) {
      return reply.status(400).send({ ok: false, error: result.error });
    }

    insertAuditEvent(
      "project.launch",
      user_id,
      { project_id: result.project!.id, template_id, name },
    );

    return reply.status(201).send({
      ok: true,
      project: result.project,
      workflow: result.workflow,
    });
  });

  // GET /api/projects/lifecycle/:id — status complet (renommé v0.97 pour
  // éviter collision avec /api/projects/:id de PR4 Memory).
  app.get("/api/projects/lifecycle/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    // S.3 — la dernière mission montrée est celle de l'appelant (même identité que le lancement).
    const headerUser = req.headers["x-boby-user"];
    const status = getProjectStatus(id, typeof headerUser === "string" && headerUser.length > 0 ? headerUser : "bibi");
    if (!status) {
      return reply.status(404).send({ ok: false, error: "projet introuvable" });
    }
    return reply.send({ ok: true, ...status });
  });

  // POST /api/projects/lifecycle/:id/resume — reprend après crash (renommé v0.97).
  app.post("/api/projects/lifecycle/:id/resume", async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = resumeProject(id);
    if (!result.ok) {
      return reply.status(400).send({ ok: false, error: result.error });
    }
    return reply.send({ ok: true, project: result.project, workflow: result.workflow });
  });
}
