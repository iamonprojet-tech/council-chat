// « Ajouter une IA » : liste des IA prises en charge, avec la façon de connecter chacune,
// et enregistrement d'une clé API collée (chiffrée dans le coffre, jamais renvoyée).
// L'état réel (répond / ne répond pas) vient de la sonde existante, pas d'ici.
import type { FastifyInstance } from "fastify";
import { forgetInferenceHealth, getConnector } from "./connectors/registry.ts";
import { isPlausibleApiKey, removeApiKey, saveApiKey, storedApiKey } from "./connectors/stored_keys.ts";

export interface IaEntry {
  /** Identifiant du connecteur. */
  id: string;
  /** « login » : commande à lancer sur le serveur ; « key » : clé API collée ; « none » : rien à faire. */
  method: "login" | "key" | "none";
  loginCommand?: string;
  /** Installation du CLI quand il n'est pas livré avec boby (vérifiée le 16 octobre 2026). */
  installCommand?: string;
  /** Variables d'environnement du serveur qui portent déjà la clé. */
  keyEnv?: string[];
  /** Précision affichée sous la commande. */
  note?: string;
}

export const IA_ENTRIES: IaEntry[] = [
  { id: "claude", method: "login", loginCommand: "claude auth login" },
  { id: "codex", method: "login", loginCommand: "codex login", note: "La carte « Codex » plus haut affiche aussi le code de connexion." },
  { id: "gemini", method: "login", loginCommand: "agy", note: "Ouvrez l'adresse affichée, connectez-vous à Google, puis collez le code dans le terminal." },
  { id: "opencode", method: "none", installCommand: "npm install -g opencode-ai@1.18.34", note: "Les modèles gratuits ne demandent aucun compte." },
  { id: "grok_api", method: "login", loginCommand: "grok login --device-code" },
  { id: "kimi", method: "login", loginCommand: "kimi login" },
  { id: "deepseek_api", method: "key", keyEnv: ["DEEPSEEK_API_KEY"] },
  { id: "glm_api", method: "key", keyEnv: ["GLM_API_KEY", "ZAI_API_KEY"] },
];

const keyEntry = (id: string): IaEntry | undefined => IA_ENTRIES.find((e) => e.id === id && e.method === "key");

export function registerIaRoutes(app: FastifyInstance): void {
  app.get("/api/ia/catalog", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return {
      ias: IA_ENTRIES.filter((e) => getConnector(e.id)).map((e) => ({
        ...e,
        keyEnv: undefined,
        // Seulement des booléens : ni la clé ni son empreinte ne sortent du serveur.
        ...(e.method === "key" ? { keyStored: storedApiKey(e.id) !== "", keyOnServer: (e.keyEnv ?? []).some((n) => Boolean(process.env[n])) } : {}),
      })),
    };
  });

  app.post<{ Params: { id: string } }>("/api/ia/:id/key", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!keyEntry(req.params.id)) return reply.code(404).send({ ok: false, error: "Cette IA ne se connecte pas avec une clé." });
    const key = (req.body as { key?: unknown } | null | undefined)?.key;
    if (!isPlausibleApiKey(key)) return reply.code(400).send({ ok: false, error: "Cette clé n'a pas la bonne forme : une seule ligne, sans espace, de 8 à 400 caractères." });
    try {
      saveApiKey(req.params.id, key);
    } catch {
      return reply.code(503).send({ ok: false, error: "La clé n'a pas pu être enregistrée dans le coffre du serveur." });
    }
    forgetInferenceHealth(req.params.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/ia/:id/key", async (req, reply) => {
    if (!keyEntry(req.params.id)) return reply.code(404).send({ ok: false, error: "Cette IA ne se connecte pas avec une clé." });
    const removed = removeApiKey(req.params.id);
    forgetInferenceHealth(req.params.id);
    return { ok: true, removed };
  });
}
