// ModeGrid — sélecteur du mode de session.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// Re-déclare la liste `modes` localement (la maquette les a au top-level du composant unique).

import type React from "react";
import {
  Crown,
  MessageSquare,
  RefreshCcw,
  Scale,
  Users,
  type LucideIcon,
} from "lucide-react";

export type Mode = "Direct" | "Groupe" | "Débat" | "Discussion" | "Boss";

export const modes: ReadonlyArray<{ id: Mode; icon: LucideIcon; desc: string }> = [
  { id: "Direct",     icon: MessageSquare, desc: "1-to-1 avec l'IA de ton choix" },
  { id: "Groupe",     icon: Users,         desc: "Chaque IA répond une fois" },
  { id: "Débat",      icon: Scale,         desc: "3 rounds + synthèse" },
  { id: "Discussion", icon: RefreshCcw,    desc: "Les IA dialoguent en boucle" },
  // Brief 2 v0.92.0 — mode Boss: 1 chef + N auditeurs + synthèse.
  { id: "Boss",       icon: Crown,         desc: "Chef + auditeurs + synthèse plan" },
];

interface ModeGridProps {
  mode: Mode;
  setMode: (mode: Mode) => void;
}

export function ModeGrid({ mode, setMode }: ModeGridProps): React.ReactElement {
  return (
    <section className="mb-8 md:mb-11 stagger d3">
      <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3.5" style={{ color: "var(--fg-muted)" }}>Mode de session</h2>
      <div className="grid grid-cols-2 gap-2.5 md:gap-3">
        {modes.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={`text-left p-3.5 md:p-5 rounded-xl border ring-primary lift ${active ? "mode-active" : ""}`}
              style={{
                background: active ? "var(--surface)" : "transparent",
                borderColor: active ? "var(--primary)" : "var(--border)",
                minHeight: "110px",
              }}
            >
              <Icon className="w-4 h-4 mb-2.5 md:mb-3" style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }} strokeWidth={1.8} />
              <div className="serif text-[15px] md:text-lg font-medium leading-tight">{m.id}</div>
              <p className="mt-1 md:mt-1.5 text-[11px] md:text-[12px] leading-[1.4]" style={{ color: "var(--fg-muted)" }}>{m.desc}</p>
            </button>
          );
        })}
      </div>
    </section>
  );
}
