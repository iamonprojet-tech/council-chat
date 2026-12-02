// Limite de longueur d'une demande : la même valeur que le serveur, dite AVANT l'envoi.
import { MAX_MESSAGE_CHARS } from "../../server/limits.ts";

/** Le texte tel qu'il partirait (les commandes « / » ne partent pas au conseil, elles n'ont pas de limite). */
export function isOverMessageLimit(text: string): boolean {
  const t = text.trim();
  return !t.startsWith("/") && t.length > MAX_MESSAGE_CHARS;
}

export function messageLimitNote(text: string): string {
  const fr = (n: number): string => n.toLocaleString("fr-FR");
  return `Cette demande fait ${fr(text.trim().length)} caractères : la limite est de ${fr(MAX_MESSAGE_CHARS)}. Raccourcissez-la ou envoyez-la en plusieurs messages. Votre texte reste ici.`;
}
