// Store Zustand pour le state UI pur (drawer, panneau droit, palette, focus,
// + extensions V3 : drawers gauche/droite mobile, slash menu, thème, mobile tab).
//
// Extrait d'App.tsx — première étape du refacto S3 Step 1 (cf
// docs/UI_REDESIGN_v1.md). Garder ce store SANS logique métier ni effects :
// juste de l'état d'affichage et des toggles.
//
// Étape 1 V3 (cf docs/boby_claude_theme_v3.jsx) : extension pour piloter
// les drawers conv (gauche) + system (droite), le slash menu du composer,
// le thème light/dark et la tab active du mobile tabbar.

import { create } from "zustand";

export type DrawerKind = "settings" | null;
export type Theme = "light" | "dark";
export type MobileTab = "conversations" | "cockpit" | "activity" | "settings";

interface UIState {
  // Existant (legacy + palette)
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

  // V3 — drawers mobiles
  convDrawerOpen: boolean;
  setConvDrawerOpen: (open: boolean) => void;
  toggleConvDrawer: () => void;

  systemDrawerOpen: boolean;
  setSystemDrawerOpen: (open: boolean) => void;
  toggleSystemDrawer: () => void;

  // V3 — slash menu du composer
  slashOpen: boolean;
  setSlashOpen: (open: boolean) => void;
  toggleSlash: () => void;

  // V3 — thème light/dark
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;

  // V3 — bottom tabbar mobile
  mobileTab: MobileTab;
  setMobileTab: (tab: MobileTab) => void;

  // PR-UX-V2 — Affichage des thinking tokens (Settings global) + sharing inter-IA.
  showThinking: boolean;
  setShowThinking: (on: boolean) => void;
  shareThinking: boolean;
  setShareThinking: (on: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  // Existant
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

  // V3 — drawers mobiles
  convDrawerOpen: false,
  setConvDrawerOpen: (open) => set({ convDrawerOpen: open }),
  toggleConvDrawer: () => set((s) => ({ convDrawerOpen: !s.convDrawerOpen })),

  systemDrawerOpen: false,
  setSystemDrawerOpen: (open) => set({ systemDrawerOpen: open }),
  toggleSystemDrawer: () =>
    set((s) => ({ systemDrawerOpen: !s.systemDrawerOpen })),

  // V3 — slash menu
  slashOpen: false,
  setSlashOpen: (open) => set({ slashOpen: open }),
  toggleSlash: () => set((s) => ({ slashOpen: !s.slashOpen })),

  // V3 — thème
  theme: "light",
  setTheme: (theme) => set({ theme }),
  toggleTheme: () => set((s) => ({ theme: s.theme === "light" ? "dark" : "light" })),

  // V3 — mobile tab
  mobileTab: "cockpit",
  setMobileTab: (mobileTab) => set({ mobileTab }),

  // PR-UX-V2 — préférences thinking (persistées via localStorage côté App.tsx)
  showThinking: (() => {
    try {
      const v = typeof localStorage !== "undefined" ? localStorage.getItem("boby.showThinking") : null;
      return v === null ? true : v === "1";
    } catch { return true; }
  })(),
  setShowThinking: (on) => {
    try { localStorage.setItem("boby.showThinking", on ? "1" : "0"); } catch { /* quota */ }
    set({ showThinking: on });
  },
  shareThinking: (() => {
    try {
      const v = typeof localStorage !== "undefined" ? localStorage.getItem("boby.shareThinking") : null;
      return v === null ? true : v === "1";
    } catch { return true; }
  })(),
  setShareThinking: (on) => {
    try { localStorage.setItem("boby.shareThinking", on ? "1" : "0"); } catch { /* quota */ }
    set({ shareThinking: on });
  },
}));
