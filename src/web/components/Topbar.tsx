import type { ConnectorInfo, Mode } from "../lib/types.ts";

const MODE_LABEL: Record<Mode, string> = {
  direct: "Direct",
  group: "Groupe",
  debate: "Débat",
  discussion: "Discussion",
};

interface Project {
  id: string;
  name: string;
}

interface Props {
  projectName: string | null;
  mode: Mode;
  connectors: ConnectorInfo[];
  selected: string[];
  tokenCount: number;
  sessionCost: number;
  onOpenSearch: () => void;
}

export function Topbar({
  projectName,
  mode,
  connectors,
  selected,
  tokenCount,
  sessionCost,
  onOpenSearch,
}: Props): React.ReactElement {
  const selectedConnectors = connectors.filter((c) => selected.includes(c.id));

  return (
    <header className="cc-topbar">
      <div className="cc-topbar__brand">
        <span className="cc-topbar__logo">🐶</span>
        <span className="cc-topbar__name">boby</span>
        <span className="cc-topbar__sep">//</span>
        <span className="cc-topbar__project">
          {projectName ?? "Sans projet"}
        </span>
        <span className="cc-topbar__sep">//</span>
        <span className="cc-topbar__mode">{MODE_LABEL[mode]}</span>
      </div>

      <button
        className="cc-topbar__search"
        onClick={onOpenSearch}
        title="Recherche globale (⌘K)"
      >
        <span className="cc-topbar__search-icon">⌕</span>
        <span className="cc-topbar__search-placeholder">
          Rechercher projets, conversations, agents…
        </span>
        <kbd className="cc-topbar__kbd">⌘K</kbd>
      </button>

      <div className="cc-topbar__metrics">
        <div className="cc-topbar__metric" title="Tokens cumulés conversation">
          <span className="cc-topbar__metric-label">TOKENS</span>
          <span className="cc-topbar__metric-value">
            {tokenCount >= 1000
              ? `${(tokenCount / 1000).toFixed(1)}K`
              : tokenCount}
          </span>
        </div>
        <div className="cc-topbar__metric" title="Coût session courante">
          <span className="cc-topbar__metric-label">SESSION</span>
          <span className="cc-topbar__metric-value">
            ${sessionCost.toFixed(3)}
          </span>
        </div>
      </div>

      <div className="cc-topbar__agents">
        {selectedConnectors.slice(0, 6).map((c) => {
          const ok = c.health?.ok ?? true;
          return (
            <span
              key={c.id}
              className={`cc-topbar__agent cc-topbar__agent--${ok ? "ok" : "ko"}`}
              data-ai={c.id}
              title={`${c.displayName} — ${c.health?.detail ?? "actif"}`}
            >
              {c.displayName.slice(0, 1).toUpperCase()}
            </span>
          );
        })}
      </div>
    </header>
  );
}
