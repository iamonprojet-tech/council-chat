import type { SearchHit } from "../../server/message_search.ts";

/** Refuse les réponses incomplètes ; le rendu reste du texte React. */
export function messageSearchHits(value: unknown): SearchHit[] {
  if (!value || typeof value !== "object" || !("results" in value) || !Array.isArray(value.results)) throw new Error("Recherche des messages indisponible");
  return value.results.slice(0, 8).map((hit: SearchHit) => {
    if (!hit || typeof hit.conversationId !== "string" || typeof hit.messageId !== "string" || typeof hit.conversationTitle !== "string" ||
      !Array.isArray(hit.excerpt) || !hit.excerpt.every(s => s && typeof s.text === "string" && typeof s.match === "boolean")) throw new Error("Recherche des messages indisponible");
    return hit;
  });
}
