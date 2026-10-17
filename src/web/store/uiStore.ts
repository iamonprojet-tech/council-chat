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
  /** « Ajouter une IA » (Réglages) : ouvert depuis Réglages ou depuis le sélecteur d'IA du composer. */
  addAiOpen: boolean;
  setAddAiOpen: (open: boolean) => void;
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
  /** Devise d'affichage choisie (code ISO) ; null : devise du fournisseur, sans conversion. Persistée serveur, par utilisateur. */
  currency: string | null;
  setCurrency: (code: string | null) => void;
  /** Applique les préférences persistées côté serveur (P1 #23). */
  hydrateUiPrefs: (prefs: { showThinking?: boolean; shareThinking?: boolean; currency?: string | null }) => void;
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
  addAiOpen: false,
  setAddAiOpen: (addAiOpen) => set({ addAiOpen }),
  setSlashOpen: (open) => set({ slashOpen: open }),
  toggleSlash: () => set((s) => ({ slashOpen: !s.slashOpen })),

  // V3 — thème
  theme: (() => { try { return localStorage.getItem("boby.claudeTheme") === "dark" ? "dark" : "light"; } catch { return "light"; } })(),
  setTheme: (theme) => set({ theme }),
  toggleTheme: () => set((s) => ({ theme: s.theme === "light" ? "dark" : "light" })),

  // V3 — mobile tab
  mobileTab: "cockpit",
  setMobileTab: (mobileTab) => set({ mobileTab }),

  // PR-UX-V2 — préférences thinking.
  //
  // Elles ne vivaient QUE dans localStorage, alors que « Vérifier après chaque
  // exécution » est persisté serveur : deux réglages voisins se comportaient
  // différemment d'un appareil à l'autre (audit ticket unique 2026-08-10,
  // P1 #23). Elles sont désormais poussées sur /api/settings/ui-prefs, le
  // localStorage ne servant plus que d'affichage immédiat avant l'hydratation.
  showThinking: readLocalPref("boby.showThinking"),
  setShowThinking: (on) => {
    writeLocalPref("boby.showThinking", on);
    void pushUiPref({ showThinking: on });
    set({ showThinking: on });
  },
  shareThinking: readLocalPref("boby.shareThinking"),
  setShareThinking: (on) => {
    writeLocalPref("boby.shareThinking", on);
    void pushUiPref({ shareThinking: on });
    set({ shareThinking: on });
  },
  currency: null,
  setCurrency: (currency) => {
    void pushUiPref({ currency });
    set({ currency });
  },
  /** Applique les préférences reçues du serveur (hydratation au boot). */
  hydrateUiPrefs: (prefs) =>
    set((s) => ({
      showThinking: prefs.showThinking ?? s.showThinking,
      shareThinking: prefs.shareThinking ?? s.shareThinking,
      currency: prefs.currency === undefined ? s.currency : prefs.currency,
    })),
}));

/** Lecture tolérante d'une préférence locale (défaut : activée). */
function readLocalPref(key: string): boolean {
  try {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

function writeLocalPref(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* quota / navigation privée : la persistance serveur prend le relais */
  }
}

/** Pousse la préférence côté serveur. Best-effort : ne casse jamais l'UI. */
async function pushUiPref(patch: { showThinking?: boolean; shareThinking?: boolean; currency?: string | null }): Promise<void> {
  try {
    await fetch("/api/settings/ui-prefs", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
  } catch {
    /* hors-ligne : le localStorage a déjà pris la valeur */
  }
}
