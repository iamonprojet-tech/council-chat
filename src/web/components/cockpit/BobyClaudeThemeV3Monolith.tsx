// BobyClaudeThemeV3Monolith — étape 13, diagnostic.
//
// Copie monolithique de docs/boby_claude_theme_v3.jsx, adaptée au strict
// minimum pour passer tsc + verbatimModuleSyntax. Le contenu inline css est
// CONSERVÉ tel quel (potentiellement en conflit avec cockpit.css / styles.css),
// le useEffect d'injection Google Fonts est CONSERVÉ, aucun useState n'est
// remplacé par Zustand. Objectif : comparer pixel à pixel ?v3=monolith vs
// ?v3=1 (CockpitShell découpé) pour localiser les sources de dégradation.

import { useState, useEffect, useRef } from "react";
import type React from "react";
import {
  MessageSquare, Users, Scale, RefreshCcw, Search, BarChart3,
  Sun, Moon, ChevronRight, Plus, Folder, Inbox, Cog,
  Compass, Activity, X, Menu, Paperclip, Mic, ArrowUp, Sparkles,
  Slash, ClipboardList, MessagesSquare, CheckCheck, Calculator,
  ChevronDown,
  type LucideIcon,
} from "lucide-react";

type ModeId = "Direct" | "Groupe" | "Débat" | "Discussion";
type StatusId = "live" | "error" | "idle";
type TabId = "conversations" | "cockpit" | "activity" | "settings";

