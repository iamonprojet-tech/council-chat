// P2 OS — Telegram = canal OS : route un TASK classifié vers le MOTEUR multi-IA
// (plan→exécution→revue→livraison) au lieu du vieux pipeline de jobs.
//
// Le moteur streame en WebSocket (cockpit web) ; ici on bufferise et on envoie
// UN rapport de synthèse sur Telegram à la fin (Telegram est async). Le moteur
// est confirm-free (jamais de pause) → exécution autonome, le livrable = un patch
// que Bibi approuve dans l'UI projets.
//
// Gated par engine.telegram.enabled (défaut OFF) : tant qu'OFF, conversational.ts
// garde le pipeline legacy. Lance le moteur en arrière-plan (ne bloque pas le poller).

import type { TelegramClient } from "./client.ts";
import type { Emit } from "../protocol.ts";
import { createConversation, getProject } from "../db.ts";
import { getConnector } from "../connectors/registry.ts";
import type { Connector } from "../connectors/types.ts";
import { runEngine } from "../engine/run_engine.ts";
import { log } from "../logger.ts";

const TG_MAX = 3800;

/** Council gratuit pour le plan/revue (CLI/Max) : chef claude + auditeur codex. */
function freeCouncil(): Connector[] {
  return [getConnector("claude"), getConnector("codex")].filter((c): c is Connector => !!c);
}

/**
 * Exécute le moteur pour un objectif venu de Telegram et rapporte la synthèse.
 * Ne throw jamais (best-effort Telegram). À appeler en fire-and-forget.
 */
export interface EngineBridgeDeps {
  /** Injection test : remplace runEngine. */
  runEngineFn?: typeof runEngine;
}

export async function runEngineFromTelegram(
  goal: string,
  chatId: number,
  client: TelegramClient,
  deps: EngineBridgeDeps = {},
): Promise<void> {
  const runFn = deps.runEngineFn ?? runEngine;
  const conv = createConversation(goal.slice(0, 60) || "tâche", "projet", null);
  let buffer = "";
  const emit: Emit = (e) => {
    if (e.type === "message.chunk.batch") buffer += e.delta;
  };
  try {
    const run = await runFn({ goal, conversationId: conv.id, participants: freeCouncil(), emit });
    const tail = buffer.slice(-1400).trim();
    let patchNote = "";
    if (run.patch_proposal_id) {
      const slug = run.project_id ? getProject(run.project_id)?.slug ?? "?" : "?";
      patchNote =
        `\n\n📦 Patch \`${run.patch_proposal_id.slice(0, 8)}\` (projet \`${slug}\`) prêt — ` +
        `approuve & applique dans l'UI projets (toi seul décides).`;
    }
    const txt = `🏗️ Moteur terminé — statut : ${run.status}.\n\n${tail}${patchNote}`.slice(0, TG_MAX);
    await client.sendMessage({ chat_id: chatId, text: txt });
    log("engine", { scope: "telegram", run_id: run.id, status: run.status, patch: run.patch_proposal_id });
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    try {
      await client.sendMessage({ chat_id: chatId, text: `❌ Moteur : erreur — ${m.slice(0, 300)}` });
    } catch {
      /* Telegram best-effort */
    }
  }
}
