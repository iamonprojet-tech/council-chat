import type { ConnectorInfo } from "../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  costsByAgent: Record<string, number>;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
}

function statusOf(c: ConnectorInfo): {
  cls: string;
  label: string;
} {
  if (!c.enabled) return { cls: "offline", label: "offline" };
  if (c.health?.cooldownUntil && c.health.cooldownUntil > Date.now()) {
    return { cls: "cooldown", label: "cooldown" };
  }
  if (c.health && !c.health.ok) return { cls: "error", label: "erreur" };
  return { cls: "live", label: "live" };
}

export function AgentBar({
  connectors,
  selected,
  costsByAgent,
  onToggle,
  onSelectAll,
}: Props): React.ReactElement {
  const allOn =
    connectors.length > 0 && connectors.every((c) => selected.includes(c.id));

  return (
    <div className="cc-agentbar" role="group" aria-label="Sélection des agents IA">
      <button
        className={`cc-agentbar__all ${allOn ? "cc-agentbar__all--on" : ""}`}
        onClick={onSelectAll}
        title="Tous les agents"
        aria-label={allOn ? "Désélectionner tous les agents" : "Sélectionner tous les agents"}
        aria-pressed={allOn}
      >
        @Tous
      </button>
      <div className="cc-agentbar__list">
        {connectors.map((c) => {
          const isSel = selected.includes(c.id);
          const st = statusOf(c);
          const cost = costsByAgent[c.id] ?? 0;
          return (
            <button
              key={c.id}
              className={`cc-agentbar__agent ${isSel ? "cc-agentbar__agent--sel" : ""}`}
              onClick={() => onToggle(c.id)}
              data-ai={c.id}
              title={c.health?.detail ?? c.displayName}
              aria-label={`${c.displayName} (${st.label})`}
              aria-pressed={isSel}
            >
              <span
                className={`cc-agentbar__dot cc-agentbar__dot--${st.cls}`}
              />
              <span className="cc-agentbar__name">{c.displayName}</span>
              <span className="cc-agentbar__cost">
                ${cost.toFixed(3)}
              </span>
              <span className="cc-agentbar__status">{st.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
