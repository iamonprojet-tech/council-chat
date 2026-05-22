// MobileTabbar — barre d'onglets fixe en bas (étape 9, md:hidden).
//
// 4 onglets : Conv. / Cockpit / Activité / Réglages. Pilote l'ouverture des
// drawers conv (gauche) et system (droite). « Cockpit » et « Réglages »
// ferment les drawers. La sélection visuelle (barre 2 px en haut) est gérée
// par la classe `.tab-active` définie dans cockpit.css.

import type React from "react";
import { Activity, Cog, Compass, Inbox, type LucideIcon } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import type { MobileTab } from "../../store/uiStore.ts";

interface Tab {
  id: MobileTab;
  icon: LucideIcon;
  label: string;
}

const tabs: ReadonlyArray<Tab> = [
  { id: "conversations", icon: Inbox, label: "Conv." },
  { id: "cockpit", icon: Compass, label: "Cockpit" },
  { id: "activity", icon: Activity, label: "Activité" },
  { id: "settings", icon: Cog, label: "Réglages" },
];

export function MobileTabbar(): React.ReactElement {
  const mobileTab = useUIStore((s) => s.mobileTab);
  const setMobileTab = useUIStore((s) => s.setMobileTab);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);

  const handleTabClick = (id: MobileTab): void => {
    setMobileTab(id);
    if (id === "conversations") {
      setConvDrawerOpen(true);
    } else if (id === "activity") {
      setSystemDrawerOpen(true);
    } else {
      setConvDrawerOpen(false);
      setSystemDrawerOpen(false);
    }
  };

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
      {tabs.map(({ id, icon: Icon, label }) => {
        const active = mobileTab === id;
        return (
          <button
            type="button"
            key={id}
            onClick={() => handleTabClick(id)}
            className={`flex-1 relative flex flex-col items-center justify-center gap-1 h-14 ring-primary${
              active ? " tab-active" : ""
            }`}
            style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }}
            aria-current={active ? "page" : undefined}
          >
            <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.6} />
            <span className="text-[10px] font-medium">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
