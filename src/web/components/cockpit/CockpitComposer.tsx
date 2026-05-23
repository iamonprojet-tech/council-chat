// CockpitComposer — composer claude.ai-style.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// `setComposer` de la maquette → prop `onComposerChange`. `Pill` reste local au fichier.
// Le SlashMenu est rendu depuis ./SlashMenu.tsx (markup identique à la maquette).

import type React from "react";
import { useEffect, useRef } from "react";
import {
  ArrowUp,
  ChevronDown,
  Mic,
  Paperclip,
  Slash,
  Sparkles,
} from "lucide-react";
import { useUIStore } from "../../store/uiStore.ts";
import { agents } from "./AgentGrid.tsx";
import type { Mode } from "./ModeGrid.tsx";
import { quickActions, SlashMenu } from "./SlashMenu.tsx";
import { type AgentStatus, StatusDot } from "./StatusDot.tsx";

interface PillProps {
  active?: boolean;
  children: React.ReactNode;
  onClick?: () => void;
  status?: AgentStatus;
}

function Pill({ active, children, onClick, status }: PillProps): React.ReactElement {
  return (
    <button
      onClick={onClick}
      className="shrink-0 inline-flex items-center gap-1.5 px-3 h-9 rounded-full text-[13px] font-medium border ring-primary lift"
      style={{
        background: active ? "var(--surface)" : "transparent",
        borderColor: active ? "var(--primary)" : "var(--border)",
        color: active ? "var(--fg)" : "var(--fg-muted)",
        scrollSnapAlign: "start",
      }}
    >
      {status && <StatusDot status={status} />}
      <span>@{children}</span>
    </button>
  );
}

interface CockpitComposerProps {
  selected: Set<string>;
  onToggleAgent: (id: string) => void;
  composer: string;
  onComposerChange: (value: string) => void;
  composerModel: string;
  mode: Mode;
}

export function CockpitComposer({
  selected,
  onToggleAgent,
  composer,
  onComposerChange,
  composerModel,
  mode,
}: CockpitComposerProps): React.ReactElement {
  const slashOpen = useUIStore((s) => s.slashOpen);
  const setSlashOpen = useUIStore((s) => s.setSlashOpen);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 180) + "px";
    }
  }, [composer]);

  // Auto-open slash menu when textarea starts with /
  useEffect(() => {
    if (composer === "/" || composer.startsWith("/ ")) {
      setSlashOpen(true);
    }
  }, [composer, setSlashOpen]);

  // Close slash on outside click
  useEffect(() => {
    if (!slashOpen) return;
    const onClick = (e: MouseEvent): void => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setSlashOpen(false);
      }
    };
    const id = window.setTimeout(() => document.addEventListener("click", onClick), 0);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("click", onClick);
    };
  }, [slashOpen, setSlashOpen]);

  const applyQuickAction = (id: string): void => {
    const a = quickActions.find((x) => x.id === id);
    if (a) onComposerChange(`/${a.label.toLowerCase().replace(/\s+/g, "-")} `);
    setSlashOpen(false);
    window.setTimeout(() => textareaRef.current?.focus(), 50);
  };

  return (
    <div
      ref={composerRef}
      className="fixed left-0 right-0 z-20 lg:left-[260px]"
      style={{
        bottom: "calc(env(safe-area-inset-bottom) + 56px)",
        background: "linear-gradient(to top, var(--bg) 0%, var(--bg) 70%, transparent 100%)",
        paddingTop: "24px",
      }}
    >
      <div className="max-w-3xl mx-auto px-3 md:px-8 pb-3 md:pb-4 relative">

        {/* Slash menu overlay */}
        <SlashMenu onApply={applyQuickAction} />

        {/* Mentions row */}
        <div className="chip-row flex gap-2 overflow-x-auto mask-fade-r pb-2.5" style={{ scrollSnapType: "x proximity" }}>
          <Pill active>Tous</Pill>
          {agents.map((a) => (
            <Pill key={a.id} status={a.status} active={selected.has(a.id)} onClick={() => onToggleAgent(a.id)}>
              {a.id}
            </Pill>
          ))}
        </div>

        {/* Composer shell */}
        <div
          className="composer-shell rounded-2xl border overflow-hidden"
          style={{ background: "var(--surface)", borderColor: "var(--border-strong)" }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={composer}
            onChange={(e) => onComposerChange(e.target.value)}
            onFocus={() => { if (composer === "/" || composer.startsWith("/ ")) setSlashOpen(true); }}
            placeholder="Écris au conseil… tape / pour les commandes"
            className="w-full bg-transparent resize-none outline-none text-[15px] leading-[1.55] px-4 pt-3.5 pb-2 max-h-[180px]"
            style={{ color: "var(--fg)" }}
          />
          <div className="flex items-center justify-between px-2 pb-2 pt-1 gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <button
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift shrink-0"
                style={{ color: "var(--fg-muted)" }}
                aria-label="Joindre"
              >
                <Paperclip className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                onClick={() => setSlashOpen(!slashOpen)}
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift shrink-0"
                style={{
                  color: slashOpen ? "var(--primary)" : "var(--fg-muted)",
                  background: slashOpen ? "var(--surface-2)" : "transparent",
                }}
                aria-label="Actions rapides"
              >
                <Slash className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                className="h-9 inline-flex items-center gap-1.5 px-2.5 rounded-lg ring-primary lift text-[12px] shrink-0"
                style={{ color: "var(--fg-muted)" }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="font-medium">{composerModel}</span>
                <ChevronDown className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift"
                style={{ color: "var(--fg-muted)" }}
                aria-label="Dicter"
              >
                <Mic className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                disabled={!composer.trim()}
                className="send-btn h-10 w-10 grid place-items-center rounded-full ring-primary"
                style={{
                  background: composer.trim() ? "var(--primary)" : "var(--surface-3)",
                  color: composer.trim() ? "var(--primary-fg)" : "var(--fg-subtle)",
                  transition: "background 180ms var(--ease)",
                }}
                aria-label="Envoyer"
              >
                <ArrowUp className="w-5 h-5 arrow" strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>

        <div className="hidden md:flex items-center justify-between mt-2 px-1 text-[11px]" style={{ color: "var(--fg-subtle)" }}>
          <span className="mono">budget jour <span style={{ color: "var(--fg-muted)" }}>$0.000 / $5.00</span> · {[...selected].length} participants · mode {mode.toLowerCase()}</span>
          <span><kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: "var(--border)" }}>↵</kbd> envoyer · <kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: "var(--border)" }}>⇧↵</kbd> nouvelle ligne</span>
        </div>
        <div className="md:hidden flex items-center justify-center mt-1.5 text-[10px] mono" style={{ color: "var(--fg-subtle)" }}>
          {[...selected].length} participants · mode {mode.toLowerCase()} · $0.000 / $5.00
        </div>
      </div>
    </div>
  );
}
