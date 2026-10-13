// Spec 009 — Routes REST /api/skills (patron routes/memory_v2.ts : isAuthed injecté,
// 401 sinon). Lecture et gestion disponibles quelle que soit la gate
// `skills.enabled` (elle ne gouverne que l'injection automatique).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { insertAuditEvent } from "../db.ts";
import { syncSkillsWriteToolsRegistry } from "../mcp/gateway/adapters/skills_local.ts";
import { SKILLS_SETTING_KEYS, getSkillsSettings, updateSkillsSettings } from "../skills/config.ts";
import { sweepSkillLifecycle } from "../skills/lifecycle.ts";
import { rescanSkills } from "../skills/scan.ts";
import { isSkillStatus, type SkillRow } from "../skills/schema.ts";
import {
  activateSkill,
  archiveSkill,
  getSkill,
  listSkills,
  listSkillVersions,
  pinSkill,
  restoreSkill,
  type TransitionResult,
} from "../skills/store.ts";

export interface RegisterSkillsRoutesOpts {
  isAuthed: (req: FastifyRequest) => Promise<boolean> | boolean;
}

const MAX_ARCHIVE_REASON = 200;

/** Fiche publique : tout sauf le corps (servi par GET /api/skills/:name). */
export function toPublicSkill(s: SkillRow): Record<string, unknown> {
  return {
    name: s.name,
    description: s.description,
    status: s.status,
    always_apply: s.always_apply,
    user_invocable: s.user_invocable,
    pinned: s.pinned,
    flagged: s.flagged,
    invalid_reason: s.invalid_reason,
    created_by: s.created_by,
    created_by_detail: s.created_by_detail,
    conversation_id: s.conversation_id,
    run_id: s.run_id,
    version: s.version,
    content_sha256: s.content_sha256,
    inject_count: s.inject_count,
    invoke_count: s.invoke_count,
    view_count: s.view_count,
    last_used_at: s.last_used_at,
    last_invoked_at: s.last_invoked_at,
    created_at: s.created_at,
    updated_at: s.updated_at,
    archived_at: s.archived_at,
    archive_reason: s.archive_reason,
  };
}

function sendTransition(reply: FastifyReply, r: TransitionResult): unknown {
  if (!r.ok) return reply.code(r.status).send({ ok: false, error: r.error });
  return reply.send({ ok: true, skill: toPublicSkill(r.skill) });
}

export function registerSkillsRoutes(app: FastifyInstance, opts: RegisterSkillsRoutesOpts): void {
  const guard = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (await opts.isAuthed(req)) return true;
    reply.code(401).send({ error: "unauthorized" });
    return false;
  };

  app.get<{ Querystring: { status?: string } }>("/api/skills", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const status = req.query.status;
    if (status !== undefined && status !== "" && !isSkillStatus(status)) {
      return reply.code(400).send({ ok: false, error: "status inconnu" });
    }
    sweepSkillLifecycle();
    return {
      ok: true,
      settings: getSkillsSettings(),
      skills: listSkills(status ? status : undefined).map(toPublicSkill),
    };
  });

  app.post("/api/skills/rescan", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    return { ok: true, ...rescanSkills() };
  });

  app.post("/api/skills/settings", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const r = updateSkillsSettings(req.body ?? {});
    if (!r.ok) return reply.code(400).send({ ok: false, error: r.error });
    insertAuditEvent("skills.settings", "user", { changed: r.changed, settings: r.settings });
    // La gate d'écriture agent pilote la présence de skills.create / skills.edit
    // dans le registre d'outils : on le resynchronise sans attendre un redémarrage.
    if (r.changed.includes(SKILLS_SETTING_KEYS.agentWrite)) syncSkillsWriteToolsRegistry();
    return { ok: true, settings: r.settings };
  });

  app.get<{ Params: { name: string } }>("/api/skills/:name", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const s = getSkill(req.params.name);
    if (!s) return reply.code(404).send({ ok: false, error: "skill inconnue" });
    return {
      ok: true,
      skill: {
        ...toPublicSkill(s),
        content: s.body,
        metadata: s.metadata,
        references: s.references,
        versions: listSkillVersions(s.name),
      },
    };
  });

  app.post<{ Params: { name: string } }>("/api/skills/:name/activate", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    return sendTransition(reply, activateSkill(req.params.name));
  });

  app.post<{ Params: { name: string } }>("/api/skills/:name/archive", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const b = (req.body ?? {}) as { reason?: unknown };
    if (b.reason !== undefined && (typeof b.reason !== "string" || b.reason.length > MAX_ARCHIVE_REASON)) {
      return reply.code(400).send({ ok: false, error: `reason : chaîne de ${MAX_ARCHIVE_REASON} caractères max` });
    }
    return sendTransition(reply, archiveSkill(req.params.name, (b.reason as string | undefined) ?? null));
  });

  app.post<{ Params: { name: string } }>("/api/skills/:name/restore", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    return sendTransition(reply, restoreSkill(req.params.name));
  });

  app.post<{ Params: { name: string } }>("/api/skills/:name/pin", async (req, reply) => {
    if (!(await guard(req, reply))) return;
    const b = (req.body ?? {}) as { pinned?: unknown };
    if (typeof b.pinned !== "boolean") return reply.code(400).send({ ok: false, error: "pinned : booléen requis" });
    return sendTransition(reply, pinSkill(req.params.name, b.pinned));
  });
}
