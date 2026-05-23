// MobileTabbar — barre d'onglets fixe en bas, md:hidden.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// `setTab` de la maquette → `setMobileTab` du store. `setDrawerOpen` → `setSystemDrawerOpen`.

import type React from "react";
import { Activity, Cog, Compass, Inbox } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import type { MobileTab } from "../../store/uiStore.ts";

export function MobileTabbar(): React.ReactElement {
  const tab = useUIStore((s) => s.mobileTab);
  const setTab = useUIStore((s) => s.setMobileTab);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);
  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t flex"
      style={{
        background: "color-mix(in oklch, var(--bg) 96%, transparent)",
        backdropFilter: "blur(10px)",
        borderColor: "var(--border)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      {([
        { id: "conversations", icon: Inbox,    label: "Conv." },
        { id: "cockpit",       icon: Compass,  label: "Cockpit" },
        { id: "activity",      icon: Activity, label: "Activité" },
        { id: "settings",      icon: Cog,      label: "Réglages" },
      ] as ReadonlyArray<{ id: MobileTab; icon: typeof Inbox; label: string }>).map((t) => {
        const Icon = t.icon;
        const active = tab === t.id;
        return (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id);
              if (t.id === "conversations") setConvDrawerOpen(true);
              if (t.id === "activity") setSystemDrawerOpen(true);
            }}
            className={`flex-1 relative flex flex-col items-center justify-center gap-1 h-14 ring-primary ${active ? "tab-active" : ""}`}
            style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }}
          >
            <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.6} />
            <span className="text-[10px] font-medium">{t.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
