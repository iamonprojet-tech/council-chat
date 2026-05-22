// Store Zustand pour le state UI pur (drawer, panneau droit, palette, focus).
// Extrait d'App.tsx — première étape du refacto S3 Step 1 (cf
// docs/UI_REDESIGN_v1.md). Garder ce store SANS logique métier ni effects :
// juste de l'état d'affichage et des toggles.

import { create } from "zustand";

export type DrawerKind = "settings" | null;

interface UIState {
  drawer: DrawerKind;
  rightPanelOpen: boolean;
  isCommandPaletteOpen: boolean;
  focusMode: boolean;

  setDrawer: (drawer: DrawerKind) => void;
  toggleDrawer: (drawer: Exclude<DrawerKind, null>) => void;

  setRightPanelOpen: (open: boolean) => void;
  toggleRightPanel: () => void;

  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;

  setFocusMode: (mode: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  drawer: null,
  rightPanelOpen: true,
  isCommandPaletteOpen: false,
  focusMode: false,

  setDrawer: (drawer) => set({ drawer }),
  toggleDrawer: (kind) =>
    set((s) => ({ drawer: s.drawer === kind ? null : kind })),

  setRightPanelOpen: (open) => set({ rightPanelOpen: open }),
  toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),

  setCommandPaletteOpen: (open) => set({ isCommandPaletteOpen: open }),
  toggleCommandPalette: () =>
    set((s) => ({ isCommandPaletteOpen: !s.isCommandPaletteOpen })),

  setFocusMode: (mode) => set({ focusMode: mode }),
}));
