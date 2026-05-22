// AgentGrid — sélecteur des participants IA (étape 6).
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx.
//
// 8 agents en grille responsive : 1 col mobile → 2 cols sm → 3 cols lg.
// État de sélection contrôlé par le parent (props selected + onToggle).

import type React from "react";
import { type AgentStatus, StatusDot } from "./StatusDot.tsx";

type AgentTier = "stable" | "erreur";

interface Agent {
  id: string;
  role: string;
  status: AgentStatus;
  cost: string;
  tier: AgentTier;
}

// TODO: brancher au store agents quand le wiring metier sera fait.
// Exporté pour permettre à CockpitComposer (mentions pills) de réutiliser
// la même source de vérité (id + status), sans dupliquer la table.
export const agents: ReadonlyArray<Agent> = [
  { id: "Claude", role: "Raisonnement & écriture longue", status: "live", cost: "$0.000", tier: "stable" },
  { id: "Codex", role: "Code & refactor", status: "live", cost: "$0.000", tier: "stable" },
  { id: "Gemini", role: "Multimodal & search ancré", status: "live", cost: "$0.000", tier: "stable" },
  { id: "Kimi", role: "Contexte ultra-long", status: "error", cost: "$0.000", tier: "erreur" },
  { id: "Ollama", role: "Local · llama3.2", status: "error", cost: "$0.000", tier: "erreur" },
  { id: "DeepSeek", role: "Local · math & code", status: "error", cost: "$0.000", tier: "erreur" },
  { id: "Perplexity", role: "Recherche temps réel", status: "idle", cost: "$0.000", tier: "stable" },
  { id: "Mock", role: "Test sans coût", status: "live", cost: "$0.000", tier: "stable" },
];

const STATUS_LABEL: Record<AgentStatus, string> = {
  live: "live",
  error: "err",
  idle: "idle",
};

const STATUS_COLOR: Record<AgentStatus, string> = {
  live: "var(--success)",
  error: "var(--danger)",
  idle: "var(--idle)",
};

interface AgentGridProps {
  selected: Set<string>;
  onToggle: (id: string) => void;
}

export function AgentGrid({
  selected,
  onToggle,
}: AgentGridProps): React.ReactElement {
  return (
    <section className="stagger d4">
      {/* ─── Header de section ────────────────────────────────────── */}
      <div className="flex items-end justify-between mb-3.5">
        <div className="flex items-baseline gap-2.5">
          <h2
            className="text-[10px] uppercase tracking-[0.16em] font-medium"
            style={{ color: "var(--fg-muted)" }}
          >
            Agents
          </h2>
          <span
            className="mono text-[10px] px-1.5 py-0.5 rounded"
            style={{
              background: "var(--surface-2)",
              color: "var(--fg-muted)",
            }}
          >
            {selected.size}/8
          </span>
        </div>
        <button
          type="button"
          className="text-[12px] underline-offset-4 hover:underline"
          style={{ color: "var(--primary)" }}
        >
          tout sélectionner
        </button>
      </div>

      {/* ─── Grille ──────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 md:gap-3">
        {agents.map((a) => {
          const isSelected = selected.has(a.id);
          return (
            <button
              key={a.id}
              type="button"
              onClick={() => onToggle(a.id)}
              className="text-left p-3.5 md:p-4 rounded-xl border ring-primary lift"
              style={{
                background: isSelected ? "var(--surface)" : "transparent",
                borderColor: isSelected ? "var(--primary)" : "var(--border)",
                opacity: a.status === "error" ? 0.7 : 1,
              }}
            >
              {/* Header card */}
              <div className="flex items-start justify-between gap-2 mb-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="w-8 h-8 rounded-lg grid place-items-center shrink-0 mono text-[11px] font-semibold"
                    style={{
                      background: "var(--surface-2)",
                      color: "var(--fg)",
                    }}
                  >
                    {a.id.slice(0, 2).toUpperCase()}
                  </div>
                  <div
                    className="serif text-[15px] font-medium truncate"
                    style={{ color: "var(--fg)" }}
                  >
                    {a.id}
                  </div>
                </div>
                <span
                  className="shrink-0 inline-flex items-center gap-1 text-[9px] uppercase tracking-[0.14em] mono px-1.5 py-0.5 rounded"
                  style={{
                    background: "var(--surface-2)",
                    color: STATUS_COLOR[a.status],
                  }}
                >
                  <StatusDot status={a.status} />
                  {STATUS_LABEL[a.status]}
                </span>
              </div>

              {/* Description */}
              <p
                className="text-[12px] leading-[1.4] mb-2.5"
                style={{ color: "var(--fg-muted)" }}
              >
                {a.role}
              </p>

              {/* Footer */}
              <div
                className="pt-2.5 border-t flex items-center justify-between"
                style={{ borderColor: "var(--border)" }}
              >
                <span
                  className="mono text-[11px]"
                  style={{ color: "var(--fg-muted)" }}
                >
                  {a.cost}
                </span>
                <span
                  className="text-[10px] uppercase tracking-[0.14em] mono"
                  style={{ color: "var(--fg-subtle)" }}
                >
                  {a.tier}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
