// CockpitShell — squelette de la refonte UI V3 (étape 1).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// Périmètre étape 1 :
//   - Pose la classe `.boby-root` (+ `.dark` conditionnel selon `theme` store)
//   - Header sticky 56px (placeholder, CockpitHeader vient en étape 2)
//   - Grid responsive : sidebar conv `lg:flex` + main + side panel system `md:flex`
//   - Composer fixed bottom (placeholder, vient en étape 7)
//   - Bottom tabbar mobile `md:hidden fixed bottom-0` (placeholder, étape 9)
//   - Drawers gauche (conv) + droite (system) pilotés par
//     `convDrawerOpen` / `systemDrawerOpen` du store (placeholders structurels)
//
// Étapes suivantes vont remplir les placeholders :
//   2. CockpitHeader, 3. ConversationsList, 4. SystemPanel, 5. ModeGrid,
//   6. AgentGrid, 7. CockpitComposer, 8. SlashMenu, 9. MobileTabbar + Drawers.

import type React from "react";
import { useState } from "react";
import { Folder, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useUIStore } from "../../store/uiStore.ts";
import { AgentGrid, agents } from "./AgentGrid.tsx";
import { CockpitComposer } from "./CockpitComposer.tsx";
import { CockpitHeader } from "./CockpitHeader.tsx";
import { ConversationsList } from "./ConversationsList.tsx";
import { MobileTabbar } from "./MobileTabbar.tsx";
import { ModeGrid, type Mode } from "./ModeGrid.tsx";
import { SystemPanel } from "./SystemPanel.tsx";

const ease: [number, number, number, number] = [0.32, 0.72, 0, 1];

