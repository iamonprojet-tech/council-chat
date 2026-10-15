// Adapté de Hermes Desktop (Nous Research), apps/desktop/electron/quick-entry.ts @ d923a5eb, licence MIT — voir THIRD_PARTY_NOTICES.md.
//
// « Nouvelle demande » de partout : un raccourci global ouvre une petite
// fenêtre de saisie ; le texte part dans la fenêtre boby, par le même envoi que
// le composer. Ici la partie testable sans Electron : l'enregistrement du
// raccourci (un raccourci déjà pris par une autre app est signalé, jamais
// avalé) et la place de la fenêtre.

// ⌃⌥Espace par défaut (décision de Bibi) : ⌥Espace tape une espace insécable sur les claviers
// français, le détourner casserait la saisie partout. Modifiable dans Réglages.
export const QUICK_ENTRY_SHORTCUT = "Control+Alt+Space";
export const QUICK_ENTRY_WIDTH = 680;
export const QUICK_ENTRY_HEIGHT = 108;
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

/** Texte envoyé : sans blancs autour ; vide ou au-delà de la limite du serveur (MAX_TEXT) = rien à envoyer. */
export function quickEntryText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  return t && t.length <= 16_000 ? t : null;
}

const MODIFIERS = [["Control", "⌃"], ["Alt", "⌥"], ["Shift", "⇧"], ["Command", "⌘"]] as const;
const KEY_LABELS: Record<string, string> = { Space: "Espace", Up: "↑", Down: "↓", Left: "←", Right: "→" };
const KEY = /^([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Up|Down|Left|Right)$/;

/**
 * Raccourci global tapé dans Réglages → accélérateur Electron, ou `null` s'il n'est pas
 * utilisable : au moins ⌃, ⌥ ou ⌘ (Maj seule taperait une majuscule partout). Lettre ou chiffre
 * selon la disposition du clavier (`layoutKey`, lu par la page dans `navigator.keyboard`) :
 * l'accélérateur d'Electron désigne le caractère, pas la touche physique (AZERTY : A, pas Q).
 */
export function acceleratorFromKey(e: { code: string; layoutKey?: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  const layout = typeof e.layoutKey === "string" && /^[a-z0-9]$/i.test(e.layoutKey) ? e.layoutKey.toUpperCase() : null;
  const key = layout ? layout
    : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3)
    : /^Digit[0-9]$/.test(e.code) ? e.code.slice(5)
    : e.code.startsWith("Arrow") ? e.code.slice(5)
    : e.code;
  if (!KEY.test(key) || !(e.ctrlKey || e.altKey || e.metaKey)) return null;
  const mods = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Command"].filter(Boolean);
  return [...mods, key].join("+");
}

/** Accélérateur valide et dans l'ordre canonique (contrôle à la frontière IPC). */
export function isAccelerator(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const parts = raw.split("+");
  const key = parts.pop() ?? "";
  const order = MODIFIERS.map(([m]) => m as string);
  const idx = parts.map((m) => order.indexOf(m));
  return KEY.test(key) && parts.some((m) => m !== "Shift") && idx.every((i, n) => i >= 0 && (n === 0 || i > idx[n - 1]));
}

/** « Control+Alt+Space » → « ⌃⌥Espace », comme dans les menus du Mac. */
export function shortcutLabel(accelerator: string): string {
  const parts = accelerator.split("+");
  const key = parts.pop() ?? "";
  return MODIFIERS.filter(([m]) => parts.includes(m)).map(([, s]) => s).join("") + (KEY_LABELS[key] ?? key);
}

export interface AppSettings {
  shortcut: string;
  notifications: boolean;
}

/** Réglages relus du disque : toute valeur douteuse retombe sur le défaut. */
export function parseSettings(raw: unknown): AppSettings {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    shortcut: isAccelerator(r.shortcut) ? r.shortcut : QUICK_ENTRY_SHORTCUT,
    notifications: r.notifications !== false,
  };
}

/** Réponse de la page boby à `boby:demande` : conversation créée, demande partie, gardée ou refusée par le serveur ; `null` sinon. */
export function askReply(raw: unknown): { conversationId: string; sent: boolean; rejected: boolean } | null {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  return r && typeof r.conversationId === "string" && r.conversationId && typeof r.sent === "boolean"
    ? { conversationId: r.conversationId, sent: r.sent, rejected: r.rejected === true }
    : null;
}

/** Corps de GET /api/conversations/:id : la demande y est enregistrée comme message de Bibi (reçue par boby). */
export function requestReceived(body: unknown, text: string): boolean {
  const messages = body && typeof body === "object" ? (body as { messages?: unknown }).messages : null;
  return Array.isArray(messages) && messages.some((m) => m && typeof m === "object" && (m as { role?: unknown }).role === "user" && (m as { content?: unknown }).content === text);
}
