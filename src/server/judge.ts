// Mode débat — consignes de rounds et synthèse finale par le juge.
import type { Message } from "./db.ts";

export const DEBATE_R1_SYSTEM =
  "Débat du conseil, ROUND 1. Réponds à la question de façon indépendante, " +
  "argumentée et concise. Tu ne vois pas encore les réponses des autres.";

export const DEBATE_R2_SYSTEM =
  "Débat du conseil, ROUND 2. Tu vois maintenant les réponses des autres " +
  "participants. Critique-les honnêtement (points forts / points faibles), " +
  "puis défends, nuance ou corrige ta propre position. Reste concis.";

export const JUDGE_SYSTEM =
  "Tu es le JUGE du conseil. Tu ne prends pas parti : tu synthétises. " +
  "À partir du débat, produis une conclusion claire, actionnable et honnête, " +
  "qui distingue ce qui fait consensus, ce qui reste en désaccord, et les " +
  "limites/risques identifiés.";

/** Met en forme l'ensemble des interventions du débat pour le juge.
 * PR-V099 — Inclut désormais les messages en erreur (status:"error" avec
 * connector_error meta) comme "(IA indisponible)" pour que le juge ait
 * une vraie vue du quorum, au lieu de masquer silencieusement les échecs. */
export function buildDebateDigest(messages: Message[]): string {
  const byRound = new Map<number, Message[]>();
  for (const m of messages) {
    // Garder "done" ET "error" (les erreurs sont signalées explicitement
    // au juge pour qu'il ait conscience du quorum dégradé).
    if (m.status !== "done" && m.status !== "error") continue;
    const arr = byRound.get(m.round) ?? [];
    arr.push(m);
    byRound.set(m.round, arr);
  }
  const labels: Record<number, string> = {
    1: "ROUND 1 — réponses indépendantes",
    2: "ROUND 2 — critiques croisées",
  };
  const parts: string[] = [];
  for (const round of [...byRound.keys()].sort()) {
    parts.push(`### ${labels[round] ?? `ROUND ${round}`}`);
    for (const m of byRound.get(round)!) {
      if (m.status === "error") {
        parts.push(`**${m.author_name}** : _(indisponible — connecteur en erreur)_`);
      } else {
        parts.push(`**${m.author_name}** : ${m.content}`);
      }
    }
  }
  return parts.join("\n\n");
}

/** Prompt soumis au connecteur juge pour produire la synthèse (round 3). */
export function judgePrompt(question: string, digest: string): string {
  return (
    `Question initiale soumise au conseil :\n${question}\n\n` +
    `Transcription du débat :\n${digest}\n\n` +
    `Produis la synthèse finale du conseil. Termine par une section ` +
    `« Conclusion exécutable » résumant en 2-5 puces ce qui devrait être fait.`
  );
}
