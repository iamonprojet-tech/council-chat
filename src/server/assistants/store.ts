// Assistants personnels : un nom, un rôle, l'IA qui le fait tourner et un carnet tenu par
// l'utilisateur. Une conversation liée à un assistant est toujours servie par son IA, en
// direct, avec son rôle et son carnet en tête de consigne. La table vit dans db.ts (la
// colonne conversations.assistant_id la référence).

import { randomUUID } from "node:crypto";
import { db } from "../db.ts";

export interface Assistant {
  id: string;
  name: string;
  role: string;
  connector_id: string;
  notes: string;
  /** 1 = peut lancer une mission du mode Projet depuis sa conversation (livraison toujours validée par l'utilisateur). */
  can_build: number;
  created_at: string;
  updated_at: string;
}

export const NAME_MAX = 60;
export const ROLE_MAX = 4000;
export const NOTES_MAX = 8000;

const now = (): string => new Date().toISOString();

export function listAssistants(): Assistant[] {
  return db.prepare("SELECT * FROM assistants ORDER BY created_at").all() as unknown as Assistant[];
}

export function getAssistant(id: string): Assistant | null {
  return (db.prepare("SELECT * FROM assistants WHERE id = ?").get(id) as unknown as Assistant) ?? null;
}

export function createAssistant(input: { name: string; role: string; connectorId: string }): Assistant {
  const a: Assistant = { id: randomUUID(), name: input.name, role: input.role, connector_id: input.connectorId, notes: "", can_build: 0, created_at: now(), updated_at: now() };
  db.prepare("INSERT INTO assistants (id,name,role,connector_id,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
    .run(a.id, a.name, a.role, a.connector_id, a.notes, a.created_at, a.updated_at);
  return a;
}

export function updateAssistant(id: string, fields: { name?: string; role?: string; connectorId?: string; notes?: string; canBuild?: boolean }): Assistant | null {
  const current = getAssistant(id);
  if (!current) return null;
  const canBuild = fields.canBuild === undefined ? current.can_build : fields.canBuild ? 1 : 0;
  db.prepare("UPDATE assistants SET name=?, role=?, connector_id=?, notes=?, can_build=?, updated_at=? WHERE id=?")
    .run(fields.name ?? current.name, fields.role ?? current.role, fields.connectorId ?? current.connector_id, fields.notes ?? current.notes, canBuild, now(), id);
  return getAssistant(id);
}

/** Les conversations survivent : leur lien passe à NULL (ON DELETE SET NULL). */
export function deleteAssistant(id: string): boolean {
  return db.prepare("DELETE FROM assistants WHERE id = ?").run(id).changes > 0;
}

export function assistantOfConversation(conversationId: string): Assistant | null {
  return (db.prepare("SELECT a.* FROM assistants a JOIN conversations c ON c.assistant_id = a.id WHERE c.id = ?")
    .get(conversationId) as unknown as Assistant) ?? null;
}

/** Bloc placé en tête de la consigne d'un tour : qui est l'assistant, son rôle, son carnet. */
export function assistantBlock(a: Assistant): string {
  const parts = [
    `[Assistant] Dans cette conversation tu es « ${a.name} », un assistant personnel de l'utilisateur. ` +
      "Tu te présentes sous ce nom et tu tiens ton rôle à chaque réponse. " +
      "Tu réponds par du texte : tu n'as ni fichiers ni mails, et tu ne peux pas modifier ton carnet. Une demande peut t'arriver à heure fixe, sans que l'utilisateur soit présent : réponds-y de façon complète, il la lira plus tard.",
  ];
  if (a.role.trim()) parts.push(`Ton rôle :\n${a.role.trim()}`);
  if (a.notes.trim()) parts.push(`Ton carnet (notes écrites par l'utilisateur, à tenir pour vraies) :\n${a.notes.trim()}`);
  return parts.join("\n\n");
}

/**
 * Ce que le serveur impose à un tour dans la conversation d'un assistant, quoi que demande le
 * client. Discussion : son IA seule, en direct. Construction (mode Projet, seulement si la
 * permission est donnée) : son IA en tête, les autres IA demandées gardées pour critiquer le plan.
 */
export function assistantTurn<T extends { mode: string; participantIds: string[]; judgeId?: string }>(input: T, a: Assistant): T {
  if (a.can_build === 1 && input.mode === "projet") {
    return { ...input, participantIds: [a.connector_id, ...input.participantIds.filter((id) => id !== a.connector_id)], judgeId: undefined };
  }
  return { ...input, mode: "direct", participantIds: [a.connector_id], judgeId: undefined };
}

/** Ce qui accompagne une mission du mode Projet lancée dans la conversation d'un assistant. */
export function assistantBuildBrief(a: Assistant): string {
  const parts = [`[Assistant] Cette mission est menée pour le compte de l'assistant personnel « ${a.name} ». Respecte son rôle et tiens son carnet pour vrai.`];
  if (a.role.trim()) parts.push(`Son rôle :\n${a.role.trim()}`);
  if (a.notes.trim()) parts.push(`Son carnet (notes écrites par l'utilisateur) :\n${a.notes.trim()}`);
  return parts.join("\n\n");
}