export function CockpitShell(): React.ReactElement {
  const theme = useUIStore((s) => s.theme);
  const convDrawerOpen = useUIStore((s) => s.convDrawerOpen);
  const systemDrawerOpen = useUIStore((s) => s.systemDrawerOpen);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);
  const setMobileTab = useUIStore((s) => s.setMobileTab);

  const closeConvDrawer = (): void => {
    setConvDrawerOpen(false);
    setMobileTab("cockpit");
  };
  const closeSystemDrawer = (): void => {
    setSystemDrawerOpen(false);
    setMobileTab("cockpit");
  };

  // Sélection locale des agents (TODO: store applicatif en phase wiring).
  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(
    () => new Set(["Claude", "Codex", "Gemini"]),
  );
  const toggleAgent = (id: string): void => {
    setSelectedAgents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // State composer + mode courant (TODO: store applicatif en phase wiring).
  const [composerValue, setComposerValue] = useState<string>("");
  const [composerModel] = useState<string>("Claude");
  const [currentMode, setCurrentMode] = useState<Mode>("Direct");

  return (
    <div className={`boby-root mounted ${theme === "dark" ? "dark" : ""}`}>
      {/* ─── Header sticky 56px (étape 2) ──────────────────────────── */}
      <CockpitHeader />

      <div className="flex">
        {/* ─── Sidebar gauche (conv) — desktop lg+ ─────────────────── */}
        <aside
          className="hidden lg:flex w-[260px] shrink-0 border-r flex-col"
          style={{
            borderColor: "var(--border)",
            height: "calc(100dvh - 56px)",
            position: "sticky",
            top: 56,
          }}
        >
          <ConversationsList />
        </aside>

        {/* ─── Main ────────────────────────────────────────────────── */}
        <main className="flex-1 min-w-0 pb-[calc(env(safe-area-inset-bottom)+260px)] md:pb-[240px]">
          <div className="max-w-5xl mx-auto px-4 md:px-12 py-5 md:py-8">
            {/* Contexte projet */}
            <div
              className="flex items-center justify-between gap-3 pb-4 mb-6 md:mb-9 border-b stagger d1"
              style={{ borderColor: "var(--border)" }}
            >
              <div
                className="flex items-center gap-2 min-w-0 text-[13px]"
                style={{ color: "var(--fg-muted)" }}
              >
                <Folder className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} />
                <span className="truncate">
                  Contexte projet : <em className="italic">aucun</em>
                </span>
              </div>
              <button
                type="button"
                className="shrink-0 text-[12px] md:text-[13px] px-3 h-8 rounded-md border ring-primary lift"
                style={{ borderColor: "var(--border)", color: "var(--fg)" }}
              >
                définir
              </button>
            </div>

            {/* Hero */}
            <div className="mb-6 md:mb-8 stagger d2">
              <h1
                className="serif text-[34px] md:text-[44px] lg:text-5xl font-medium leading-[1.04] tracking-[-0.02em]"
                style={{ color: "var(--fg)" }}
              >
                boby
                <span
                  style={{ color: "var(--fg-subtle)" }}
                  className="italic font-normal"
                >
                  .
                </span>
              </h1>
              <p
                className="serif italic text-base md:text-2xl mt-1.5 md:mt-3"
                style={{ color: "var(--fg-muted)" }}
              >
                command center
              </p>
              <p
                className="mt-4 md:mt-6 text-[14px] md:text-[17px] leading-[1.55] max-w-xl"
                style={{ color: "var(--fg-muted)" }}
              >
                Pilote tes agents depuis un seul cockpit. Active des participants,
                choisis un mode, lance le débat.
              </p>
            </div>

            {/* Mode grid */}
            <div className="mb-6 md:mb-9">
              <ModeGrid currentMode={currentMode} onModeChange={setCurrentMode} />
            </div>

            {/* Agent grid */}
            <AgentGrid selected={selectedAgents} onToggle={toggleAgent} />
          </div>
        </main>

        {/* ─── Side panel droit (system) — desktop md+ ─────────────── */}
        <aside
          className="hidden md:flex w-[280px] xl:w-[320px] shrink-0 border-l flex-col"
          style={{
            borderColor: "var(--border)",
            height: "calc(100dvh - 56px)",
            position: "sticky",
            top: 56,
          }}
        >
          <SystemPanel />
        </aside>
      </div>

      {/* ─── Composer fixed bottom (étape 7) ──────────────────────── */}
      <CockpitComposer
        selected={selectedAgents}
        onToggleAgent={toggleAgent}
        composer={composerValue}
        onComposerChange={setComposerValue}
        composerModel={composerModel}
        currentMode={currentMode}
        agents={agents}
      />

      {/* ─── Bottom tabbar mobile (étape 9) ───────────────────────── */}
      <MobileTabbar />

      {/* ─── Drawer gauche (conv) — Motion + AnimatePresence ──────── */}
      <AnimatePresence>
        {convDrawerOpen && (
          <div className="lg:hidden fixed inset-0 z-40">
            <motion.div
              className="absolute inset-0"
              style={{ background: "rgba(0,0,0,0.42)" }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.28, ease }}
              onClick={closeConvDrawer}
            />
            <motion.aside
              className="absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] flex flex-col"
              style={{ background: "var(--bg)" }}
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ duration: 0.28, ease }}
            >
              <div
                className="flex items-center justify-between px-4 h-12 border-b"
                style={{ borderColor: "var(--border)" }}
              >
                <span
                  className="serif text-base font-semibold"
                  style={{ color: "var(--fg)" }}
                >
                  Conversations
                </span>
                <button
                  type="button"
                  onClick={closeConvDrawer}
                  className="p-2 rounded ring-primary lift"
                  style={{ color: "var(--fg-muted)" }}
                  aria-label="Fermer"
                >
                  <X className="w-5 h-5" strokeWidth={1.8} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto">
                <ConversationsList
                  currentMode={currentMode}
                  onModeChange={setCurrentMode}
                />
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* ─── Drawer droit (system) — Motion + AnimatePresence ─────── */}
      <AnimatePresence>
        {systemDrawerOpen && (
          <div className="md:hidden fixed inset-0 z-40">
            <motion.div
              className="absolute inset-0"
              style={{ background: "rgba(0,0,0,0.42)" }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.28, ease }}
              onClick={closeSystemDrawer}
            />
            <motion.aside
              className="absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] flex flex-col"
              style={{ background: "var(--bg)" }}
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.28, ease }}
            >
              <div
                className="flex items-center justify-between px-4 h-12 border-b"
                style={{ borderColor: "var(--border)" }}
              >
                <span
                  className="serif text-base font-semibold"
                  style={{ color: "var(--fg)" }}
                >
                  System
                </span>
                <button
                  type="button"
                  onClick={closeSystemDrawer}
                  className="p-2 rounded ring-primary lift"
                  style={{ color: "var(--fg-muted)" }}
                  aria-label="Fermer"
                >
                  <X className="w-5 h-5" strokeWidth={1.8} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto">
                <SystemPanel />
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
