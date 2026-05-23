// CockpitHeader — barre supérieure sticky.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// `dark` de la maquette → store `theme === "dark"`. `setDark` → `toggleTheme`.

import type React from "react";
import { BarChart3, Menu, Moon, Search, Sun } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import type { Mode } from "./ModeGrid.tsx";

interface CockpitHeaderProps {
  mode: Mode;
  project: string;
}

export function CockpitHeader({ mode, project }: CockpitHeaderProps): React.ReactElement {
  const theme = useUIStore((s) => s.theme);
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);
  const dark = theme === "dark";
  return (
    <header
      className="sticky top-0 z-30 backdrop-blur-md border-b"
      style={{ background: "color-mix(in oklch, var(--bg) 88%, transparent)", borderColor: "var(--border)" }}
    >
      <div className="flex items-center gap-1.5 h-14 px-3 md:px-6">
        <button
          onClick={() => setConvDrawerOpen(true)}
          className="lg:hidden p-2 -ml-1 rounded-md ring-primary"
          style={{ color: "var(--fg-muted)" }}
          aria-label="Menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-7 h-7 rounded-md grid place-items-center shrink-0"
            style={{ background: "var(--primary)", color: "var(--primary-fg)" }}
          >
            <span className="serif text-base font-semibold leading-none">b</span>
          </div>
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="serif text-[15px] font-semibold tracking-tight">boby</span>
            <span style={{ color: "var(--fg-subtle)" }} className="text-xs hidden sm:inline">/</span>
            <span style={{ color: "var(--fg-muted)" }} className="text-xs truncate hidden sm:inline">{project}</span>
            <span style={{ color: "var(--fg-subtle)" }} className="text-xs hidden sm:inline">/</span>
            <span className="text-[10px] mono font-medium uppercase tracking-[0.14em] hidden sm:inline" style={{ color: "var(--primary)" }}>{mode.toLowerCase()}</span>
          </div>
        </div>

        <div
          className="hidden md:flex items-center gap-2 flex-1 max-w-md mx-auto h-9 px-3 rounded-md border"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <Search className="w-3.5 h-3.5" style={{ color: "var(--fg-subtle)" }} />
          <input className="bg-transparent flex-1 text-[13px] outline-none" placeholder="Rechercher…" />
          <kbd className="text-[10px] mono px-1.5 py-0.5 rounded border" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>⌘K</kbd>
        </div>

        <div className="ml-auto flex items-center gap-0.5">
          <button className="md:hidden p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Rechercher">
            <Search className="w-5 h-5" strokeWidth={1.8} />
          </button>
          <button onClick={() => setSystemDrawerOpen(true)} className="md:hidden p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Stats">
            <BarChart3 className="w-5 h-5" strokeWidth={1.8} />
          </button>
          <button onClick={toggleTheme} className="p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Thème">
            {dark ? <Sun className="w-[18px] h-[18px]" strokeWidth={1.8} /> : <Moon className="w-[18px] h-[18px]" strokeWidth={1.8} />}
          </button>
          <div className="hidden md:flex items-center gap-4 ml-2 pl-3 border-l" style={{ borderColor: "var(--border)" }}>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>tokens</div>
              <div className="text-[13px] mono leading-tight">0</div>
            </div>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>session</div>
              <div className="text-[13px] mono leading-tight">$0.000</div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
