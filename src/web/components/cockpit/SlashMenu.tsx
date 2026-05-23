// SlashMenu — popup actions rapides au-dessus du composer.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// Slot externalisé : la maquette l'a inline dans Composer, ici fichier séparé pour
// rendre le composer plus lisible. Markup interne strictement identique.

import type React from "react";
import {
  Calculator,
  CheckCheck,
  ClipboardList,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";

interface QuickAction {
  id: string;
  icon: LucideIcon;
  label: string;
  desc: string;
}

export const quickActions: ReadonlyArray<QuickAction> = [
  { id: "work-order",   icon: ClipboardList,  label: "Work Order",     desc: "Brief structuré multi-étapes" },
  { id: "new-chat",     icon: MessagesSquare, label: "Nouveau Chat",   desc: "Démarre une conversation propre" },
  { id: "auto-verif",   icon: CheckCheck,     label: "Auto-vérif",     desc: "Vérifier les claims avant envoi" },
  { id: "estimate",     icon: Calculator,     label: "Estimer coût",   desc: "Tokens × prix par participant" },
];

interface SlashMenuProps {
  onApply: (id: string) => void;
}

export function SlashMenu({ onApply }: SlashMenuProps): React.ReactElement {
  const slashOpen = useUIStore((s) => s.slashOpen);
  return (
    <div
      className={`slash-menu absolute left-3 right-3 md:left-8 md:right-8 bottom-full mb-2 rounded-2xl border overflow-hidden ${slashOpen ? "open" : ""}`}
      style={{ background: "var(--surface)", borderColor: "var(--border-strong)", boxShadow: "0 8px 32px rgba(0,0,0,0.08)" }}
    >
      <div className="px-3.5 py-2.5 border-b text-[10px] uppercase tracking-[0.16em] font-medium" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>
        Actions rapides
      </div>
      <div className="py-1">
        {quickActions.map((a) => {
          const Icon = a.icon;
          return (
            <button
              key={a.id}
              onClick={() => onApply(a.id)}
              className="slash-item w-full text-left flex items-center gap-3 px-3.5 py-2.5 ring-primary"
            >
              <div className="w-8 h-8 rounded-md grid place-items-center shrink-0"
                style={{ background: "var(--surface-2)", color: "var(--fg-muted)" }}>
                <Icon className="w-4 h-4" strokeWidth={1.8} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium leading-tight">{a.label}</div>
                <div className="text-[12px] mt-0.5 leading-tight" style={{ color: "var(--fg-muted)" }}>{a.desc}</div>
              </div>
              <kbd className="hidden md:inline-flex mono text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>
                /{a.label.toLowerCase().split(" ")[0]}
              </kbd>
            </button>
          );
        })}
      </div>
    </div>
  );
}
