// Aplatissement d'une AskRequest en un prompt texte unique (connecteurs CLI)
// ou en messages rôlés (connecteur HTTP type Ollama).
import type { AskRequest } from "./types.ts";

export function flattenPrompt(req: AskRequest): string {
  const parts: string[] = [];
  if (req.system) parts.push(`[Consigne]\n${req.system}`);
  if (req.history.length > 0) {
    const ctx = req.history.map((t) => `${t.name}: ${t.content}`).join("\n\n");
    parts.push(`[Contexte de la conversation]\n${ctx}`);
  }
  parts.push(`[Message à traiter]\n${req.prompt}`);
  parts.push("[Instruction] Réponds directement, en français, de façon concise et utile.");
  return parts.join("\n\n");
}

export interface RoleMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export function toRoleMessages(req: AskRequest): RoleMessage[] {
  const msgs: RoleMessage[] = [];
  if (req.system) msgs.push({ role: "system", content: req.system });
  for (const t of req.history) {
    msgs.push({
      role: t.role === "assistant" ? "assistant" : "user",
      content: t.role === "user" ? t.content : `${t.name}: ${t.content}`,
    });
  }
  msgs.push({ role: "user", content: req.prompt });
  return msgs;
}
