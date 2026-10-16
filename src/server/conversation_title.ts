// Dérivation du titre d'une conversation à partir du premier message utilisateur.
//
// Avant (audit UI 2026-08-10, P1 #10), le titre était figé à la création :
// `Conseil HH:MM — <nom du projet>`. Quand le projet courant portait lui-même
// un nom verbeux, TOUTES les conversations se ressemblaient dans la sidebar
// (« Conseil 13:04 — Engine — Crée à la racine un fichier NOTES.md… ») et le
// titre ne disait jamais de quoi la conversation parlait.

const MAX_LEN = 60;

/**
 * Titre lisible tiré du texte d'un message. Fonction PURE : aucune I/O, donc
 * testable et réutilisable par tous les points d'entrée (WebSocket, Telegram).
 *
 * Renvoie null quand le texte ne donne rien d'exploitable — l'appelant garde
 * alors le titre existant plutôt que d'afficher une chaîne vide.
 */
export function deriveConversationTitle(text: string): string | null {
  if (typeof text !== "string") return null;

  // Une commande slash décrit l'outil, pas le sujet : on titre sur l'argument.
  const withoutCommand = text.trim().replace(/^\/[a-z-]+\s*/i, "");

  // Première ligne non vide : le reste est du contexte collé, pas un titre.
  const firstLine = withoutCommand
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;

  // Retire le balisage le plus courant (titres markdown, puces, guillemets)
  // sans réécrire le texte : on veut le sujet, pas une reformulation.
  const cleaned = firstLine
    .replace(/^[#>\-*\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;

  if (cleaned.length <= MAX_LEN) return cleaned;

  // Coupe au dernier mot entier pour ne pas trancher au milieu.
  const cut = cleaned.slice(0, MAX_LEN);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > MAX_LEN / 2 ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

/**
 * Titre d'une variante (« Repartir d'ici », « Relancer », « Corriger ») : il
 * la distingue de l'original, et le premier message d'une variante vide (la
 * toute première demande relancée) ne le remplace pas.
 */
export const VARIANT_SUFFIX = " — variante";
export const variantTitle = (title: string): string => `${title}${VARIANT_SUFFIX}`;
