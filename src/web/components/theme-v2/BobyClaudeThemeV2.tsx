// @ts-nocheck
// Mockup UI v2 généré via Claude.ai par Bibi. Importé tel quel pour démo
// visuelle via la route hash #theme-v2 (cf main.tsx). Pas connecté au
// store réel — toutes les données sont mockées en local au composant.
//
// TODO progressif : refacto par section (Header, ConversationsList,
// SystemPanel, Composer) en composants typés + branchés au store
// Zustand de PR #48 + lib/api.ts pour les vraies données.
//
// Why @ts-nocheck : le fichier source est un mockup avec inline styles
// CSS-in-JS, refs sans types et callbacks non typés. On évite de réécrire
// tout pour la démo et on tape progressivement à la refacto.

import { useEffect, useRef, useState } from 'react';
import {
  MessageSquare, Users, Scale, RefreshCcw, Search, BarChart3,
  Sun, Moon, ChevronRight, Plus, Folder, Inbox, Cog,
  Compass, Activity, X, Menu, Paperclip, Mic, ArrowUp, Sparkles
} from 'lucide-react';

export default function BobyClaudeThemeV2() {
  const [mode, setMode] = useState('Direct');
  const [selected, setSelected] = useState(new Set(['Claude', 'Codex', 'Gemini']));
  const [dark, setDark] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [convDrawerOpen, setConvDrawerOpen] = useState(false);
  const [tab, setTab] = useState('cockpit');
  const [composer, setComposer] = useState('');
  const [composerModel, setComposerModel] = useState('Claude');
  const [mounted, setMounted] = useState(false);
  const textareaRef = useRef(null);

  useEffect(() => {
    const id = 'boby-fonts-v2';
    if (!document.getElementById(id)) {
      const link = document.createElement('link');
      link.id = id;
      link.rel = 'stylesheet';
      link.href = 'https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;0,6..72,700;1,6..72,400;1,6..72,500&family=Geist:wght@300;400;500;600;700&family=Geist+Mono:wght@400;500&display=swap';
      document.head.appendChild(link);
    }
    // Trigger stagger entrance
    requestAnimationFrame(() => setMounted(true));
  }, []);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + 'px';
    }
  }, [composer]);

  const modes = [
    { id: 'Direct',     icon: MessageSquare, desc: "Dialogue 1-to-1 avec l'IA de ton choix" },
    { id: 'Groupe',     icon: Users,         desc: 'Chaque IA répond une fois à ton prompt' },
    { id: 'Débat',      icon: Scale,         desc: '3 rounds contradictoires + synthèse' },
    { id: 'Discussion', icon: RefreshCcw,    desc: 'Les IA dialoguent entre elles en boucle' },
  ];

  const agents = [
    { id: 'Claude',     role: 'Raisonnement & écriture longue', status: 'live',   cli: 'CLI claude disponible',           cost: '$0.000', tier: 'stable' },
    { id: 'Codex',      role: 'Code & refactor',                status: 'live',   cli: 'CLI codex disponible (sandbox)',  cost: '$0.000', tier: 'stable' },
    { id: 'Gemini',     role: 'Multimodal & search ancré',      status: 'live',   cli: 'CLI gemini disponible',           cost: '$0.000', tier: 'stable' },
    { id: 'Kimi',       role: 'Contexte ultra-long',            status: 'error',  cli: 'API key manquante',                cost: '$0.000', tier: 'erreur' },
    { id: 'Ollama',     role: 'Local — llama3.2',               status: 'error',  cli: 'Service local hors ligne',         cost: '$0.000', tier: 'erreur' },
    { id: 'DeepSeek',   role: 'Local — math & code',            status: 'error',  cli: 'Service local hors ligne',         cost: '$0.000', tier: 'erreur' },
    { id: 'Perplexity', role: 'Recherche temps réel',           status: 'idle',   cli: 'CLI prêt',                          cost: '$0.000', tier: 'stable' },
    { id: 'Mock',       role: 'Test sans coût',                 status: 'live',   cli: 'Toujours disponible',               cost: '$0.000', tier: 'stable' },
  ];

  // Conversations groupées par date (style claude.ai)
  const conversations = [
    { group: "Aujourd'hui", items: [
      { id: 1, title: 'Conseil — inject-proj',          mode: 'Direct',  meta: 'il y a 2 min', active: true },
      { id: 2, title: 'Refonte UI — étapes 1 à 4',       mode: 'Débat',   meta: 'il y a 1 h' },
    ]},
    { group: 'Hier', items: [
      { id: 3, title: 'Audit FEC SASU — Q1 2026',        mode: 'Groupe',  meta: '15:42' },
      { id: 4, title: 'Hardware H100 vs A100 pour MoE',  mode: 'Direct',  meta: '11:08' },
    ]},
    { group: '7 derniers jours', items: [
      { id: 5, title: 'Caméléon — pricing onprem PME',   mode: 'Débat',   meta: 'lun.' },
      { id: 6, title: 'CrewAI vs autogen pour orchestr.', mode: 'Discussion', meta: 'dim.' },
    ]},
    { group: 'Plus ancien', items: [
      { id: 7, title: 'BRIKQ — keywords Etsy FR',        mode: 'Direct',  meta: 'mai' },
    ]},
  ];

  const toggleAgent = (id) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const css = `
    .boby-root {
      --bg:        ${dark ? 'oklch(0.205 0.005 75)' : 'oklch(0.974 0.018 80)'};
      --surface:   ${dark ? 'oklch(0.235 0.006 75)' : 'oklch(0.987 0.010 80)'};
      --surface-2: ${dark ? 'oklch(0.270 0.008 75)' : 'oklch(0.955 0.018 80)'};
      --surface-3: ${dark ? 'oklch(0.300 0.009 75)' : 'oklch(0.935 0.020 75)'};
      --fg:        ${dark ? 'oklch(0.945 0.018 80)' : 'oklch(0.225 0.020 60)'};
      --fg-muted:  ${dark ? 'oklch(0.700 0.012 75)' : 'oklch(0.480 0.020 60)'};
      --fg-subtle: ${dark ? 'oklch(0.520 0.010 75)' : 'oklch(0.620 0.014 60)'};
      --border:    ${dark ? 'oklch(0.320 0.010 75)' : 'oklch(0.890 0.014 70)'};
      --border-strong: ${dark ? 'oklch(0.400 0.012 75)' : 'oklch(0.790 0.018 65)'};
      --primary:   ${dark ? 'oklch(0.720 0.140 45)' : 'oklch(0.605 0.150 42)'};
      --primary-hover: ${dark ? 'oklch(0.760 0.150 45)' : 'oklch(0.555 0.160 42)'};
      --primary-fg:${dark ? 'oklch(0.150 0.020 60)' : 'oklch(0.985 0.010 80)'};
      --success:   ${dark ? 'oklch(0.720 0.110 150)' : 'oklch(0.500 0.110 150)'};
      --danger:    ${dark ? 'oklch(0.700 0.150 30)' : 'oklch(0.550 0.180 25)'};
      --idle:      ${dark ? 'oklch(0.600 0.020 75)' : 'oklch(0.620 0.020 60)'};
      --serif: 'Newsreader', 'Iowan Old Style', Palatino, serif;
      --sans:  'Geist', 'Inter', -apple-system, system-ui, sans-serif;
      --mono:  'Geist Mono', ui-monospace, 'SF Mono', monospace;
      --ease:  cubic-bezier(0.32, 0.72, 0, 1);
      background: var(--bg);
      color: var(--fg);
      font-family: var(--sans);
      font-feature-settings: "ss01", "cv11";
      min-height: 100vh;
    }
    .boby-root .serif { font-family: var(--serif); font-feature-settings: "liga","kern"; letter-spacing: -0.012em; }
    .boby-root .mono  { font-family: var(--mono);  font-variant-numeric: tabular-nums; }
    .boby-root .ring-primary:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; border-radius: 6px; }

    .boby-root .scrollbar-thin::-webkit-scrollbar { height: 4px; width: 4px; }
    .boby-root .scrollbar-thin::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }
    .boby-root .scrollbar-thin::-webkit-scrollbar-track { background: transparent; }
    .boby-root .mask-fade-r { mask-image: linear-gradient(to right, black 82%, transparent 100%); -webkit-mask-image: linear-gradient(to right, black 82%, transparent 100%); }

    .boby-root .pulse-dot { animation: bb-pulse 2s ease-in-out infinite; }
    @keyframes bb-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50%      { opacity: 0.55; transform: scale(0.85); }
    }

    /* Stagger entrance — Motion-translation friendly */
    .boby-root .stagger {
      opacity: 0;
      transform: translateY(8px);
      transition: opacity 460ms var(--ease), transform 460ms var(--ease);
    }
    .boby-root.mounted .stagger { opacity: 1; transform: translateY(0); }
    .boby-root .stagger.d1 { transition-delay: 0ms; }
    .boby-root .stagger.d2 { transition-delay: 60ms; }
    .boby-root .stagger.d3 { transition-delay: 120ms; }
    .boby-root .stagger.d4 { transition-delay: 180ms; }
    .boby-root .stagger.d5 { transition-delay: 240ms; }
    .boby-root .stagger.d6 { transition-delay: 300ms; }

    /* Hover lift sur agents */
    .boby-root .lift {
      transition: transform 200ms var(--ease), border-color 200ms var(--ease), background 200ms var(--ease), box-shadow 200ms var(--ease);
    }
    .boby-root .lift:hover {
      transform: translateY(-1px);
      border-color: var(--border-strong);
    }
    .boby-root .lift:active { transform: translateY(0); }

    /* Drawer slide */
    .boby-root .drawer-r { transform: translateX(100%); transition: transform 280ms var(--ease); }
    .boby-root .drawer-r.open { transform: translateX(0); }
    .boby-root .drawer-l { transform: translateX(-100%); transition: transform 280ms var(--ease); }
    .boby-root .drawer-l.open { transform: translateX(0); }
    .boby-root .scrim { background: rgba(0,0,0,0); transition: background 260ms var(--ease); }
    .boby-root .scrim.open { background: rgba(0,0,0,0.42); }

    /* Composer focus state */
    .boby-root .composer-shell {
      transition: border-color 180ms var(--ease), box-shadow 180ms var(--ease);
    }
    .boby-root .composer-shell:focus-within {
      border-color: var(--fg-muted);
      box-shadow: 0 0 0 1px var(--fg-muted);
    }

    .boby-root textarea { font-family: var(--sans); }
    .boby-root textarea::placeholder { color: var(--fg-subtle); }

    /* Active mode card subtle inset */
    .boby-root .mode-active {
      box-shadow: inset 0 0 0 1px var(--primary);
    }

    /* Tab indicator */
    .boby-root .tab-active::before {
      content: '';
      position: absolute;
      top: 0; left: 50%;
      transform: translateX(-50%);
      width: 28px; height: 2px;
      background: var(--primary);
      border-radius: 0 0 2px 2px;
    }

    /* Send button arrow rotation on hover */
    .boby-root .send-btn .arrow { transition: transform 200ms var(--ease); }
    .boby-root .send-btn:hover:not(:disabled) .arrow { transform: translateY(-1px); }
    .boby-root .send-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  `;

  const StatusDot = ({ status }) => {
    const color = status === 'live' ? 'var(--success)' : status === 'error' ? 'var(--danger)' : 'var(--idle)';
    return (
      <span
        className={`inline-block w-1.5 h-1.5 rounded-full ${status === 'live' ? 'pulse-dot' : ''}`}
        style={{ background: color }}
      />
    );
  };

  const Pill = ({ active, children, onClick, status }) => (
    <button
      onClick={onClick}
      className="shrink-0 inline-flex items-center gap-1.5 px-3 h-9 rounded-full text-[13px] font-medium border ring-primary lift"
      style={{
        background: active ? 'var(--surface)' : 'transparent',
        borderColor: active ? 'var(--primary)' : 'var(--border)',
        color: active ? 'var(--fg)' : 'var(--fg-muted)',
        scrollSnapAlign: 'start',
      }}
    >
      {status && <StatusDot status={status} />}
      <span>@{children}</span>
    </button>
  );

  // ─── Header ────────────────────────────────────────────────────────
  const Header = () => (
    <header
      className="sticky top-0 z-30 backdrop-blur-md border-b"
      style={{ background: 'color-mix(in oklch, var(--bg) 86%, transparent)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-center gap-2 h-14 px-3 md:px-6">
        <button
          onClick={() => setConvDrawerOpen(true)}
          className="lg:hidden p-2 -ml-2 rounded-md ring-primary"
          style={{ color: 'var(--fg-muted)' }}
          aria-label="Conversations"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-7 h-7 rounded-md grid place-items-center shrink-0"
            style={{ background: 'var(--primary)', color: 'var(--primary-fg)' }}
          >
            <span className="serif text-base font-semibold leading-none">b</span>
          </div>
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="serif text-[15px] font-semibold tracking-tight">boby</span>
            <span style={{ color: 'var(--fg-subtle)' }} className="text-xs hidden sm:inline">/</span>
            <span style={{ color: 'var(--fg-muted)' }} className="text-xs truncate hidden sm:inline">inject-proj</span>
            <span style={{ color: 'var(--fg-subtle)' }} className="text-xs hidden sm:inline">/</span>
            <span className="text-[10px] mono font-medium uppercase tracking-[0.14em] hidden sm:inline" style={{ color: 'var(--primary)' }}>direct</span>
          </div>
        </div>

        <div
          className="hidden md:flex items-center gap-2 flex-1 max-w-md mx-auto h-9 px-3 rounded-md border"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <Search className="w-3.5 h-3.5" style={{ color: 'var(--fg-subtle)' }} />
          <input
            className="bg-transparent flex-1 text-[13px] outline-none"
            placeholder="Rechercher projets, conversations, agents…"
          />
          <kbd className="text-[10px] mono px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--fg-subtle)' }}>⌘K</kbd>
        </div>

        <div className="ml-auto flex items-center gap-0.5">
          <button className="md:hidden p-2 rounded-md ring-primary" style={{ color: 'var(--fg-muted)' }} aria-label="Rechercher">
            <Search className="w-5 h-5" />
          </button>
          <button onClick={() => setDrawerOpen(true)} className="md:hidden p-2 rounded-md ring-primary" style={{ color: 'var(--fg-muted)' }} aria-label="Stats">
            <BarChart3 className="w-5 h-5" />
          </button>
          <button onClick={() => setDark(d => !d)} className="p-2 rounded-md ring-primary" style={{ color: 'var(--fg-muted)' }} aria-label="Thème">
            {dark ? <Sun className="w-4.5 h-4.5" /> : <Moon className="w-4.5 h-4.5" />}
          </button>
          <div className="hidden md:flex items-center gap-4 ml-2 pl-3 border-l" style={{ borderColor: 'var(--border)' }}>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>tokens</div>
              <div className="text-[13px] mono leading-tight">0</div>
            </div>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>session</div>
              <div className="text-[13px] mono leading-tight">$0.000</div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );

  // ─── Conversations groupées par date ───────────────────────────────
  const ConversationsList = () => (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 h-12 border-b" style={{ borderColor: 'var(--border)' }}>
        <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>Conversations</span>
        <button className="p-1 rounded ring-primary lift" style={{ color: 'var(--fg-muted)' }} aria-label="Nouveau">
          <Plus className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-3">
        {conversations.map((group, gi) => (
          <div key={group.group} className={gi > 0 ? 'mt-5' : ''}>
            <div
              className="px-2.5 mb-1.5 text-[10px] uppercase tracking-[0.16em] font-medium"
              style={{ color: 'var(--fg-subtle)' }}
            >
              {group.group}
            </div>
            {group.items.map(conv => (
              <button
                key={conv.id}
                className="w-full text-left px-2.5 py-2 rounded-md ring-primary group"
                style={{
                  background: conv.active ? 'var(--surface-2)' : 'transparent',
                  transition: 'background 160ms var(--ease)',
                }}
                onMouseEnter={e => { if (!conv.active) e.currentTarget.style.background = 'var(--surface-2)'; }}
                onMouseLeave={e => { if (!conv.active) e.currentTarget.style.background = 'transparent'; }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13px] truncate" style={{ fontWeight: conv.active ? 500 : 400 }}>
                    {conv.title}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-0.5 ml-0">
                  <span className="text-[10px] mono uppercase tracking-wider" style={{ color: 'var(--fg-subtle)' }}>{conv.mode}</span>
                  <span style={{ color: 'var(--fg-subtle)' }} className="text-[10px]">·</span>
                  <span className="text-[10px]" style={{ color: 'var(--fg-subtle)' }}>{conv.meta}</span>
                </div>
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="border-t p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="text-[10px] uppercase tracking-[0.16em] font-medium px-2.5 py-1.5" style={{ color: 'var(--fg-subtle)' }}>Mode</div>
        {modes.map(m => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className="w-full flex items-center gap-2 px-2.5 h-9 rounded-md text-[13px] ring-primary"
              style={{
                background: active ? 'var(--surface-2)' : 'transparent',
                color: active ? 'var(--fg)' : 'var(--fg-muted)',
                fontWeight: active ? 500 : 400,
                transition: 'background 160ms var(--ease)',
              }}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{m.id}</span>
              {active && <ChevronRight className="w-3.5 h-3.5 ml-auto" style={{ color: 'var(--primary)' }} />}
            </button>
          );
        })}
      </div>
    </div>
  );

  // ─── System panel ─────────────────────────────────────────────────
  const SystemPanel = () => (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 h-12 border-b" style={{ borderColor: 'var(--border)' }}>
        <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>System</span>
        <StatusDot status="live" />
      </div>

      <div className="p-5 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-4">
          <svg viewBox="0 0 64 64" className="w-16 h-16 -rotate-90 shrink-0">
            <circle cx="32" cy="32" r="26" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
            <circle
              cx="32" cy="32" r="26" fill="none" stroke="var(--primary)" strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={`${0.5 * 2 * Math.PI * 26} ${2 * Math.PI * 26}`}
              style={{ transition: 'stroke-dasharray 600ms var(--ease)' }}
            />
          </svg>
          <div>
            <div className="serif text-3xl font-medium leading-none">50<span style={{ color: 'var(--fg-subtle)' }} className="text-xl">%</span></div>
            <div className="text-[10px] uppercase tracking-[0.16em] mt-1.5" style={{ color: 'var(--fg-muted)' }}>santé</div>
          </div>
        </div>
        <dl className="mt-5 space-y-2.5 text-[13px]">
          <div className="flex justify-between"><dt style={{ color: 'var(--fg-muted)' }}>Agents OK</dt><dd className="mono">4 / 8</dd></div>
          <div className="flex justify-between"><dt style={{ color: 'var(--fg-muted)' }}>WebSocket</dt><dd className="mono" style={{ color: 'var(--success)' }}>live</dd></div>
          <div className="flex justify-between"><dt style={{ color: 'var(--fg-muted)' }}>Keychain</dt><dd className="mono">actif</dd></div>
        </dl>
      </div>

      <div className="p-5 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>Activity</span>
          <span className="mono text-[11px]" style={{ color: 'var(--fg-subtle)' }}>0</span>
        </div>
        <p className="text-[13px] italic leading-relaxed" style={{ color: 'var(--fg-subtle)' }}>Aucune activité — démarre une conversation.</p>
      </div>

      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>Usage 7j</span>
          <span className="serif text-base">$3.66</span>
        </div>
        <div className="flex items-end gap-1.5 h-14">
          {[0.3, 0.5, 0.4, 0.7, 0.6, 0.85, 1].map((h, i) => (
            <div
              key={i}
              className="flex-1 rounded-sm"
              style={{
                background: i === 6 ? 'var(--primary)' : 'var(--surface-3)',
                height: `${h * 100}%`,
                transition: 'height 600ms var(--ease)',
                transitionDelay: `${i * 40}ms`,
              }}
            />
          ))}
        </div>
        <div className="flex justify-between mt-2 mono text-[10px]" style={{ color: 'var(--fg-subtle)' }}>
          {['-6','-5','-4','-3','-2','-1','auj.'].map(d => <span key={d}>{d}</span>)}
        </div>
      </div>
    </div>
  );

  // ─── Composer (refonte claude.ai-style) ────────────────────────────
  const Composer = () => (
    <div
      className="fixed left-0 right-0 z-20 lg:left-[260px]"
      style={{
        bottom: 'calc(env(safe-area-inset-bottom) + 56px)',
        background: 'linear-gradient(to top, var(--bg) 0%, var(--bg) 70%, transparent 100%)',
      }}
    >
      <div className="md:hidden flex items-center gap-2.5 px-4 py-1 overflow-x-auto scrollbar-thin mask-fade-r"
        style={{ scrollSnapType: 'x proximity' }}>
        {agents.slice(0, 6).map(a => (
          <div
            key={a.id}
            className="shrink-0 flex items-center gap-1.5 mono text-[10px] py-1.5 uppercase tracking-wider"
            style={{ color: 'var(--fg-muted)', scrollSnapAlign: 'start' }}
          >
            <StatusDot status={a.status} />
            <span>{a.id}</span>
            <span style={{ color: 'var(--fg-subtle)' }}>{a.cost}</span>
          </div>
        ))}
      </div>

      <div className="max-w-3xl mx-auto px-3 md:px-8 pb-3 md:pb-4 pt-2">
        <div
          className="composer-shell rounded-2xl border overflow-hidden"
          style={{ background: 'var(--surface)', borderColor: 'var(--border-strong)' }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={composer}
            onChange={e => setComposer(e.target.value)}
            placeholder="Écris au conseil…"
            className="w-full bg-transparent resize-none outline-none text-[15px] leading-[1.55] px-4 pt-3.5 pb-2 max-h-[200px]"
            style={{ color: 'var(--fg)' }}
          />
          <div className="flex items-center justify-between px-2 pb-2 pt-1 gap-2">
            <div className="flex items-center gap-1">
              <button
                className="h-8 w-8 grid place-items-center rounded-lg ring-primary lift"
                style={{ color: 'var(--fg-muted)' }}
                aria-label="Joindre"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <button
                className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg ring-primary lift text-[12px]"
                style={{ color: 'var(--fg-muted)' }}
                aria-label="Choisir le modèle"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="font-medium">{composerModel}</span>
                <ChevronRight className="w-3 h-3 rotate-90" />
              </button>
              <span className="hidden sm:inline text-[11px] mx-1" style={{ color: 'var(--fg-subtle)' }}>·</span>
              <span className="hidden sm:inline text-[11px]" style={{ color: 'var(--fg-subtle)' }}>
                {[...selected].length} participants · mode <span style={{ color: 'var(--fg-muted)' }}>{mode.toLowerCase()}</span>
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                className="h-8 w-8 grid place-items-center rounded-lg ring-primary lift"
                style={{ color: 'var(--fg-muted)' }}
                aria-label="Dicter"
              >
                <Mic className="w-4 h-4" />
              </button>
              <button
                disabled={!composer.trim()}
                className="send-btn h-9 w-9 grid place-items-center rounded-full ring-primary"
                style={{
                  background: composer.trim() ? 'var(--primary)' : 'var(--surface-3)',
                  color: composer.trim() ? 'var(--primary-fg)' : 'var(--fg-subtle)',
                  transition: 'background 180ms var(--ease)',
                }}
                aria-label="Envoyer"
              >
                <ArrowUp className="w-4 h-4 arrow" strokeWidth={2.4} />
              </button>
            </div>
          </div>
        </div>

        <div className="hidden md:flex items-center justify-between mt-2 px-1 text-[11px]" style={{ color: 'var(--fg-subtle)' }}>
          <span className="mono">budget jour <span style={{ color: 'var(--fg-muted)' }}>$0.000 / $5.00</span></span>
          <span><kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: 'var(--border)' }}>↵</kbd> envoyer · <kbd className="mono px-1 py-0.5 rounded border" style={{ borderColor: 'var(--border)' }}>⇧↵</kbd> nouvelle ligne</span>
        </div>
      </div>
    </div>
  );

  // ─── Main ─────────────────────────────────────────────────────────
  return (
    <div className={`boby-root ${mounted ? 'mounted' : ''}`}>
      <style>{css}</style>

      <Header />

      <div className="flex">
        <aside
          className="hidden lg:flex w-[260px] shrink-0 border-r flex-col"
          style={{ borderColor: 'var(--border)', height: 'calc(100vh - 56px)', position: 'sticky', top: 56 }}
        >
          <ConversationsList />
        </aside>

        <main className="flex-1 min-w-0 pb-[calc(env(safe-area-inset-bottom)+220px)] md:pb-[200px]">
          <div className="max-w-3xl mx-auto px-4 md:px-10 py-6 md:py-12">

            <div className="flex items-center justify-between gap-3 pb-5 mb-7 md:mb-10 border-b stagger d1" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-2 min-w-0 text-[13px]" style={{ color: 'var(--fg-muted)' }}>
                <Folder className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Contexte projet : <em className="italic">aucun</em></span>
              </div>
              <button
                className="shrink-0 text-[12px] md:text-[13px] px-3 h-8 rounded-md border ring-primary lift"
                style={{ borderColor: 'var(--border)', color: 'var(--fg)' }}
              >
                définir un dossier
              </button>
            </div>

            <div className="mb-8 md:mb-14 stagger d2">
              <h1 className="serif text-[44px] md:text-7xl font-medium leading-[1.02] tracking-[-0.02em]">
                boby<span style={{ color: 'var(--fg-subtle)' }} className="italic font-normal">.</span>
              </h1>
              <p className="serif italic text-lg md:text-2xl mt-2 md:mt-3" style={{ color: 'var(--fg-muted)' }}>
                centre de commande
              </p>
              <p className="mt-5 md:mt-7 text-[15px] md:text-[17px] leading-[1.55] max-w-xl" style={{ color: 'var(--fg-muted)' }}>
                Pilote tes agents depuis un seul cockpit. Active des participants, choisis un mode, lance le débat.
              </p>
            </div>

            <section className="mb-9 md:mb-12 stagger d3">
              <div className="flex items-end justify-between mb-4">
                <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>Mode de session</h2>
                <p className="hidden md:block text-[11px] italic serif" style={{ color: 'var(--fg-subtle)' }}>Change à tout moment, même en cours.</p>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 md:gap-3">
                {modes.map(m => {
                  const Icon = m.icon;
                  const active = mode === m.id;
                  return (
                    <button
                      key={m.id}
                      onClick={() => setMode(m.id)}
                      className={`text-left p-3.5 md:p-5 rounded-xl border ring-primary lift ${active ? 'mode-active' : ''}`}
                      style={{
                        background: active ? 'var(--surface)' : 'transparent',
                        borderColor: active ? 'var(--primary)' : 'var(--border)',
                      }}
                    >
                      <Icon className="w-4 h-4 mb-3" style={{ color: active ? 'var(--primary)' : 'var(--fg-muted)' }} />
                      <div className="serif text-base md:text-lg font-medium leading-tight">{m.id}</div>
                      <p className="mt-1.5 text-[11px] md:text-[12px] leading-[1.45]" style={{ color: 'var(--fg-muted)' }}>{m.desc}</p>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="mb-8 stagger d4">
              <div className="flex items-end justify-between mb-4">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>Agents disponibles</h2>
                  <span className="mono text-[10px] px-2 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--fg-subtle)' }}>
                    {[...selected].length}/8
                  </span>
                </div>
                <button className="text-[12px] underline-offset-4 hover:underline" style={{ color: 'var(--primary)' }}>
                  tout sélectionner
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 md:gap-3">
                {agents.slice(0, 6).map(a => {
                  const active = selected.has(a.id);
                  return (
                    <button
                      key={a.id}
                      onClick={() => toggleAgent(a.id)}
                      className="text-left p-4 rounded-xl border ring-primary lift"
                      style={{
                        background: active ? 'var(--surface)' : 'transparent',
                        borderColor: active ? 'var(--primary)' : 'var(--border)',
                        opacity: a.status === 'error' ? 0.7 : 1,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2 mb-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-8 h-8 rounded-lg grid place-items-center shrink-0 mono text-[11px] font-semibold"
                            style={{ background: 'var(--surface-2)', color: 'var(--fg)' }}
                          >
                            {a.id.slice(0, 2).toUpperCase()}
                          </div>
                          <div className="serif text-[15px] font-medium truncate">{a.id}</div>
                        </div>
                        <span
                          className="shrink-0 inline-flex items-center gap-1 text-[9px] uppercase tracking-[0.14em] mono px-1.5 py-0.5 rounded"
                          style={{
                            color: a.status === 'live' ? 'var(--success)' : a.status === 'error' ? 'var(--danger)' : 'var(--idle)',
                            background: 'var(--surface-2)',
                          }}
                        >
                          <StatusDot status={a.status} />
                          {a.status === 'live' ? 'live' : a.status === 'error' ? 'err' : 'idle'}
                        </span>
                      </div>
                      <p className="text-[12px] leading-[1.4] mb-3" style={{ color: 'var(--fg-muted)' }}>{a.role}</p>
                      <div className="mono text-[10px] truncate mb-3" style={{ color: 'var(--fg-subtle)' }}>{a.cli}</div>
                      <div className="pt-3 border-t flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
                        <div>
                          <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>coût</div>
                          <div className="mono text-[11px]">{a.cost}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>tier</div>
                          <div className="mono text-[11px]">{a.tier}</div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="mb-4 stagger d5">
              <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3" style={{ color: 'var(--fg-muted)' }}>Mentions</h2>
              <div className="flex gap-2 overflow-x-auto scrollbar-thin mask-fade-r pb-2 -mx-4 px-4 md:mx-0 md:px-0" style={{ scrollSnapType: 'x proximity' }}>
                <Pill active>Tous</Pill>
                {agents.map(a => (
                  <Pill key={a.id} status={a.status} active={selected.has(a.id)} onClick={() => toggleAgent(a.id)}>
                    {a.id}
                  </Pill>
                ))}
              </div>
            </section>
          </div>
        </main>

        <aside
          className="hidden md:flex w-[300px] xl:w-[340px] shrink-0 border-l flex-col"
          style={{ borderColor: 'var(--border)', height: 'calc(100vh - 56px)', position: 'sticky', top: 56 }}
        >
          <SystemPanel />
        </aside>
      </div>

      <Composer />

      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t flex"
        style={{
          background: 'color-mix(in oklch, var(--bg) 96%, transparent)',
          backdropFilter: 'blur(10px)',
          borderColor: 'var(--border)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        {[
          { id: 'conversations', icon: Inbox,    label: 'Conv.' },
          { id: 'cockpit',       icon: Compass,  label: 'Cockpit' },
          { id: 'activity',      icon: Activity, label: 'Activité' },
          { id: 'settings',      icon: Cog,      label: 'Réglages' },
        ].map(t => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id);
                if (t.id === 'conversations') setConvDrawerOpen(true);
                if (t.id === 'activity') setDrawerOpen(true);
              }}
              className={`flex-1 relative flex flex-col items-center justify-center gap-1 h-14 ring-primary ${active ? 'tab-active' : ''}`}
              style={{ color: active ? 'var(--primary)' : 'var(--fg-muted)' }}
            >
              <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.6} />
              <span className="text-[10px] font-medium">{t.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Drawer Conversations */}
      <div className={`lg:hidden fixed inset-0 z-40 ${convDrawerOpen ? '' : 'pointer-events-none'}`}>
        <div className={`absolute inset-0 scrim ${convDrawerOpen ? 'open' : ''}`} onClick={() => setConvDrawerOpen(false)} />
        <aside className={`absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] drawer-l ${convDrawerOpen ? 'open' : ''} flex flex-col`} style={{ background: 'var(--bg)' }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: 'var(--border)' }}>
            <span className="serif text-base font-semibold">Conversations</span>
            <button onClick={() => setConvDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><ConversationsList /></div>
        </aside>
      </div>

      {/* Drawer System */}
      <div className={`md:hidden fixed inset-0 z-40 ${drawerOpen ? '' : 'pointer-events-none'}`}>
        <div className={`absolute inset-0 scrim ${drawerOpen ? 'open' : ''}`} onClick={() => setDrawerOpen(false)} />
        <aside className={`absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] drawer-r ${drawerOpen ? 'open' : ''} flex flex-col`} style={{ background: 'var(--bg)' }}>
          <div className="flex items-center justify-between px-4 h-14 border-b" style={{ borderColor: 'var(--border)' }}>
            <span className="serif text-base font-semibold">System</span>
            <button onClick={() => setDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto"><SystemPanel /></div>
        </aside>
      </div>
    </div>
  );
}
