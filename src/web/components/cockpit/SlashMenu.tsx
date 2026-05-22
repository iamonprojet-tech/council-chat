// SlashMenu — popup actions rapides au-dessus du composer (étape 8).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// 4 actions hardcodées (Work Order, Nouveau Chat, Auto-vérif, Estimer coût).
// Visibilité pilotée par le flag `slashOpen` du store. Le parent (composer)
// gère l'outside click et le wiring d'apply (insertion du slug dans la zone
// de texte + focus).

import type React from "react";
import {
  Calculator,
  CheckCheck,
  ClipboardList,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";

export type QuickActionSlug =
  | "work-order"
  | "new-chat"
  | "auto-verif"
  | "estimate";

interface QuickAction {
  id: QuickActionSlug;
  icon: LucideIcon;
  label: string;
  desc: string;
}

const quickActions: ReadonlyArray<QuickAction> = [
  { id: "work-order", icon: ClipboardList, label: "Work Order", desc: "Brief structuré multi-étapes" },
  { id: "new-chat", icon: MessagesSquare, label: "Nouveau Chat", desc: "Démarre une conversation propre" },
  { id: "auto-verif", icon: CheckCheck, label: "Auto-vérif", desc: "Vérifier les claims avant envoi" },
  { id: "estimate", icon: Calculator, label: "Estimer coût", desc: "Tokens × prix par participant" },
];

interface SlashMenuProps {
  onApply: (slug: QuickActionSlug) => void;
}

export function SlashMenu({ onApply }: SlashMenuProps): React.ReactElement {
  const slashOpen = useUIStore((s) => s.slashOpen);
  return (
    <div
      className={`slash-menu absolute left-3 right-3 md:left-8 md:right-8 bottom-full mb-2 rounded-2xl border overflow-hidden${
        slashOpen ? " open" : ""
      }`}
      style={{
        background: "var(--surface)",
        borderColor: "var(--border-strong)",
        boxShadow: "0 8px 32px rgba(0,0,0,0.08)",
      }}
      role="menu"
      aria-hidden={!slashOpen}
    >
      <div
        className="px-3.5 py-2.5 border-b text-[10px] uppercase tracking-[0.16em] font-medium"
        style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}
      >
        Actions rapides
      </div>
      <div className="py-1">
        {quickActions.map(({ id, icon: Icon, label, desc }) => (
          <button
            type="button"
            key={id}
            onClick={() => onApply(id)}
            className="slash-item w-full text-left flex items-center gap-3 px-3.5 py-2.5 ring-primary"
            role="menuitem"
          >
            <div
              className="w-8 h-8 rounded-md grid place-items-center shrink-0"
              style={{
                background: "var(--surface-2)",
                color: "var(--fg-muted)",
              }}
            >
              <Icon className="w-4 h-4" strokeWidth={1.8} />
            </div>
            <div className="min-w-0 flex-1">
              <div
                className="text-[14px] font-medium leading-tight"
                style={{ color: "var(--fg)" }}
              >
                {label}
              </div>
              <div
                className="text-[12px] mt-0.5 leading-tight"
                style={{ color: "var(--fg-muted)" }}
              >
                {desc}
              </div>
            </div>
            <kbd
              className="hidden md:inline-flex mono text-[10px] px-1.5 py-0.5 rounded border"
              style={{
                borderColor: "var(--border)",
                color: "var(--fg-subtle)",
              }}
            >
              /{id}
            </kbd>
          </button>
        ))}
      </div>
    </div>
  );
}
