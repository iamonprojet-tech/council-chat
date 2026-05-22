// ConversationsList — sidebar gauche du cockpit (étape 3).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// Périmètre :
//   - Header sticky « Conversations » + bouton +.
//   - Bloc projet : dropdown placeholder (nom + compteur).
//   - Liste scrollable groupée par date (Aujourd'hui / Hier / 7 derniers jours).
//   - Footer modes nav : Direct / Groupe / Débat / Discussion.
//
// Le composant est piloté par props (currentMode, onModeChange) pour pouvoir
// brancher l'état applicatif depuis CockpitShell ultérieurement sans toucher
// à ce fichier. Les données conversations restent mockées pour cette étape.

import type React from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  MessageSquare,
  Plus,
  RefreshCcw,
  Scale,
  Users,
} from "lucide-react";

export type ModeId = "Direct" | "Groupe" | "Débat" | "Discussion";

type ConversationItem = {
  id: number;
  title: string;
  mode: string;
  meta: string;
  active?: boolean;
};
type ConversationGroup = { group: string; items: ConversationItem[] };

// TODO: remplacer par data du store applicatif quand le wiring de l'état
// conversation sera fait (phase post-refonte UI).
const conversations: ConversationGroup[] = [
  {
    group: "Aujourd'hui",
    items: [
      { id: 1, title: "Conseil — inject-proj", mode: "Direct", meta: "21:39", active: true },
      { id: 2, title: "Refonte UI — étapes 1 à 4", mode: "Débat", meta: "17:12" },
    ],
  },
  {
    group: "Hier",
    items: [
      { id: 3, title: "Audit FEC SASU — Q1 2026", mode: "Groupe", meta: "15:42" },
      { id: 4, title: "Hardware H100 vs A100 pour MoE", mode: "Direct", meta: "11:08" },
    ],
  },
  {
    group: "7 derniers jours",
    items: [
      { id: 5, title: "Caméléon — pricing onprem PME", mode: "Débat", meta: "lun." },
      { id: 6, title: "CrewAI vs autogen orchestration", mode: "Discussion", meta: "dim." },
    ],
  },
];

const MODES: ReadonlyArray<{ id: ModeId; Icon: typeof MessageSquare }> = [
  { id: "Direct", Icon: MessageSquare },
  { id: "Groupe", Icon: Users },
  { id: "Débat", Icon: Scale },
  { id: "Discussion", Icon: RefreshCcw },
];

interface ConversationsListProps {
  currentMode?: ModeId;
  onModeChange?: (mode: ModeId) => void;
}

export function ConversationsList({
  currentMode = "Direct",
  onModeChange,
}: ConversationsListProps): React.ReactElement {
  return (
    <div className="flex flex-col h-full">
      {/* ─── 1. Header de liste (h-12) ───────────────────────────── */}
      <div
        className="flex items-center justify-between px-4 h-12 border-b"
        style={{ borderColor: "var(--border)" }}
      >
        <span
          className="text-[10px] uppercase tracking-[0.16em] font-medium"
          style={{ color: "var(--fg-muted)" }}
        >
          Conversations
        </span>
        <button
          type="button"
          className="p-1 rounded ring-primary lift"
          style={{ color: "var(--fg-muted)" }}
          aria-label="Nouvelle conversation"
        >
          <Plus className="w-4 h-4" strokeWidth={1.8} />
        </button>
      </div>

      {/* ─── 2. Bloc projet ───────────────────────────────────────── */}
      <div
        className="px-3 pt-3 pb-2 border-b"
        style={{ borderColor: "var(--border)" }}
      >
        <div
          className="text-[10px] uppercase tracking-[0.16em] font-medium px-1 mb-2"
          style={{ color: "var(--fg-subtle)" }}
        >
          Projet
        </div>
        <button
          type="button"
          className="w-full flex items-center justify-between px-3 h-9 rounded-md border ring-primary lift text-[13px]"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border)",
            color: "var(--fg)",
          }}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Folder
              className="w-3.5 h-3.5 shrink-0"
              strokeWidth={1.8}
              style={{ color: "var(--fg-muted)" }}
            />
            <span className="truncate">inject-proj</span>
          </span>
          <ChevronDown
            className="w-3.5 h-3.5 shrink-0"
            strokeWidth={1.8}
            style={{ color: "var(--fg-subtle)" }}
          />
        </button>
        <div
          className="mt-1 text-[10px] mono"
          style={{ color: "var(--fg-subtle)" }}
        >
          5 projets
        </div>
      </div>

      {/* ─── 3. Liste conversations ──────────────────────────────── */}
      <div className="flex-1 overflow-y-auto px-2 py-3">
        {conversations.map((group, gi) => (
          <div key={group.group} className={gi > 0 ? "mt-5" : ""}>
            <div
              className="px-2.5 mb-1.5 text-[10px] uppercase tracking-[0.16em] font-medium"
              style={{ color: "var(--fg-subtle)" }}
            >
              {group.group}
            </div>
            {group.items.map((item) => (
              <button
                key={item.id}
                type="button"
                className="w-full text-left px-2.5 py-2 rounded-md ring-primary"
                style={{
                  background: item.active ? "var(--surface-2)" : "transparent",
                  transition: "background 140ms var(--ease)",
                }}
                onMouseEnter={
                  item.active
                    ? undefined
                    : (e) => {
                        e.currentTarget.style.background = "var(--surface-2)";
                      }
                }
                onMouseLeave={
                  item.active
                    ? undefined
                    : (e) => {
                        e.currentTarget.style.background = "transparent";
                      }
                }
              >
                <div
                  className="text-[13px] truncate"
                  style={{
                    fontWeight: item.active ? 500 : 400,
                    color: "var(--fg)",
                  }}
                >
                  {item.title}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span
                    className="text-[10px] mono uppercase tracking-wider"
                    style={{ color: "var(--fg-subtle)" }}
                  >
                    {item.mode}
                  </span>
                  <span
                    className="text-[10px]"
                    style={{ color: "var(--fg-subtle)" }}
                  >
                    ·
                  </span>
                  <span
                    className="text-[10px]"
                    style={{ color: "var(--fg-subtle)" }}
                  >
                    {item.meta}
                  </span>
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>

      {/* ─── 4. Footer modes nav ─────────────────────────────────── */}
      <div className="border-t p-2" style={{ borderColor: "var(--border)" }}>
        <div
          className="text-[10px] uppercase tracking-[0.16em] font-medium px-2.5 py-1.5"
          style={{ color: "var(--fg-subtle)" }}
        >
          Mode
        </div>
        {MODES.map(({ id, Icon }) => {
          const active = currentMode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onModeChange?.(id)}
              className="w-full flex items-center gap-2 px-2.5 h-9 rounded-md text-[13px] ring-primary"
              style={{
                background: active ? "var(--surface-2)" : "transparent",
                color: active ? "var(--fg)" : "var(--fg-muted)",
                fontWeight: active ? 500 : 400,
                transition: "background 140ms var(--ease)",
              }}
            >
              <Icon
                className="w-3.5 h-3.5 shrink-0"
                strokeWidth={active ? 2.2 : 1.8}
              />
              <span>{id}</span>
              {active && (
                <ChevronRight
                  className="w-3.5 h-3.5 ml-auto shrink-0"
                  strokeWidth={2.2}
                  style={{ color: "var(--primary)" }}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
