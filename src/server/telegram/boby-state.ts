// Snapshot de l'état boby pour injection en contexte chat.
//
// En mode conversationnel (cf conversational.ts), claude n'a aucune
// visibilité sur les jobs réels. Si Bibi demande "où en est le job d'avant ?",
// claude voit juste le marker "[J'ai créé un job pour : ...]" dans
// l'historique — sans savoir si le job a abouti, est en attente, ou a
// échoué.
//
// Ce module construit un snapshot textuel court à injecter dans le
// prompt système. Best-effort : si la DB pète, on retourne chaîne vide
// (claude continuera sans contexte plutôt que de crash).

import { listJobEvents, listRecentJobs } from "../jobs/store.ts";

const DEFAULT_JOBS_LIMIT = 5;
const INTENT_SUMMARY_LEN = 80;

export interface BobyStateOptions {
  /** Nombre max de jobs à inclure (défaut 5). */
  jobsLimit?: number;
}

/**
 * Construit un bloc texte avec les derniers jobs (id, état, intent
 * résumé, PR URL si DONE). À injecter dans le prompt système entre
 * l'historique chat et le message courant.
 *
 * Retourne chaîne vide en cas d'erreur DB (pas de crash propagé).
 */
export function buildBobyStateSnapshot(opts: BobyStateOptions = {}): string {
  const limit = opts.jobsLimit ?? DEFAULT_JOBS_LIMIT;
  try {
    const jobs = listRecentJobs(limit);
    if (jobs.length === 0) {
      return "État boby : aucun job enregistré.\n";
    }
    const lines: string[] = ["État boby (jobs récents) :"];
    for (const job of jobs) {
      const shortId = job.id.slice(0, 8);
      const intentSummary = summarizeIntent(job.intent);
      const time = job.createdAt.slice(11, 16); // HH:MM
      let line = `- [${shortId}] ${job.currentState} (${time}) — ${intentSummary}`;
      if (job.currentState === "DONE") {
        const url = findPrUrlFromEvents(job.id);
        if (url) line += ` — ${url}`;
      }
      lines.push(line);
    }
    lines.push("");
    return lines.join("\n");
  } catch {
    return "";
  }
}

// --- Helpers --------------------------------------------------------------

function summarizeIntent(intent: unknown): string {
  let s: string;
  if (typeof intent === "string") {
    s = intent;
  } else if (intent && typeof intent === "object") {
    const obj = intent as Record<string, unknown>;
    if (typeof obj.intent === "string") s = obj.intent;
    else if (typeof obj.prompt === "string") s = obj.prompt;
    else if (typeof obj.text === "string") s = obj.text;
    else s = JSON.stringify(intent);
  } else {
    s = String(intent);
  }
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= INTENT_SUMMARY_LEN) return s;
  return s.slice(0, INTENT_SUMMARY_LEN - 3) + "...";
}

/**
 * Identique à handlers.findPrUrlFromEvents mais privé à ce module pour
 * éviter une dépendance handlers → boby-state (cycle potentiel).
 */
function findPrUrlFromEvents(jobId: string): string | null {
  try {
    const events = listJobEvents(jobId);
    for (let i = events.length - 1; i >= 0; i--) {
      const payload = events[i]?.payload as Record<string, unknown> | null;
      const url = payload?.pr_url;
      if (typeof url === "string" && url.startsWith("http")) return url;
    }
  } catch {
    /* best-effort */
  }
  return null;
}
