import type { ConnectorInfo, Mode } from "../lib/types.ts";
import { AILogo } from "./AILogo.tsx";
import {
  MessageSquare,
  Users,
  Scale,
  RefreshCcw,
  Plus,
  Sparkles,
  ChevronRight,
} from "lucide-react";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  costsByAgent: Record<string, number>;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSwitchMode: (m: Mode) => void;
  onCommand: (cmd: string, args?: string) => void;
}

const AGENT_TAGLINE: Record<string, string> = {
  claude: "Raisonnement & écriture longue",
  codex: "Code & refactor",
  gemini: "Multimodal & search ancré",
  kimi: "Long contexte chinois/EN",
  ollama: "Local — privé, gratuit",
  deepseek: "Code & maths",
  perplexity: "Web search ancré",
  mock: "Stub local sans coût",
};

function StatusDot({ status }: { status: "live" | "error" | "idle" }): React.ReactElement {
  const color =
    status === "live"
      ? "var(--success)"
      : status === "error"
        ? "var(--danger)"
        : "var(--idle)";
  return (
    <span
      className={`inline-block w-1.5 h-1.5 rounded-full ${status === "live" ? "pulse-dot" : ""}`}
      style={{ background: color }}
    />
  );
}

interface PillProps {
  active: boolean;
  children: React.ReactNode;
  onClick?: () => void;
  status?: "live" | "error" | "idle";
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

export function CommandCenter({
  connectors,
  selected,
  mode,
  costsByAgent,
  onToggle,
  onSelectAll,
  onSwitchMode,
  onCommand,
}: Props): React.ReactElement {
  const allOn =
    connectors.length > 0 && connectors.every((c) => selected.includes(c.id));

  const modes = [
    { id: "direct" as const,     icon: MessageSquare, label: "Direct",     desc: "Dialogue 1-to-1 avec l'IA de ton choix" },
    { id: "group" as const,      icon: Users,         label: "Groupe",     desc: "Chaque IA répond une fois à ton prompt" },
    { id: "debate" as const,     icon: Scale,         label: "Débat",      desc: "3 rounds contradictoires + synthèse" },
    { id: "discussion" as const, icon: RefreshCcw,    label: "Discussion", desc: "Les IA dialoguent entre elles en boucle" },
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-10 py-6 md:py-12">
      {/* Title block */}
      <div className="mb-8 md:mb-14 stagger d2">
        <h1 className="serif text-[44px] md:text-7xl font-medium leading-[1.02] tracking-[-0.02em]">
          boby<span style={{ color: "var(--fg-subtle)" }} className="italic font-normal">.</span>
        </h1>
        <p className="serif italic text-lg md:text-2xl mt-2 md:mt-3" style={{ color: "var(--fg-muted)" }}>
          command center
        </p>
        <p className="mt-5 md:mt-7 text-[15px] md:text-[17px] leading-[1.55] max-w-xl" style={{ color: "var(--fg-muted)" }}>
          Pilote tes agents depuis un seul cockpit. Active des participants, choisis un mode, lance le débat.
        </p>
      </div>

      {/* Mode selection block */}
      <section className="mb-9 md:mb-12 stagger d3">
        <div className="flex items-end justify-between mb-4">
          <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>
            Mode de session
          </h2>
          <p className="hidden md:block text-[11px] italic serif" style={{ color: "var(--fg-subtle)" }}>
            Change à tout moment, même en cours.
          </p>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 md:gap-3">
          {modes.map((m) => {
            const Icon = m.icon;
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                onClick={() => onSwitchMode(m.id)}
                className={`text-left p-3.5 md:p-5 rounded-xl border ring-primary lift ${active ? "mode-active" : ""}`}
                style={{
                  background: active ? "var(--surface)" : "transparent",
                  borderColor: active ? "var(--primary)" : "var(--border)",
                }}
              >
                <Icon className="w-4 h-4 mb-3" style={{ color: active ? "var(--primary)" : "var(--fg-muted)" }} />
                <div className="serif text-base md:text-lg font-medium leading-tight">{m.label}</div>
                <p className="mt-1.5 text-[11px] md:text-[12px] leading-[1.45]" style={{ color: "var(--fg-muted)" }}>
                  {m.desc}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Agents selection block */}
      <section className="mb-8 stagger d4">
        <div className="flex items-end justify-between mb-4">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: "var(--fg-muted)" }}>
              Agents disponibles
            </h2>
            {connectors.length > 0 && (
              <span className="mono text-[10px] px-2 py-0.5 rounded border" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>
                {selected.length}/{connectors.length}
              </span>
            )}
          </div>
          <button
            onClick={onSelectAll}
            className="text-[12px] underline-offset-4 hover:underline"
            style={{ color: "var(--primary)" }}
          >
            {allOn ? "tout désélectionner" : "tout sélectionner"}
          </button>
        </div>

        {connectors.length === 0 ? (
          <div className="p-4 rounded-xl border text-center text-sm" style={{ borderColor: "var(--border)", color: "var(--fg-subtle)" }}>
            Aucun connecteur chargé
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 md:gap-3">
            {connectors.map((c) => {
              const active = selected.includes(c.id);
              const ok = c.health?.ok ?? true;
              const cooldown = c.health?.cooldownUntil && c.health.cooldownUntil > Date.now();
              const statusDot = !c.enabled
                ? ("error" as const)
                : cooldown
                  ? ("idle" as const)
                  : !ok
                    ? ("error" as const)
                    : ("live" as const);
              const statusText = !c.enabled
                ? "off"
                : cooldown
                  ? "wait"
                  : !ok
                    ? "err"
                    : "live";
              const cost = costsByAgent[c.id] ?? 0;

              return (
                <button
                  key={c.id}
                  onClick={() => onToggle(c.id)}
                  className="text-left p-4 rounded-xl border ring-primary lift"
                  style={{
                    background: active ? "var(--surface)" : "transparent",
                    borderColor: active ? "var(--primary)" : "var(--border)",
                    opacity: !c.enabled ? 0.7 : 1,
                  }}
                >
                  <div className="flex items-start justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 rounded-lg grid place-items-center shrink-0 mono text-[11px] font-semibold"
                        style={{ background: "var(--surface-2)", color: "var(--fg)" }}
                      >
                        <AILogo id={c.id} size={18} />
                      </div>
                      <div className="serif text-[15px] font-medium truncate">{c.displayName}</div>
                    </div>
                    <span
                      className="shrink-0 inline-flex items-center gap-1 text-[9px] uppercase tracking-[0.14em] mono px-1.5 py-0.5 rounded"
                      style={{
                        color:
                          statusDot === "live"
                            ? "var(--success)"
                            : statusDot === "error"
                              ? "var(--danger)"
                              : "var(--idle)",
                        background: "var(--surface-2)",
                      }}
                    >
                      <StatusDot status={statusDot} />
                      {statusText}
                    </span>
                  </div>
                  <p className="text-[12px] leading-[1.4] mb-3" style={{ color: "var(--fg-muted)" }}>
                    {AGENT_TAGLINE[c.id] ?? "Connecteur"}
                  </p>
                  <div className="mono text-[10px] truncate mb-3" style={{ color: "var(--fg-subtle)" }}>
                    {c.health?.detail || "Service prêt"}
                  </div>
                  <div className="pt-3 border-t flex items-center justify-between" style={{ borderColor: "var(--border)" }}>
                    <div>
                      <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>
                        coût
                      </div>
                      <div className="mono text-[11px]">${cost.toFixed(3)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: "var(--fg-subtle)" }}>
                        tier
                      </div>
                      <div className="mono text-[11px]">
                        {c.tier === 0 ? "mock" : c.tier === 1 ? "stable" : "exp"}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Mentions block */}
      <section className="mb-8 stagger d5">
        <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3" style={{ color: "var(--fg-muted)" }}>
          Mentions rapide
        </h2>
        <div
          className="flex gap-2 overflow-x-auto scrollbar-thin mask-fade-r pb-2 -mx-4 px-4 md:mx-0 md:px-0"
          style={{ scrollSnapType: "x proximity" }}
        >
          <Pill active={allOn} onClick={onSelectAll}>
            Tous
          </Pill>
          {connectors.map((c) => {
            const active = selected.includes(c.id);
            const ok = c.health?.ok ?? true;
            const cooldown = c.health?.cooldownUntil && c.health.cooldownUntil > Date.now();
            const statusDot = !c.enabled
              ? ("error" as const)
              : cooldown
                ? ("idle" as const)
                : !ok
                  ? ("error" as const)
                  : ("live" as const);
            return (
              <Pill key={c.id} status={statusDot} active={active} onClick={() => onToggle(c.id)}>
                {c.id}
              </Pill>
            );
          })}
        </div>
      </section>

      {/* Quick actions block */}
      <section className="mb-4 stagger d6">
        <h2 className="text-[10px] uppercase tracking-[0.16em] font-medium mb-3" style={{ color: "var(--fg-muted)" }}>
          Actions rapides
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <button
            onClick={() => onCommand("wo")}
            className="flex items-center justify-center gap-2 p-3 rounded-lg border text-xs font-medium ring-primary lift"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--fg)" }}
          >
            📋 Work Order
          </button>
          <button
            onClick={() => onCommand("clear")}
            className="flex items-center justify-center gap-2 p-3 rounded-lg border text-xs font-medium ring-primary lift"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--fg)" }}
          >
            🧹 Nouveau Chat
          </button>
          <button
            onClick={() => onCommand("verify")}
            className="flex items-center justify-center gap-2 p-3 rounded-lg border text-xs font-medium ring-primary lift"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--fg)" }}
          >
            🧪 Auto-vérif
          </button>
          <button
            onClick={() => onCommand("cost")}
            className="flex items-center justify-center gap-2 p-3 rounded-lg border text-xs font-medium ring-primary lift"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--fg)" }}
          >
            💰 Estimer coût
          </button>
        </div>
      </section>
    </div>
  );
}

