// Assistants personnels :
//   GET    /api/assistants                    → liste ;
//   POST   /api/assistants {name, role, connectorId}
//   PATCH  /api/assistants/:id {name?, role?, connectorId?, notes?, canBuild?, expected?: {role?, notes?}}
//          expected = les valeurs que l'écran a lues : si un champ modifié a changé depuis, 409 + assistant actuel ;
//   DELETE /api/assistants/:id                → ses conversations restent, sans lien ; ses horaires sont supprimés ;
//   POST   /api/assistants/:id/conversations  → nouvelle conversation liée à l'assistant.

import type { FastifyInstance } from "fastify";
import { getConnector } from "../connectors/registry.ts";
import { createConversation } from "../db.ts";
import { deleteRoutine, listRoutines } from "../routines/store.ts";
import { NAME_MAX, NOTES_MAX, ROLE_MAX, createAssistant, deleteAssistant, getAssistant, listAssistants, updateAssistant } from "./store.ts";

type Fields = { name?: string; role?: string; connectorId?: string; notes?: string; canBuild?: boolean };

/** Champs présents validés, ou le message du premier refus. */
function parseFields(body: unknown): Fields | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: Fields = {};
  const text = (key: "name" | "role" | "notes", max: number, required: boolean): string | null => {
    if (b[key] === undefined) return null;
    if (typeof b[key] !== "string") return `champ '${key}' : texte attendu`;
    const value = (b[key] as string).trim();
    if (required && value === "") return `champ '${key}' vide`;
    if (value.length > max) return `champ '${key}' trop long (${max} caractères au plus)`;
    out[key] = value;
    return null;
  };
  const refusal = text("name", NAME_MAX, true) ?? text("role", ROLE_MAX, false) ?? text("notes", NOTES_MAX, false);
  if (refusal) return refusal;
  if (b.canBuild !== undefined) {
    if (typeof b.canBuild !== "boolean") return "champ 'canBuild' : booléen attendu";
    out.canBuild = b.canBuild;
  }
  if (b.connectorId !== undefined) {
    const c = typeof b.connectorId === "string" ? getConnector(b.connectorId) : undefined;
    if (!c || c.hideFromCouncil) return "champ 'connectorId' : IA inconnue";
    out.connectorId = c.id;
  }
  return out;
}

export function registerAssistantRoutes(app: FastifyInstance): void {
  app.get("/api/assistants", async () => ({ assistants: listAssistants() }));

  app.post("/api/assistants", async (req, reply) => {
    const f = parseFields(req.body);
    if (typeof f === "string") return reply.code(400).send({ ok: false, error: f });
    if (!f.name || !f.connectorId) return reply.code(400).send({ ok: false, error: "champs 'name' et 'connectorId' requis" });
    return { ok: true, assistant: createAssistant({ name: f.name, role: f.role ?? "", connectorId: f.connectorId }) };
  });

  app.patch("/api/assistants/:id", async (req, reply) => {
    const f = parseFields(req.body);
    if (typeof f === "string") return reply.code(400).send({ ok: false, error: f });
    const id = (req.params as { id: string }).id;
    // Deux fenêtres : un champ qu'on s'apprête à remplacer ne doit pas avoir changé depuis qu'on l'a lu.
    const expected = ((req.body ?? {}) as { expected?: Record<string, unknown> }).expected;
    const current = getAssistant(id);
    if (current && expected && typeof expected === "object" && (["role", "notes"] as const).some((k) => f[k] !== undefined && typeof expected[k] === "string" && expected[k] !== current[k])) {
      return reply.code(409).send({ ok: false, error: "Cet assistant a été modifié dans une autre fenêtre depuis votre ouverture.", assistant: current });
    }
    const assistant = updateAssistant(id, f);
    return assistant ? { ok: true, assistant } : reply.code(404).send({ ok: false, error: "assistant introuvable" });
  });

  app.delete("/api/assistants/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!deleteAssistant(id)) return reply.code(404).send({ ok: false, error: "assistant introuvable" });
    // Ses horaires partent avec lui : sans assistant, ils échoueraient à chaque passage.
    for (const r of listRoutines()) if (r.action.kind === "assistant_prompt" && r.action.assistantId === id) deleteRoutine(r.id);
    return { ok: true };
  });

  app.post("/api/assistants/:id/conversations", async (req, reply) => {
    const assistant = getAssistant((req.params as { id: string }).id);
    if (!assistant) return reply.code(404).send({ ok: false, error: "assistant introuvable" });
    return createConversation(assistant.name, "direct", null, assistant.id);
  });
}
