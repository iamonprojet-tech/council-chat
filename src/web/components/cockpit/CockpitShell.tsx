// CockpitShell — racine de la refonte UI V3.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// `dark` de la maquette → store `theme === "dark"` (la classe .dark est posée sur .boby-root).
// `drawerOpen` (system) → store `systemDrawerOpen`. `convDrawerOpen` → store.
// Le `<style>{css}</style>` et l'injection Google Fonts de la maquette sont SUPPRIMÉS :
// les tokens sont dans cockpit.css et les polices dans index.html.

import type React from "react";
import { useEffect, useState } from "react";
import { Folder, X } from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import { AgentGrid } from "./AgentGrid.tsx";
import { CockpitComposer } from "./CockpitComposer.tsx";
import { CockpitHeader } from "./CockpitHeader.tsx";
import { ConversationsList } from "./ConversationsList.tsx";
import { MobileTabbar } from "./MobileTabbar.tsx";
import { type Mode, ModeGrid } from "./ModeGrid.tsx";
import { SystemPanel } from "./SystemPanel.tsx";

export function CockpitShell(): React.ReactElement {
  const [mode, setMode] = useState<Mode>("Direct");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(["Claude", "Codex", "Gemini"]));
  const [composer, setComposer] = useState<string>("");
  const [composerModel] = useState<string>("Claude");
  const [project] = useState<string>("inject-proj");
  const [mounted, setMounted] = useState<boolean>(false);

  const theme = useUIStore((s) => s.theme);
  const convDrawerOpen = useUIStore((s) => s.convDrawerOpen);
  const systemDrawerOpen = useUIStore((s) => s.systemDrawerOpen);
  const setConvDrawerOpen = useUIStore((s) => s.setConvDrawerOpen);
  const setSystemDrawerOpen = useUIStore((s) => s.setSystemDrawerOpen);
  const dark = theme === "dark";

  useEffect(() => {
    requestAnimationFrame(() => setMounted(true));
  }, []);

  const toggleAgent = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={`boby-root ${mounted ? "mounted" : ""} ${dark ? "dark" : ""}`}>
      <CockpitHeader mode={mode} project={project} />

      <div className="flex">
        <aside
          className="hidden lg:flex w-[260px] shrink-0 border-r flex-col"
          style={{ borderColor: "var(--border)", height: "calc(100vh - 56px)", position: "sticky", top: 56 }}
        >
          <ConversationsList mode={mode} setMode={setMode} project={project} />
        </aside>

        <main className="flex-1 min-w-0 pb-[calc(env(safe-area-inset-bottom)+260px)] md:pb-[240px]">
          <div className="max-w-3xl mx-auto px-4 md:px-10 py-5 md:py-10">

            <div className="flex items-center justify-between gap-3 pb-4 mb-6 md:mb-9 border-b stagger d1" style={{ borderColor: "var(--border)" }}>
              <div className="flex items-center gap-2 min-w-0 text-[13px]" style={{ color: "var(--fg-muted)" }}>
                <Folder className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Contexte projet : <em className="italic">aucun</em></span>
              </div>
              <button
                className="shrink-0 text-[12px] md:text-[13px] px-3 h-8 rounded-md border ring-primary lift"
                style={{ borderColor: "var(--border)", color: "var(--fg)" }}
              >
                définir
              </button>
            </div>

            <div className="mb-7 md:mb-12 stagger d2">
              <h1 className="serif text-[36px] md:text-6xl font-medium leading-[1.04] tracking-[-0.02em]">
                boby<span style={{ color: "var(--fg-subtle)" }} className="italic font-normal">.</span>
              </h1>
              <p className="serif italic text-base md:text-2xl mt-1.5 md:mt-3" style={{ color: "var(--fg-muted)" }}>
                command center
              </p>
              <p className="mt-4 md:mt-6 text-[14px] md:text-[17px] leading-[1.55] max-w-xl" style={{ color: "var(--fg-muted)" }}>
                Pilote tes agents depuis un seul cockpit. Active des participants, choisis un mode, lance le débat.
              </p>
            </div>

            <ModeGrid mode={mode} setMode={setMode} />

            <AgentGrid selected={selected} onToggle={toggleAgent} />
          </div>
        </main>

        <aside
          className="hidden md:flex w-[280px] xl:w-[320px] shrink-0 border-l flex-col"
          style={{ borderColor: "var(--border)", height: "calc(100vh - 56px)", position: "sticky", top: 56 }}
        >
          <SystemPanel />
        </aside>
      </div>

      <CockpitComposer
        selected={selected}
        onToggleAgent={toggleAgent}
        composer={composer}
        onComposerChange={setComposer}
        composerModel={composerModel}
        mode={mode}
      />

      <MobileTabbar />

      <div className={`lg:hidden fixed inset-0 z-40 ${convDrawerOpen ? "" : "pointer-events-none"}`}>
        <div className={`absolute inset-0 scrim ${convDrawerOpen ? "open" : ""}`} onClick={() => setConvDrawerOpen(false)} />
        <aside className={`absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] drawer-l ${convDrawerOpen ? "open" : ""} flex flex-col`} style={{ background: "var(--bg)" }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: "var(--border)" }}>
            <span className="serif text-base font-semibold">Conversations</span>
            <button onClick={() => setConvDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><ConversationsList mode={mode} setMode={setMode} project={project} /></div>
        </aside>
      </div>

      <div className={`md:hidden fixed inset-0 z-40 ${systemDrawerOpen ? "" : "pointer-events-none"}`}>
        <div className={`absolute inset-0 scrim ${systemDrawerOpen ? "open" : ""}`} onClick={() => setSystemDrawerOpen(false)} />
        <aside className={`absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] drawer-r ${systemDrawerOpen ? "open" : ""} flex flex-col`} style={{ background: "var(--bg)" }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: "var(--border)" }}>
            <span className="serif text-base font-semibold">System</span>
            <button onClick={() => setSystemDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><SystemPanel /></div>
        </aside>
      </div>
    </div>
  );
}