export default function BobyClaudeThemeV3Monolith(): React.ReactElement {
  const [mode, setMode] = useState<ModeId>("Direct");
  const [selected, setSelected] = useState<Set<string>>(new Set(["Claude", "Codex", "Gemini"]));
  const [dark, setDark] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [convDrawerOpen, setConvDrawerOpen] = useState<boolean>(false);
  const [slashOpen, setSlashOpen] = useState<boolean>(false);
  const [tab, setTab] = useState<TabId>("cockpit");
  const [composer, setComposer] = useState<string>("");
  const [composerModel] = useState<string>("Claude");
  const [project] = useState<string>("inject-proj");
  const [mounted, setMounted] = useState<boolean>(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = "boby-fonts-v3";
    if (!document.getElementById(id)) {
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400;1,6..72,500&family=Geist:wght@300;400;500;600;700&family=Geist+Mono:wght@400;500&display=swap";
      document.head.appendChild(link);
    }
    requestAnimationFrame(() => setMounted(true));
  }, []);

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
  }, [composer]);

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
  }, [slashOpen]);

  const modes: ReadonlyArray<{ id: ModeId; icon: LucideIcon; desc: string }> = [
    { id: "Direct",     icon: MessageSquare, desc: "1-to-1 avec l'IA de ton choix" },
    { id: "Groupe",     icon: Users,         desc: "Chaque IA répond une fois" },
    { id: "Débat",      icon: Scale,         desc: "3 rounds + synthèse" },
    { id: "Discussion", icon: RefreshCcw,    desc: "Les IA dialoguent en boucle" },
  ];

  const agents: ReadonlyArray<{ id: string; role: string; status: StatusId; cost: string; tier: string }> = [
    { id: "Claude",     role: "Raisonnement & écriture longue", status: "live",  cost: "$0.000", tier: "stable" },
    { id: "Codex",      role: "Code & refactor",                status: "live",  cost: "$0.000", tier: "stable" },
    { id: "Gemini",     role: "Multimodal & search ancré",      status: "live",  cost: "$0.000", tier: "stable" },
    { id: "Kimi",       role: "Contexte ultra-long",            status: "error", cost: "$0.000", tier: "erreur" },
    { id: "Ollama",     role: "Local · llama3.2",               status: "error", cost: "$0.000", tier: "erreur" },
    { id: "DeepSeek",   role: "Local · math & code",            status: "error", cost: "$0.000", tier: "erreur" },
    { id: "Perplexity", role: "Recherche temps réel",           status: "idle",  cost: "$0.000", tier: "stable" },
    { id: "Mock",       role: "Test sans coût",                 status: "live",  cost: "$0.000", tier: "stable" },
  ];

  const conversations: ReadonlyArray<{ group: string; items: ReadonlyArray<{ id: number; title: string; mode: string; meta: string; active?: boolean }> }> = [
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

  const quickActions: ReadonlyArray<{ id: string; icon: LucideIcon; label: string; desc: string }> = [
    { id: "work-order",   icon: ClipboardList,  label: "Work Order",     desc: "Brief structuré multi-étapes" },
    { id: "new-chat",     icon: MessagesSquare, label: "Nouveau Chat",   desc: "Démarre une conversation propre" },
    { id: "auto-verif",   icon: CheckCheck,     label: "Auto-vérif",     desc: "Vérifier les claims avant envoi" },
    { id: "estimate",     icon: Calculator,     label: "Estimer coût",   desc: "Tokens × prix par participant" },
  ];

  const toggleAgent = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const applyQuickAction = (id: string): void => {
    const a = quickActions.find((x) => x.id === id);
    if (a) setComposer(`/${a.label.toLowerCase().replace(/\s+/g, "-")} `);
    setSlashOpen(false);
    window.setTimeout(() => textareaRef.current?.focus(), 50);
  };

  const css = `
    .boby-root {
      --bg:        ${dark ? "oklch(0.205 0.005 75)" : "oklch(0.976 0.018 80)"};
      --surface:   ${dark ? "oklch(0.235 0.006 75)" : "oklch(0.992 0.008 80)"};
      --surface-2: ${dark ? "oklch(0.270 0.008 75)" : "oklch(0.955 0.018 80)"};
      --surface-3: ${dark ? "oklch(0.300 0.009 75)" : "oklch(0.930 0.020 75)"};
      --fg:        ${dark ? "oklch(0.945 0.018 80)" : "oklch(0.225 0.020 60)"};
      --fg-muted:  ${dark ? "oklch(0.700 0.012 75)" : "oklch(0.480 0.020 60)"};
      --fg-subtle: ${dark ? "oklch(0.520 0.010 75)" : "oklch(0.625 0.014 60)"};
      --border:    ${dark ? "oklch(0.320 0.010 75)" : "oklch(0.895 0.014 70)"};
      --border-strong: ${dark ? "oklch(0.400 0.012 75)" : "oklch(0.770 0.020 65)"};
      --primary:   ${dark ? "oklch(0.720 0.140 45)" : "oklch(0.595 0.155 42)"};
      --primary-hover: ${dark ? "oklch(0.760 0.150 45)" : "oklch(0.545 0.165 42)"};
      --primary-fg:${dark ? "oklch(0.150 0.020 60)" : "oklch(0.988 0.010 80)"};
      --success:   ${dark ? "oklch(0.720 0.110 150)" : "oklch(0.490 0.110 150)"};
      --danger:    ${dark ? "oklch(0.700 0.150 30)" : "oklch(0.555 0.180 25)"};
      --idle:      ${dark ? "oklch(0.600 0.020 75)" : "oklch(0.620 0.020 60)"};
      --serif: 'Newsreader', 'Iowan Old Style', Palatino, serif;
      --sans:  'Geist', 'Inter', -apple-system, system-ui, sans-serif;
      --mono:  'Geist Mono', ui-monospace, 'SF Mono', monospace;
      --ease:  cubic-bezier(0.32, 0.72, 0, 1);
      background: var(--bg);
      color: var(--fg);
      font-family: var(--sans);
      font-feature-settings: "ss01", "cv11";
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
    }
    .boby-root .serif { font-family: var(--serif); font-feature-settings: "liga","kern"; letter-spacing: -0.012em; }
    .boby-root .mono  { font-family: var(--mono);  font-variant-numeric: tabular-nums; }
    .boby-root .ring-primary:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; border-radius: 8px; }

    .boby-root .scrollbar-thin::-webkit-scrollbar { height: 4px; width: 4px; }
    .boby-root .scrollbar-thin::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }
    .boby-root .scrollbar-thin::-webkit-scrollbar-track { background: transparent; }
    .boby-root .mask-fade-r { mask-image: linear-gradient(to right, black 80%, transparent 100%); -webkit-mask-image: linear-gradient(to right, black 80%, transparent 100%); }

    .boby-root .pulse-dot { animation: bb-pulse 2.2s ease-in-out infinite; }
    @keyframes bb-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50%      { opacity: 0.5; transform: scale(0.82); }
    }

    .boby-root .stagger {
      opacity: 0;
      transform: translateY(6px);
      transition: opacity 460ms var(--ease), transform 460ms var(--ease);
    }
    .boby-root.mounted .stagger { opacity: 1; transform: translateY(0); }
    .boby-root .stagger.d1 { transition-delay: 0ms; }
    .boby-root .stagger.d2 { transition-delay: 50ms; }
    .boby-root .stagger.d3 { transition-delay: 100ms; }
    .boby-root .stagger.d4 { transition-delay: 150ms; }
    .boby-root .stagger.d5 { transition-delay: 200ms; }

    .boby-root .lift {
      transition: transform 200ms var(--ease), border-color 200ms var(--ease), background 180ms var(--ease);
    }
    .boby-root .lift:hover { transform: translateY(-1px); border-color: var(--border-strong); }
    .boby-root .lift:active { transform: translateY(0); }

    .boby-root .drawer-r { transform: translateX(100%); transition: transform 300ms var(--ease); }
    .boby-root .drawer-r.open { transform: translateX(0); }
    .boby-root .drawer-l { transform: translateX(-100%); transition: transform 300ms var(--ease); }
    .boby-root .drawer-l.open { transform: translateX(0); }
    .boby-root .scrim { background: rgba(0,0,0,0); transition: background 280ms var(--ease); }
    .boby-root .scrim.open { background: rgba(0,0,0,0.42); }

    .boby-root .composer-shell {
      transition: border-color 180ms var(--ease), box-shadow 180ms var(--ease);
    }
    .boby-root .composer-shell:focus-within {
      border-color: var(--fg-muted);
      box-shadow: 0 0 0 1px var(--fg-muted);
    }

    .boby-root textarea { font-family: var(--sans); }
    .boby-root textarea::placeholder { color: var(--fg-subtle); }
    .boby-root textarea:disabled { opacity: 0.5; }

    .boby-root .mode-active { box-shadow: inset 0 0 0 1px var(--primary); }

    .boby-root .tab-active::before {
      content: ''; position: absolute; top: 0; left: 50%;
      transform: translateX(-50%); width: 24px; height: 2px;
      background: var(--primary); border-radius: 0 0 2px 2px;
    }

    .boby-root .send-btn .arrow { transition: transform 180ms var(--ease); }
    .boby-root .send-btn:hover:not(:disabled) { background: var(--primary-hover); }
    .boby-root .send-btn:hover:not(:disabled) .arrow { transform: translateY(-1px); }
    .boby-root .send-btn:disabled { opacity: 0.4; cursor: not-allowed; }

    .boby-root .slash-menu {
      opacity: 0;
      transform: translateY(6px) scale(0.98);
      pointer-events: none;
      transition: opacity 200ms var(--ease), transform 220ms var(--ease);
    }
    .boby-root .slash-menu.open {
      opacity: 1;
      transform: translateY(0) scale(1);
      pointer-events: auto;
    }
    .boby-root .slash-item { transition: background 140ms var(--ease); }
    .boby-root .slash-item:hover { background: var(--surface-2); }

    .boby-root .chip-row { scrollbar-width: none; }
    .boby-root .chip-row::-webkit-scrollbar { display: none; }
  `;

  const StatusDot = ({ status }: { status: StatusId }): React.ReactElement => {
    const color = status === "live" ? "var(--success)" : status === "error" ? "var(--danger)" : "var(--idle)";
    return (
      <span
        className={`inline-block w-1.5 h-1.5 rounded-full ${status === "live" ? "pulse-dot" : ""}`}
        style={{ background: color }}
      />
    );
  };

  const Pill = ({ active, children, onClick, status }: { active?: boolean; children: React.ReactNode; onClick?: () => void; status?: StatusId }): React.ReactElement => (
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

  // ─── Header ────────────────────────────────────────────────────────
  const Header = (): React.ReactElement => (
    <header
      className="sticky top-0 z-30 backdrop-blur-md border-b"
      style={{ background: "color-mix(in oklch, var(--bg) 88%, transparent)", borderColor: "var(--border)" }}
    >
      <div className="flex items-center gap-1.5 h-14 px-3 md:px-6">
        <button
          onClick={() => setConvDrawerOpen(true)}
          className="lg:hidden p-2 -ml-1 rounded-md ring-primary"
          style={{ color: "var(--fg-muted)" }}
          aria-label="Menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-7 h-7 rounded-md grid place-items-center shrink-0"
            style={{ background: "var(--primary)", color: "var(--primary-fg)" }}
          >
            <span className="serif text-base font-semibold leading-none">b</span>
          </div>
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="serif text-[15px] font-semibold tracking-tight">boby</span>
            <span style={{ color: "var(--fg-subtle)" }} className="text-xs hidden sm:inline">/</span>
            <span style={{ color: "var(--fg-muted)" }} className="text-xs truncate hidden sm:inline">{project}</span>
            <span style={{ color: "var(--fg-subtle)" }} className="text-xs hidden sm:inline">/</span>
            <span className="text-[10px] mono font-medium uppercase tracking-[0.14em] hidden sm:inline" style={{ color: "var(--primary)" }}>{mode.toLowerCase()}</span>
          </div>
        </div>

        <div
          className="hidden md:flex items-center gap-2 flex-1 max-w-md mx-auto h-9 px-3 rounded-md border"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <Search className="w-3.5 h-3.5" style={{ color: "var(--fg-subtle)" }} />
          <input className="bg-transparent flex-1 text-[13px] outline-none" placeholder="Rechercher…" />
          <kbd className="text-[10px] mono px-1.5 py-0.5 rounded border" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>⌘K</kbd>
        </div>

        <div className="ml-auto flex items-center gap-0.5">
          <button className="md:hidden p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Rechercher">
            <Search className="w-5 h-5" strokeWidth={1.8} />
          </button>
          <button onClick={() => setDrawerOpen(true)} className="md:hidden p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Stats">
            <BarChart3 className="w-5 h-5" strokeWidth={1.8} />
          </button>
          <button onClick={() => setDark((d) => !d)} className="p-2 rounded-md ring-primary" style={{ color: "var(--fg-muted)" }} aria-label="Thème">
            {dark ? <Sun className="w-[18px] h-[18px]" strokeWidth={1.8} /> : <Moon className="w-[18px] h-[18px]" strokeWidth={1.8} />}
          </button>
          <div className="hidden md:flex items-center gap-4 ml-2 pl-3 border-l" style={{ borderColor: "var(--border)" }}>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>tokens</div>
              <div className="text-[13px] mono leading-tight">0</div>
            </div>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>session</div>
              <div className="text-[13px] mono leading-tight">$0.000</div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );

  // ─── Sidebar Conversations + Projets ───────────────────────────────
  const ConversationsList = (): React.ReactElement => (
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

  // ─── System Panel ─────────────────────────────────────────────────
  const SystemPanel = (): React.ReactElement => (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 h-12 border-b" style={{ borderColor: "var(--border)" }}>
        <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>System</span>
        <StatusDot status="live" />
      </div>

      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center gap-4">
          <svg viewBox="0 0 64 64" className="w-16 h-16 -rotate-90 shrink-0">
            <circle cx="32" cy="32" r="26" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
            <circle cx="32" cy="32" r="26" fill="none" stroke="var(--primary)" strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={`${0.5 * 2 * Math.PI * 26} ${2 * Math.PI * 26}`}
              style={{ transition: "stroke-dasharray 600ms var(--ease)" }} />
          </svg>
          <div>
            <div className="serif text-3xl font-medium leading-none">50<span style={{ color: "var(--fg-subtle)" }} className="text-xl">%</span></div>
            <div className="text-[10px] uppercase tracking-[0.16em] mt-1.5" style={{ color: "var(--fg-muted)" }}>santé</div>
          </div>
        </div>
        <dl className="mt-5 space-y-2.5 text-[13px]">
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>Agents OK</dt><dd className="mono">4 / 8</dd></div>
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>WebSocket</dt><dd className="mono" style={{ color: "var(--success)" }}>live</dd></div>
          <div className="flex justify-between"><dt style={{ color: "var(--fg-muted)" }}>Keychain</dt><dd className="mono">actif</dd></div>
        </dl>
      </div>

      <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Activity</span>
          <span className="mono text-[11px]" style={{ color: "var(--fg-subtle)" }}>0</span>
        </div>
        <p className="text-[13px] italic leading-relaxed" style={{ color: "var(--fg-subtle)" }}>Aucune activité — démarre une conversation.</p>
      </div>

      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Usage 7j</span>
          <span className="serif text-base">$3.66</span>
        </div>
        <div className="flex items-end gap-1.5 h-14">
          {[0.3, 0.5, 0.4, 0.7, 0.6, 0.85, 1].map((h, i) => (
            <div key={i} className="flex-1 rounded-sm"
              style={{
                background: i === 6 ? "var(--primary)" : "var(--surface-3)",
                height: `${h * 100}%`,
                transition: "height 600ms var(--ease)",
                transitionDelay: `${i * 40}ms`,
              }} />
          ))}
        </div>
        <div className="flex justify-between mt-2 mono text-[10px]" style={{ color: "var(--fg-subtle)" }}>
          {["-6","-5","-4","-3","-2","-1","auj."].map((d) => <span key={d}>{d}</span>)}
        </div>
      </div>
    </div>
  );

  // ─── Composer (claude.ai final + slash menu) ──────────────────────
  const Composer = (): React.ReactElement => (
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
                  onClick={() => applyQuickAction(a.id)}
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

        {/* Mentions row */}
        <div className="chip-row flex gap-2 overflow-x-auto mask-fade-r pb-2.5" style={{ scrollSnapType: "x proximity" }}>
          <Pill active>Tous</Pill>
          {agents.map((a) => (
            <Pill key={a.id} status={a.status} active={selected.has(a.id)} onClick={() => toggleAgent(a.id)}>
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
            onChange={(e) => setComposer(e.target.value)}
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
                onClick={() => setSlashOpen((o) => !o)}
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

  // ─── Main ─────────────────────────────────────────────────────────
  return (
    <div className={`boby-root ${mounted ? "mounted" : ""}`}>
      <style>{css}</style>

      <Header />

      <div className="flex">
        <aside
          className="hidden lg:flex w-[260px] shrink-0 border-r flex-col"
          style={{ borderColor: "var(--border)", height: "calc(100vh - 56px)", position: "sticky", top: 56 }}
        >
          <ConversationsList />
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
                centre de commande
              </p>
              <p className="mt-4 md:mt-6 text-[14px] md:text-[17px] leading-[1.55] max-w-xl" style={{ color: "var(--fg-muted)" }}>
                Pilote tes agents depuis un seul cockpit. Active des participants, choisis un mode, lance le débat.
              </p>
            </div>

            <section className="mb-8 md:mb-11 stagger d3">
              <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3.5" style={{ color: "var(--fg-muted)" }}>Mode de session</h2>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 md:gap-3">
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

            <section className="stagger d4">
              <div className="flex items-end justify-between mb-3.5">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>Agents</h2>
                  <span className="mono text-[10px] px-1.5 py-0.5 rounded" style={{ background: "var(--surface-2)", color: "var(--fg-muted)" }}>
                    {[...selected].length}/8
                  </span>
                </div>
                <button className="text-[12px] underline-offset-4 hover:underline" style={{ color: "var(--primary)" }}>
                  tout sélectionner
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 md:gap-3">
                {agents.slice(0, 6).map((a) => {
                  const active = selected.has(a.id);
                  return (
                    <button
                      key={a.id}
                      onClick={() => toggleAgent(a.id)}
                      className="text-left p-3.5 md:p-4 rounded-xl border ring-primary lift"
                      style={{
                        background: active ? "var(--surface)" : "transparent",
                        borderColor: active ? "var(--primary)" : "var(--border)",
                        opacity: a.status === "error" ? 0.7 : 1,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg grid place-items-center shrink-0 mono text-[11px] font-semibold"
                            style={{ background: "var(--surface-2)", color: "var(--fg)" }}>
                            {a.id.slice(0, 2).toUpperCase()}
                          </div>
                          <div className="serif text-[15px] font-medium truncate">{a.id}</div>
                        </div>
                        <span
                          className="shrink-0 inline-flex items-center gap-1 text-[9px] uppercase tracking-[0.14em] mono px-1.5 py-0.5 rounded"
                          style={{
                            color: a.status === "live" ? "var(--success)" : a.status === "error" ? "var(--danger)" : "var(--idle)",
                            background: "var(--surface-2)",
                          }}
                        >
                          <StatusDot status={a.status} />
                          {a.status === "live" ? "live" : a.status === "error" ? "err" : "idle"}
                        </span>
                      </div>
                      <p className="text-[12px] leading-[1.4] mb-2.5" style={{ color: "var(--fg-muted)" }}>{a.role}</p>
                      <div className="pt-2.5 border-t flex items-center justify-between" style={{ borderColor: "var(--border)" }}>
                        <span className="mono text-[11px]" style={{ color: "var(--fg-muted)" }}>{a.cost}</span>
                        <span className="text-[10px] uppercase tracking-[0.14em] mono" style={{ color: "var(--fg-subtle)" }}>{a.tier}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        </main>

        <aside
          className="hidden md:flex w-[280px] xl:w-[320px] shrink-0 border-l flex-col"
          style={{ borderColor: "var(--border)", height: "calc(100vh - 56px)", position: "sticky", top: 56 }}
        >
          <SystemPanel />
        </aside>
      </div>

      <Composer />

      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t flex"
        style={{
          background: "color-mix(in oklch, var(--bg) 96%, transparent)",
          backdropFilter: "blur(10px)",
          borderColor: "var(--border)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {([
          { id: "conversations" as TabId, icon: Inbox,    label: "Conv." },
          { id: "cockpit" as TabId,       icon: Compass,  label: "Cockpit" },
          { id: "activity" as TabId,      icon: Activity, label: "Activité" },
          { id: "settings" as TabId,      icon: Cog,      label: "Réglages" },
        ]).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id);
                if (t.id === "conversations") setConvDrawerOpen(true);
                if (t.id === "activity") setDrawerOpen(true);
              }}
              className={`flex-1 relative flex flex-col items-center justify-center gap-1 h-14 ring-primary ${active ? "tab-active" : ""}`}
              style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }}
            >
              <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.6} />
              <span className="text-[10px] font-medium">{t.label}</span>
            </button>
          );
        })}
      </nav>

      <div className={`lg:hidden fixed inset-0 z-40 ${convDrawerOpen ? "" : "pointer-events-none"}`}>
        <div className={`absolute inset-0 scrim ${convDrawerOpen ? "open" : ""}`} onClick={() => setConvDrawerOpen(false)} />
        <aside className={`absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] drawer-l ${convDrawerOpen ? "open" : ""} flex flex-col`} style={{ background: "var(--bg)" }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: "var(--border)" }}>
            <span className="serif text-base font-semibold">Conversations</span>
            <button onClick={() => setConvDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><ConversationsList /></div>
        </aside>
      </div>

      <div className={`md:hidden fixed inset-0 z-40 ${drawerOpen ? "" : "pointer-events-none"}`}>
        <div className={`absolute inset-0 scrim ${drawerOpen ? "open" : ""}`} onClick={() => setDrawerOpen(false)} />
        <aside className={`absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] drawer-r ${drawerOpen ? "open" : ""} flex flex-col`} style={{ background: "var(--bg)" }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: "var(--border)" }}>
            <span className="serif text-base font-semibold">System</span>
            <button onClick={() => setDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><SystemPanel /></div>
        </aside>
      </div>
    </div>
  );
}
