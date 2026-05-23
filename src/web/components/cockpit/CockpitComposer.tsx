// CockpitComposer — composer claude.ai-style (étape 7).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// Position fixed bottom, au-dessus de la bottom tabbar mobile, avec safe-area.
// Contient :
//   - Une row de pills mentions @agents (scroll horizontal + scroll-snap).
//   - Le shell composer (textarea auto-resize jusqu'à 180 px + toolbar).
//   - Des hints clavier/budget desktop, version condensée mobile.
//
// Le slash menu (popup) sera ajouté à l'étape 8 — pour l'instant, le bouton
// Slash de la toolbar ne fait que pousser le flag store `slashOpen`.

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
import type { Mode } from "./ModeGrid.tsx";
import { SlashMenu, type QuickActionSlug } from "./SlashMenu.tsx";
import { type AgentStatus, StatusDot } from "./StatusDot.tsx";

interface CockpitComposerProps {
  selected: Set<string>;
  onToggleAgent: (id: string) => void;
  composer: string;
  onComposerChange: (value: string) => void;
  composerModel: string;
  currentMode: Mode;
  agents: ReadonlyArray<{ id: string; status: AgentStatus }>;
}

interface PillProps {
  active?: boolean;
  children: React.ReactNode;
  onClick?: () => void;
  status?: AgentStatus;
}

