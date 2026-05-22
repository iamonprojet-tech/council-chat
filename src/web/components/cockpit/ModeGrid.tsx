// ModeGrid — sélecteur du mode de session (étape 5).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// 4 cartes en grille 2×2 mobile (grid-cols-2) → 4 colonnes lg+ (lg:grid-cols-4).
// Composant piloté par props (currentMode + onModeChange) ; aucune dépendance
// au store pour cette étape (le wiring viendra plus tard).

import type React from "react";
import {
  MessageSquare,
  RefreshCcw,
  Scale,
  Users,
  type LucideIcon,
} from "lucide-react";

export type Mode = "Direct" | "Groupe" | "Débat" | "Discussion";

interface ModeGridProps {
  currentMode?: Mode;
  onModeChange?: (mode: Mode) => void;
}

const modes: ReadonlyArray<{ id: Mode; icon: LucideIcon; desc: string }> = [
  { id: "Direct", icon: MessageSquare, desc: "1-to-1 avec l'IA de ton choix" },
  { id: "Groupe", icon: Users, desc: "Chaque IA répond une fois" },
  { id: "Débat", icon: Scale, desc: "3 rounds + synthèse" },
  { id: "Discussion", icon: RefreshCcw, desc: "Les IA dialoguent en boucle" },
];

export function ModeGrid({
  currentMode = "Direct",
  onModeChange,
}: ModeGridProps): React.ReactElement {
  return (
    <section className="stagger d3">
      <h2
        className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3.5"
        style={{ color: "var(--fg-muted)" }}
      >
        Mode de session
      </h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 md:gap-3">
        {modes.map(({ id, icon: Icon, desc }) => {
          const active = currentMode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onModeChange?.(id)}
              className={`text-left p-3.5 md:p-5 rounded-xl border ring-primary lift${
                active ? " mode-active" : ""
              }`}
              style={{
                background: active ? "var(--surface)" : "transparent",
                borderColor: active ? "var(--primary)" : "var(--border)",
                minHeight: 110,
              }}
            >
              <Icon
                className="w-4 h-4 mb-2.5 md:mb-3"
                strokeWidth={1.8}
                style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }}
              />
              <div
                className="serif text-[15px] md:text-lg font-medium leading-tight"
                style={{ color: "var(--fg)" }}
              >
                {id}
              </div>
              <p
                className="mt-1 md:mt-1.5 text-[11px] md:text-[12px] leading-[1.4]"
                style={{ color: "var(--fg-muted)" }}
              >
                {desc}
              </p>
            </button>
          );
        })}
      </div>
    </section>
  );
}
