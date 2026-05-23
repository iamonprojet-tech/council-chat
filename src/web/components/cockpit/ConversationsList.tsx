// ConversationsList — sidebar gauche + drawer mobile.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// Les listes `conversations` et `projects` restent mockées (TODO wiring runtime ultérieur).

import type React from "react";
import { ChevronDown, ChevronRight, Folder, Plus } from "lucide-react";
import { type Mode, modes } from "./ModeGrid.tsx";

interface ConversationItem {
  id: number;
  title: string;
  mode: string;
  meta: string;
  active?: boolean;
}
interface ConversationGroup {
  group: string;
  items: ConversationItem[];
}

const conversations: ReadonlyArray<ConversationGroup> = [
  { group: "Aujourd'hui", items: [
    { id: 1, title: "Conseil — inject-proj",           mode: "Direct", meta: "21:39", active: true },
    { id: 2, title: "Refonte UI — étapes 1 à 4",       mode: "Débat",  meta: "17:12" },
  ]},
  { group: "Hier", items: [
    { id: 3, title: "Audit FEC SASU — Q1 2026",        mode: "Groupe", meta: "15:42" },
    { id: 4, title: "Hardware H100 vs A100 pour MoE",  mode: "Direct", meta: "11:08" },
  ]},
  { group: "7 derniers jours", items: [
    { id: 5, title: "Caméléon — pricing onprem PME",   mode: "Débat",  meta: "lun." },
    { id: 6, title: "CrewAI vs autogen orchestration", mode: "Discussion", meta: "dim." },
  ]},
];

const projects: ReadonlyArray<{ id: string; label: string }> = [
  { id: "sans", label: "Sans projet" },
  { id: "inject-proj", label: "inject-proj" },
  { id: "test-memory-1", label: "test-memory-1" },
  { id: "cameleon", label: "Caméléon" },
  { id: "brikq", label: "BRIKQ" },
];

interface ConversationsListProps {
  mode: Mode;
  setMode: (mode: Mode) => void;
  project: string;
}

export function ConversationsList({ mode, setMode, project }: ConversationsListProps): React.ReactElement {
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 h-12 border-b" style={{ borderColor: "var(--border)" }}>
        <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Conversations</span>
        <button className="p-1 rounded ring-primary lift" style={{ color: "var(--fg-muted)" }} aria-label="Nouveau">
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Projects — dropdown style, pas tabs horizontaux */}
      <div className="px-3 pt-3 pb-2 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="text-[10px] uppercase tracking-[0.16em] font-medium mb-2 px-1" style={{ color: "var(--fg-subtle)" }}>
          Projet
        </div>
        <button
          className="w-full flex items-center justify-between px-3 h-9 rounded-md border ring-primary lift text-[13px]"
          style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--fg)" }}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--fg-muted)" }} />
            <span className="truncate">{project}</span>
          </span>
          <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--fg-subtle)" }} />
        </button>
        <div className="mt-1 text-[10px] mono" style={{ color: "var(--fg-subtle)" }}>{projects.length} projets</div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-3">
        {conversations.map((group, gi) => (
          <div key={group.group} className={gi > 0 ? "mt-5" : ""}>
            <div className="px-2.5 mb-1.5 text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-subtle)" }}>
              {group.group}
            </div>
            {group.items.map((conv) => (
              <button
                key={conv.id}
                className="w-full text-left px-2.5 py-2 rounded-md ring-primary"
                style={{
                  background: conv.active ? "var(--surface-2)" : "transparent",
                  transition: "background 140ms var(--ease)",
                }}
                onMouseEnter={(e) => { if (!conv.active) e.currentTarget.style.background = "var(--surface-2)"; }}
                onMouseLeave={(e) => { if (!conv.active) e.currentTarget.style.background = "transparent"; }}
              >
                <div className="text-[13px] truncate" style={{ fontWeight: conv.active ? 500 : 400 }}>
                  {conv.title}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-[10px] mono uppercase tracking-wider" style={{ color: "var(--fg-subtle)" }}>{conv.mode}</span>
                  <span style={{ color: "var(--fg-subtle)" }} className="text-[10px]">·</span>
                  <span className="text-[10px]" style={{ color: "var(--fg-subtle)" }}>{conv.meta}</span>
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="border-t p-2" style={{ borderColor: "var(--border)" }}>
        <div className="text-[10px] uppercase tracking-[0.16em] font-medium px-2.5 py-1.5" style={{ color: "var(--fg-subtle)" }}>Mode</div>
        {modes.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className="w-full flex items-center gap-2 px-2.5 h-9 rounded-md text-[13px] ring-primary"
              style={{
                background: active ? "var(--surface-2)" : "transparent",
                color: active ? "var(--fg)" : "var(--fg-muted)",
                fontWeight: active ? 500 : 400,
                transition: "background 140ms var(--ease)",
              }}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{m.id}</span>
              {active && <ChevronRight className="w-3.5 h-3.5 ml-auto" style={{ color: "var(--primary)" }} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