function Pill({ active, children, onClick, status }: PillProps): React.ReactElement {
  return (
    <button
      type="button"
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

export function CockpitComposer({
  selected,
  onToggleAgent,
  composer,
  onComposerChange,
  composerModel,
  currentMode,
  agents,
}: CockpitComposerProps): React.ReactElement {
  const setSlashOpen = useUIStore((s) => s.setSlashOpen);
  const slashOpen = useUIStore((s) => s.slashOpen);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  // Auto-resize : 1 ligne par défaut, jusqu'à 180 px de hauteur.
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
    }
  }, [composer]);

  // Ouverture auto du slash menu quand la valeur commence par "/".
  useEffect(() => {
    if (composer === "/" || composer.startsWith("/ ")) {
      setSlashOpen(true);
    }
  }, [composer, setSlashOpen]);

  // Outside click → ferme le menu. setTimeout 0 pour éviter que le clic
  // d'ouverture (sur le bouton Slash de la toolbar) ne le referme dans la
  // foulée — ce clic remonte sur document après que cet effet s'attache.
  useEffect(() => {
    if (!slashOpen) return;
    const onClick = (e: MouseEvent) => {
      if (
        composerRef.current &&
        !composerRef.current.contains(e.target as Node)
      ) {
        setSlashOpen(false);
      }
    };
    const id = window.setTimeout(
      () => document.addEventListener("click", onClick),
      0,
    );
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("click", onClick);
    };
  }, [slashOpen, setSlashOpen]);

  const applyQuickAction = (slug: QuickActionSlug): void => {
    onComposerChange(`/${slug} `);
    setSlashOpen(false);
    window.setTimeout(() => textareaRef.current?.focus(), 50);
  };

  const trimmed = composer.trim();
  const participantsCount = selected.size;
  const modeLower = currentMode.toLowerCase();

  return (
    <div
      ref={composerRef}
      className="fixed left-0 right-0 z-20 lg:left-[260px]"
      style={{
        bottom: "calc(env(safe-area-inset-bottom) + 56px)",
        background:
          "linear-gradient(to top, var(--bg) 0%, var(--bg) 70%, transparent 100%)",
        paddingTop: 24,
      }}
    >
      <div className="max-w-5xl mx-auto px-3 md:px-12 pb-3 md:pb-4 relative">
        {/* ─── Slash menu (popup au-dessus du composer) ─────────── */}
        <SlashMenu onApply={applyQuickAction} />

        {/* ─── Mentions row ─────────────────────────────────────── */}
        <div
          className="chip-row flex gap-2 overflow-x-auto mask-fade-r pb-2.5"
          style={{ scrollSnapType: "x proximity" }}
        >
          <Pill active>Tous</Pill>
          {agents.map((a) => (
            <Pill
              key={a.id}
              status={a.status}
              active={selected.has(a.id)}
              onClick={() => onToggleAgent(a.id)}
            >
              {a.id}
            </Pill>
          ))}
        </div>

        {/* ─── Composer shell ───────────────────────────────────── */}
        <div
          className="composer-shell rounded-2xl border overflow-hidden"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border-strong)",
          }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={composer}
            onChange={(e) => onComposerChange(e.target.value)}
            onFocus={() => {
              if (composer === "/" || composer.startsWith("/ ")) {
                setSlashOpen(true);
              }
            }}
            placeholder="Écris au conseil… tape / pour les commandes"
            className="w-full bg-transparent resize-none outline-none text-[15px] leading-[1.55] px-4 pt-3.5 pb-2 max-h-[180px]"
            style={{ color: "var(--fg)" }}
          />

          {/* Toolbar bas */}
          <div className="flex items-center justify-between px-2 pb-2 pt-1 gap-2">
            {/* Gauche */}
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift shrink-0"
                style={{ color: "var(--fg-muted)" }}
                aria-label="Joindre"
              >
                <Paperclip className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={() => setSlashOpen(!slashOpen)}
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift shrink-0"
                style={{
                  color: slashOpen ? "var(--primary)" : "var(--fg-muted)",
                  background: slashOpen ? "var(--surface-2)" : "transparent",
                }}
                aria-label="Actions rapides"
                aria-expanded={slashOpen}
              >
                <Slash className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="h-9 inline-flex items-center gap-1.5 px-2.5 rounded-lg ring-primary lift text-[12px] shrink-0"
                style={{ color: "var(--fg-muted)" }}
              >
                <Sparkles className="w-3.5 h-3.5" strokeWidth={1.8} />
                <span className="font-medium">{composerModel}</span>
                <ChevronDown className="w-3 h-3" strokeWidth={1.8} />
              </button>
            </div>

            {/* Droite */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                className="h-9 w-9 grid place-items-center rounded-lg ring-primary lift"
                style={{ color: "var(--fg-muted)" }}
                aria-label="Dicter"
              >
                <Mic className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                disabled={!trimmed}
                className="send-btn h-10 w-10 grid place-items-center rounded-full ring-primary"
                style={{
                  background: trimmed ? "var(--primary)" : "var(--surface-3)",
                  color: trimmed ? "var(--primary-fg)" : "var(--fg-subtle)",
                  transition: "background 180ms var(--ease)",
                }}
                aria-label="Envoyer"
              >
                <ArrowUp className="w-5 h-5 arrow" strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>

        {/* ─── Hints desktop ────────────────────────────────────── */}
        <div
          className="hidden md:flex items-center justify-between mt-2 px-1 text-[11px]"
          style={{ color: "var(--fg-subtle)" }}
        >
          <span className="mono">
            budget jour{" "}
            <span style={{ color: "var(--fg-muted)" }}>$0.000 / $5.00</span> ·{" "}
            {participantsCount} participants · mode {modeLower}
          </span>
          <span>
            <kbd
              className="mono px-1 py-0.5 rounded border"
              style={{ borderColor: "var(--border)" }}
            >
              ↵
            </kbd>{" "}
            envoyer ·{" "}
            <kbd
              className="mono px-1 py-0.5 rounded border"
              style={{ borderColor: "var(--border)" }}
            >
              ⇧↵
            </kbd>{" "}
            nouvelle ligne
          </span>
        </div>

        {/* ─── Hints mobile ─────────────────────────────────────── */}
        <div
          className="md:hidden flex items-center justify-center mt-1.5 text-[10px] mono"
          style={{ color: "var(--fg-subtle)" }}
        >
          {participantsCount} participants · mode {modeLower} · $0.000 / $5.00
        </div>
      </div>
    </div>
  );
}
