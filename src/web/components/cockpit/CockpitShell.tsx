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
import { Folder } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import { AgentGrid } from "./AgentGrid.tsx";
import { CockpitHeader } from "./CockpitHeader.tsx";
import { ConversationsList } from "./ConversationsList.tsx";
import { ModeGrid } from "./ModeGrid.tsx";
import { SystemPanel } from "./SystemPanel.tsx";

export function CockpitShell(): React.ReactElement {
  const theme = useUIStore((s) => s.theme);
  const convDrawerOpen = useUIStore((s) => s.convDrawerOpen);
  const systemDrawerOpen = useUIStore((s) => s.systemDrawerOpen);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);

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
          <div className="max-w-3xl mx-auto px-4 md:px-10 py-5 md:py-10">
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
            <div className="mb-7 md:mb-12 stagger d2">
              <h1
                className="serif text-[36px] md:text-6xl font-medium leading-[1.04] tracking-[-0.02em]"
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
            <div className="mb-8 md:mb-12">
              <ModeGrid />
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

      {/* ─── Composer fixed bottom (placeholder, étape 7) ─────────── */}
      <div
        className="fixed left-0 right-0 z-20 lg:left-[260px]"
        style={{
          bottom: "calc(env(safe-area-inset-bottom) + 56px)",
          background:
            "linear-gradient(to top, var(--bg) 0%, var(--bg) 70%, transparent 100%)",
          paddingTop: 24,
        }}
      >
        <div className="max-w-3xl mx-auto px-3 md:px-8 pb-3 md:pb-4">
          <div
            className="composer-shell rounded-2xl border flex items-center px-4 h-14"
            style={{
              background: "var(--surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <span
              className="mono text-[10px] uppercase tracking-[0.14em]"
              style={{ color: "var(--fg-subtle)" }}
            >
              CockpitComposer — étape 7
            </span>
          </div>
        </div>
      </div>

      {/* ─── Bottom tabbar mobile (placeholder, étape 9) ──────────── */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t flex"
        style={{
          background: "color-mix(in oklch, var(--bg) 96%, transparent)",
          backdropFilter: "blur(10px)",
          borderColor: "var(--border)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div
          className="flex-1 flex items-center justify-center h-14 mono text-[10px] uppercase tracking-[0.14em]"
          style={{ color: "var(--fg-subtle)" }}
        >
          MobileTabbar — étape 9
        </div>
      </nav>

      {/* ─── Drawer gauche (conv) — placeholder structurel ────────── */}
      <div
        className={`lg:hidden fixed inset-0 z-40 ${
          convDrawerOpen ? "" : "pointer-events-none"
        }`}
      >
        <div
          className={`absolute inset-0 scrim ${convDrawerOpen ? "open" : ""}`}
          onClick={() => setConvDrawerOpen(false)}
        />
        <aside
          className={`absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] drawer-l ${
            convDrawerOpen ? "open" : ""
          } flex flex-col`}
          style={{ background: "var(--bg)" }}
        >
          <div
            className="flex items-center justify-end px-2 h-12 border-b"
            style={{ borderColor: "var(--border)" }}
          >
            <button
              onClick={() => setConvDrawerOpen(false)}
              className="inline-flex items-center justify-center rounded ring-primary lift"
              style={{ minWidth: 44, minHeight: 44, color: "var(--fg-muted)" }}
              aria-label="Fermer"
            >
              ×
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <ConversationsList />
          </div>
        </aside>
      </div>

      {/* ─── Drawer droit (system) — placeholder structurel ──────── */}
      <div
        className={`md:hidden fixed inset-0 z-40 ${
          systemDrawerOpen ? "" : "pointer-events-none"
        }`}
      >
        <div
          className={`absolute inset-0 scrim ${systemDrawerOpen ? "open" : ""}`}
          onClick={() => setSystemDrawerOpen(false)}
        />
        <aside
          className={`absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] drawer-r ${
            systemDrawerOpen ? "open" : ""
          } flex flex-col`}
          style={{ background: "var(--bg)" }}
        >
          <div
            className="flex items-center justify-start px-2 h-12 border-b"
            style={{ borderColor: "var(--border)" }}
          >
            <button
              onClick={() => setSystemDrawerOpen(false)}
              className="inline-flex items-center justify-center rounded ring-primary lift"
              style={{ minWidth: 44, minHeight: 44, color: "var(--fg-muted)" }}
              aria-label="Fermer"
            >
              ×
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            <SystemPanel />
          </div>
        </aside>
      </div>
    </div>
  );
}
