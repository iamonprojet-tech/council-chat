// Aplatissement d'une AskRequest en un prompt texte unique (connecteurs CLI)
// ou en messages rôlés (connecteur HTTP type Ollama).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AskRequest } from "./types.ts";

// Constitution boby — chargée une fois au démarrage, préfixée à chaque
// prompt envoyé à n'importe quel connecteur. Bibi peut éditer le fichier
// à la racine du repo ; les modifs ne sont prises en compte qu'au redémarrage
// du backend (relance simple : launchctl unload/load le LaunchAgent).
let cachedConstitution: string | null = null;
function loadConstitution(): string {
  if (cachedConstitution !== null) return cachedConstitution;
  const candidates = [
    resolve(process.cwd(), "constitution.md"),
    resolve(process.cwd(), "docs/constitution.default.md"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        cachedConstitution = readFileSync(p, "utf8").trim();
        return cachedConstitution;
      } catch {
        /* fichier illisible : passe au suivant */
      }
    }
  }
  cachedConstitution = "";
  return cachedConstitution;
}

export function flattenPrompt(req: AskRequest): string {
  const parts: string[] = [];
  const constitution = loadConstitution();
  if (constitution) parts.push(`[Constitution boby]\n${constitution}`);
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
  const constitution = loadConstitution();
  // FIX bug vLLM Qwen3.6: refuse 2 system messages consécutifs.
  // On merge constitution + req.system en 1 seul message system.
  const systemParts: string[] = [];
  if (constitution) systemParts.push(`[Constitution boby]\n${constitution}`);
  if (req.system) systemParts.push(req.system);
  if (systemParts.length > 0) {
    msgs.push({ role: "system", content: systemParts.join("\n\n") });
  }
  for (const t of req.history) {
    msgs.push({
      role: t.role === "assistant" ? "assistant" : "user",
      content: t.role === "user" ? t.content : `${t.name}: ${t.content}`,
    });
  }
  msgs.push({ role: "user", content: req.prompt });
  return msgs;
}
