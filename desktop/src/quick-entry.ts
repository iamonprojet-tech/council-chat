// Adapté de Hermes Desktop (Nous Research), apps/desktop/electron/quick-entry.ts @ d923a5eb, licence MIT — voir THIRD_PARTY_NOTICES.md.
//
// « Nouvelle demande » de partout : un raccourci global ouvre une petite
// fenêtre de saisie ; le texte part dans la fenêtre boby, par le même envoi que
// le composer. Ici la partie testable sans Electron : l'enregistrement du
// raccourci (un raccourci déjà pris par une autre app est signalé, jamais
// avalé) et la place de la fenêtre.

// ⌥Espace : choix par défaut demandé ; une question reste ouverte pour Bibi (conflit possible avec d'autres apps).
export const QUICK_ENTRY_SHORTCUT = "Alt+Space";
export const QUICK_ENTRY_WIDTH = 640;
export const QUICK_ENTRY_HEIGHT = 64;
const TOP_FRACTION = 0.22;

export interface GlobalShortcutLike {
  isRegistered(accelerator: string): boolean;
  register(accelerator: string, callback: () => void): boolean;
}

/** Vrai si le raccourci est à nous ; faux s'il est déjà pris (par boby ou une autre app). */
export function registerQuickEntry(gs: GlobalShortcutLike, accelerator: string, onTrigger: () => void): boolean {
  try {
    return !gs.isRegistered(accelerator) && gs.register(accelerator, onTrigger);
  } catch {
    return false;
  }
}

/** Centrée horizontalement, un peu sous le haut de l'écran actif (façon Spotlight), toujours dedans. */
export function quickEntryBounds(workArea: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const width = Math.min(QUICK_ENTRY_WIDTH, workArea.width);
  const height = Math.min(QUICK_ENTRY_HEIGHT, workArea.height);
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(Math.min(workArea.y + workArea.height * TOP_FRACTION, workArea.y + workArea.height - height));
  return { x, y, width, height };
}

/** Texte envoyé : sans blancs autour ; vide ou démesuré (plus qu'une demande) = rien à envoyer. */
export function quickEntryText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  return t && t.length <= 20_000 ? t : null;
}
