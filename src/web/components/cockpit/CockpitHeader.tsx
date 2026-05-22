// CockpitHeader — barre supérieure sticky 56 px (étape 2).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// Périmètre :
//   - Logo carré clay 28×28 « b » + breadcrumb (boby / projet / mode).
//   - Search desktop centrée (md:flex), search/stats/theme en boutons mobile.
//   - Bouton Menu lg:hidden à gauche → ouvre le drawer conv.
//   - Bouton stats md:hidden → ouvre le drawer system.
//   - Bouton theme (Sun/Moon) → toggleTheme du store.
//   - Bloc desktop tokens/session (placeholders 0 / $0.000 pour l'instant).
//
// Le projet (« inject-proj ») et le mode (« direct ») sont hardcodés ici ;
// ils sortiront du store dans les étapes 3 et suivantes.

import type React from "react";
import { BarChart3, Menu, Moon, Search, Sun } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";

export function CockpitHeader(): React.ReactElement {
  const theme = useUIStore((s) => s.theme);
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const toggleConvDrawer = useUIStore((s) => s.toggleConvDrawer);
  const toggleSystemDrawer = useUIStore((s) => s.toggleSystemDrawer);

  return (
    <header
      className="sticky top-0 z-30 backdrop-blur-md border-b"
      style={{
        background: "color-mix(in oklch, var(--bg) 88%, transparent)",
        borderColor: "var(--border)",
      }}
    >
      <div className="flex items-center h-14 px-3 md:px-6 gap-1.5">
        {/* ─── Bouton Menu (lg:hidden) ─────────────────────────────── */}
        <button
          type="button"
          onClick={toggleConvDrawer}
          className="lg:hidden p-2 -ml-1 rounded-md ring-primary"
          style={{ color: "var(--fg-muted)" }}
          aria-label="Ouvrir les conversations"
        >
          <Menu className="w-5 h-5" strokeWidth={1.8} />
        </button>

        {/* ─── Logo 28×28 « b » ────────────────────────────────────── */}
        <div
          className="w-7 h-7 rounded-md grid place-items-center shrink-0"
          style={{ background: "var(--primary)", color: "var(--primary-fg)" }}
        >
          <span className="serif text-base font-semibold leading-none">b</span>
        </div>

        {/* ─── Breadcrumb (boby / projet / mode) ───────────────────── */}
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span
            className="serif text-[15px] font-semibold tracking-tight"
            style={{ color: "var(--fg)" }}
          >
            boby
          </span>
          <span
            className="hidden sm:inline text-xs"
            style={{ color: "var(--fg-subtle)" }}
          >
            /
          </span>
          <span
            className="hidden sm:inline text-xs truncate"
            style={{ color: "var(--fg-muted)" }}
          >
            inject-proj
          </span>
          <span
            className="hidden sm:inline text-xs"
            style={{ color: "var(--fg-subtle)" }}
          >
            /
          </span>
          <span
            className="hidden sm:inline mono text-[10px] font-medium uppercase tracking-[0.14em]"
            style={{ color: "var(--primary)" }}
          >
            direct
          </span>
        </div>

        {/* ─── Search bar desktop ─────────────────────────────────── */}
        <div
          className="hidden md:flex flex-1 max-w-md mx-auto h-9 px-3 rounded-md border items-center gap-2"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border)",
          }}
        >
          <Search
            className="w-3.5 h-3.5 shrink-0"
            strokeWidth={1.8}
            style={{ color: "var(--fg-subtle)" }}
          />
          <input
            type="text"
            placeholder="Rechercher…"
            className="bg-transparent flex-1 text-[13px] outline-none"
            style={{ color: "var(--fg)" }}
          />
          <kbd
            className="mono text-[10px] px-1.5 py-0.5 rounded border shrink-0"
            style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}
          >
            ⌘K
          </kbd>
        </div>

        {/* ─── Actions à droite ───────────────────────────────────── */}
        <div className="ml-auto flex items-center gap-0.5">
          {/* Search mobile (placeholder — handler attendu en étape ultérieure) */}
          <button
            type="button"
            className="md:hidden p-2 rounded-md ring-primary"
            style={{ color: "var(--fg-muted)" }}
            aria-label="Rechercher"
          >
            <Search className="w-5 h-5" strokeWidth={1.8} />
          </button>

          {/* Stats mobile → toggleSystemDrawer */}
          <button
            type="button"
            onClick={toggleSystemDrawer}
            className="md:hidden p-2 rounded-md ring-primary"
            style={{ color: "var(--fg-muted)" }}
            aria-label="Ouvrir le panneau système"
          >
            <BarChart3 className="w-5 h-5" strokeWidth={1.8} />
          </button>

          {/* Theme toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            className="p-2 rounded-md ring-primary"
            style={{ color: "var(--fg-muted)" }}
            aria-label={
              theme === "dark" ? "Passer en thème clair" : "Passer en thème sombre"
            }
          >
            {theme === "dark" ? (
              <Sun style={{ width: 18, height: 18 }} strokeWidth={1.8} />
            ) : (
              <Moon style={{ width: 18, height: 18 }} strokeWidth={1.8} />
            )}
          </button>

          {/* Bloc desktop tokens / session */}
          <div
            className="hidden md:flex items-center gap-4 ml-2 pl-3 border-l"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-baseline gap-1.5">
              <span
                className="uppercase tracking-[0.14em] text-[9px]"
                style={{ color: "var(--fg-subtle)" }}
              >
                TOKENS
              </span>
              <span className="mono text-[13px]" style={{ color: "var(--fg)" }}>
                0
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span
                className="uppercase tracking-[0.14em] text-[9px]"
                style={{ color: "var(--fg-subtle)" }}
              >
                SESSION
              </span>
              <span className="mono text-[13px]" style={{ color: "var(--fg)" }}>
                $0.000
              </span>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
