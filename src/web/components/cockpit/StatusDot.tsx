// StatusDot — point de statut partagé (étape 6).
//
// Utilisé par SystemPanel (header) et AgentGrid (badge agent). Sortie en
// composant dédié pour éviter la duplication de la logique pulse-dot et de
// la table couleur ↔ statut.

import type React from "react";

export type AgentStatus = "live" | "error" | "idle";

interface StatusDotProps {
  status: AgentStatus;
}

export function StatusDot({ status }: StatusDotProps): React.ReactElement {
  const color =
    status === "live"
      ? "var(--success)"
      : status === "error"
        ? "var(--danger)"
        : "var(--idle)";
  return (
    <span
      className={`inline-block w-1.5 h-1.5 rounded-full${
        status === "live" ? " pulse-dot" : ""
      }`}
      style={{ background: color }}
    />
  );
}
