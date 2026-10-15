// Adapté de Hermes Desktop (Nous Research), apps/desktop/electron/window-state.ts @ d923a5eb, licence MIT — voir THIRD_PARTY_NOTICES.md.
//
// Taille, position et plein écran de la fenêtre, d'un lancement à l'autre.
// Pur : rejette un fichier abîmé et une position hors des écrans branchés
// (écran débranché depuis) ; main.ts lit et écrit le fichier.

export const MIN_WIDTH = 900;
export const MIN_HEIGHT = 600;
const DEFAULT = { width: 1360, height: 880 };
// Hauteur de la bande du haut qui doit rester sur un écran pour garder la position : la barre de titre reste attrapable.
const MIN_VISIBLE = 48;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized: boolean;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function sanitizeWindowState(raw: unknown): WindowState | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || !finite(r.width) || !finite(r.height)) return null;
  const state: WindowState = {
    width: Math.max(MIN_WIDTH, Math.round(r.width)),
    height: Math.max(MIN_HEIGHT, Math.round(r.height)),
    isMaximized: r.isMaximized === true,
  };
  if (finite(r.x) && finite(r.y)) {
    state.x = Math.round(r.x);
    state.y = Math.round(r.y);
  }
  return state;
}

/** Le haut de la fenêtre (feux macOS, zone de déplacement) tombe entièrement dans l'écran, sur au moins 48 px de large. */
function titleBarOn(b: Rect, a: Rect): boolean {
  const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x);
  return w >= MIN_VISIBLE && b.y >= a.y && b.y + MIN_VISIBLE <= a.y + a.height;
}

/** Options de BrowserWindow : l'état gardé, borné aux écrans ; position oubliée si elle ne tombe sur aucun. */
export function windowOptions(state: WindowState | null, workAreas: Rect[]): { width: number; height: number; x?: number; y?: number } {
  const s = state ?? { ...DEFAULT, isMaximized: false };
  const maxW = Math.max(0, ...workAreas.map((a) => a.width));
  const maxH = Math.max(0, ...workAreas.map((a) => a.height));
  const width = maxW ? Math.min(s.width, maxW) : s.width;
  const height = maxH ? Math.min(s.height, maxH) : s.height;
  if (s.x === undefined || s.y === undefined) return { width, height };
  const bounds = { x: s.x, y: s.y, width, height };
  return workAreas.some((a) => titleBarOn(bounds, a)) ? bounds : { width, height };
}
