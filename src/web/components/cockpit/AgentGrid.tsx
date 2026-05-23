// AgentGrid — sélecteur des participants IA.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).
// La maquette affiche `agents.slice(0, 6)` — 6 cards visibles, pas 8.

import type React from "react";
import { type AgentStatus, StatusDot } from "./StatusDot.tsx";

interface Agent {
  id: string;
  role: string;
  status: AgentStatus;
  cost: string;
  tier: string;
}

export const agents: ReadonlyArray<Agent> = [
  { id: "Claude",     role: "Raisonnement & écriture longue", status: "live",  cost: "$0.000", tier: "stable" },
  { id: "Codex",      role: "Code & refactor",                status: "live",  cost: "$0.000", tier: "stable" },
  { id: "Gemini",     role: "Multimodal & search ancré",      status: "live",  cost: "$0.000", tier: "stable" },
  { id: "Kimi",       role: "Contexte ultra-long",            status: "error", cost: "$0.000", tier: "erreur" },
  { id: "Ollama",     role: "Local · llama3.2",               status: "error", cost: "$0.000", tier: "erreur" },
  { id: "DeepSeek",   role: "Local · math & code",            status: "error", cost: "$0.000", tier: "erreur" },
  { id: "Perplexity", role: "Recherche temps réel",           status: "idle",  cost: "$0.000", tier: "stable" },
  { id: "Mock",       role: "Test sans coût",                 status: "live",  cost: "$0.000", tier: "stable" },
];

interface AgentGridProps {
  selected: Set<string>;
  onToggle: (id: string) => void;
}

export function AgentGrid({ selected, onToggle }: AgentGridProps): React.ReactElement {
  return (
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
              onClick={() => onToggle(a.id)}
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
  );
}
