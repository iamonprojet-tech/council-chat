// StatusDot — point de statut partagé.
//
// Source de vérité visuelle : docs/boby_claude_theme_v3.jsx (étape 11 — rewrite littéral).

import type React from "react";

export type AgentStatus = "live" | "error" | "idle";

interface StatusDotProps {
  status: AgentStatus;
}

export function StatusDot({ status }: StatusDotProps): React.ReactElement {
  const color = status === "live" ? "var(--success)" : status === "error" ? "var(--danger)" : "var(--idle)";
  return (
    <span
      className={`inline-block w-1.5 h-1.5 rounded-full ${status === "live" ? "pulse-dot" : ""}`}
      style={{ background: color }}
    />
  );
}
