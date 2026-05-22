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
import { useUIStore } from "../../store/uiStore.ts";

export function CockpitShell(): React.ReactElement {
  const theme = useUIStore((s) => s.theme);
  const convDrawerOpen = useUIStore((s) => s.convDrawerOpen);
  const systemDrawerOpen = useUIStore((s) => s.systemDrawerOpen);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);

  return (
    <div className={`boby-root mounted ${theme === "dark" ? "dark" : ""}`}>
      {/* ─── Header sticky 56px (placeholder, étape 2) ─────────────── */}
      <header
        className="sticky top-0 z-30 backdrop-blur-md border-b"
        style={{
          background: "color-mix(in oklch, var(--bg) 88%, transparent)",
          borderColor: "var(--border)",
          height: 56,
        }}
      >
        <div className="flex items-center h-full px-3 md:px-6 gap-2.5">
          <div
            className="w-7 h-7 rounded-md grid place-items-center shrink-0"
            style={{ background: "var(--primary)", color: "var(--primary-fg)" }}
          >
            <span className="serif text-base font-semibold leading-none">b</span>
          </div>
          <span
            className="serif text-[15px] font-semibold tracking-tight"
            style={{ color: "var(--fg)" }}
          >
            boby
          </span>
          <span
            className="ml-auto mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            v3 · step 1
          </span>
        </div>
      </header>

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
          <div
            className="flex items-center justify-center h-full mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            ConversationsList — étape 3
          </div>
        </aside>

        {/* ─── Main ────────────────────────────────────────────────── */}
        <main className="flex-1 min-w-0 pb-[calc(env(safe-area-inset-bottom)+260px)] md:pb-[240px]">
          <div className="max-w-3xl mx-auto px-4 md:px-10 py-5 md:py-10">
            <div className="stagger d1">
              <h1
                className="serif font-medium leading-[1.04] tracking-[-0.02em]"
                style={{ color: "var(--fg)", fontSize: "clamp(36px, 8vw, 72px)" }}
              >
                boby
                <span
                  className="italic font-normal"
                  style={{ color: "var(--fg-subtle)" }}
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
                CockpitShell — étape 1 livrée (squelette). Les contenus (modes,
                agents, composer, slash menu, drawers) arrivent en étapes 2 à 9.
              </p>
            </div>

            <div
              className="mt-8 rounded-xl border p-4 stagger d2"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              <div
                className="text-[10px] uppercase tracking-[0.16em] font-medium mb-2"
                style={{ color: "var(--fg-subtle)" }}
              >
                Test drawers (mobile)
              </div>
              <div className="flex gap-2 flex-wrap">
                <button
                  onClick={() => setConvDrawerOpen(true)}
                  className="lg:hidden text-[12px] px-3 h-9 rounded-md border ring-primary lift"
                  style={{
                    borderColor: "var(--border)",
                    color: "var(--fg)",
                    minHeight: 44,
                  }}
                >
                  Open conv drawer
                </button>
                <button
                  onClick={() => setSystemDrawerOpen(true)}
                  className="md:hidden text-[12px] px-3 h-9 rounded-md border ring-primary lift"
                  style={{
                    borderColor: "var(--border)",
                    color: "var(--fg)",
                    minHeight: 44,
                  }}
                >
                  Open system drawer
                </button>
                <span
                  className="hidden md:inline-flex items-center text-[11px] italic"
                  style={{ color: "var(--fg-subtle)" }}
                >
                  Drawers visibles seulement sous lg/md (test en réduisant la fenêtre).
                </span>
              </div>
            </div>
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
          <div
            className="flex items-center justify-center h-full mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            SystemPanel — étape 4
          </div>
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
            className="flex items-center justify-between px-4 h-14 border-b"
            style={{ borderColor: "var(--border)" }}
          >
            <span
              className="serif text-base font-semibold"
              style={{ color: "var(--fg)" }}
            >
              Conversations
            </span>
            <button
              onClick={() => setConvDrawerOpen(false)}
              className="inline-flex items-center justify-center rounded ring-primary lift -mr-1.5"
              style={{ minWidth: 44, minHeight: 44, color: "var(--fg-muted)" }}
              aria-label="Fermer"
            >
              ×
            </button>
          </div>
          <div
            className="flex-1 flex items-center justify-center mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            ConversationsList — étape 3 (drawer)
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
            className="flex items-center justify-between px-4 h-14 border-b"
            style={{ borderColor: "var(--border)" }}
          >
            <span
              className="serif text-base font-semibold"
              style={{ color: "var(--fg)" }}
            >
              System
            </span>
            <button
              onClick={() => setSystemDrawerOpen(false)}
              className="inline-flex items-center justify-center rounded ring-primary lift -mr-1.5"
              style={{ minWidth: 44, minHeight: 44, color: "var(--fg-muted)" }}
              aria-label="Fermer"
            >
              ×
            </button>
          </div>
          <div
            className="flex-1 flex items-center justify-center mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--fg-subtle)" }}
          >
            SystemPanel — étape 4 (drawer)
          </div>
        </aside>
      </div>
    </div>
  );
}
