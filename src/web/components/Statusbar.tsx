import type { ConnectorInfo } from "../lib/types.ts";
import { formatEstimatedUsd } from "../lib/pricing.ts";

interface Props {
  connectors: ConnectorInfo[];
  selected: string[];
  sessionCost: number;
  dailyCost: number | null;
  dailyBudget: number;
  historicalCosts: number[] | null;
  usageError?: string | null;
  wsConnected: boolean;
  onSetBudget: () => void;
}

export function Statusbar({
  connectors,
  selected,
  sessionCost,
  dailyCost,
  dailyBudget,
  historicalCosts,
  usageError = null,
  wsConnected,
  onSetBudget,
}: Props): React.ReactElement {
  // Défense locale en plus du parseur HTTP : un coût invalide ne doit pas
  // produire un SVG silencieusement cassé.
  const safeCosts = (historicalCosts ?? []).map((c) =>
    typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : 0,
  );
  const max = Math.max(...safeCosts, 0.1);
  const sparklinePoints = safeCosts
    .map((c, i) => {
      const x = (i / (safeCosts.length - 1 || 1)) * 70;
      const y = 16 - (c / max) * 14;
      return `${x},${y}`;
    })
    .join(" ");

  const budgetRatio = dailyCost === null ? 0 : dailyBudget > 0 ? Math.min(1, dailyCost / dailyBudget) : 0;
  const budgetCls =
    budgetRatio >= 1 ? "over" : budgetRatio >= 0.8 ? "warning" : "ok";

  return (
    <footer className="cc-statusbar">
      <div className="cc-statusbar__section">
        <span className="cc-statusbar__label">APIs</span>
        <div className="cc-statusbar__apis">
          {connectors.map((c) => {
            const isSel = selected.includes(c.id);
            const ok = c.health?.ok ?? true;
            const cooldown =
              c.health?.cooldownUntil && c.health.cooldownUntil > Date.now();
            const cls = !c.enabled
              ? "offline"
              : cooldown
                ? "cooldown"
                : !ok
                  ? "error"
                  : isSel
                    ? "live-sel"
                    : "live";
            return (
              <span
                key={c.id}
                className={`cc-statusbar__api cc-statusbar__api--${cls}`}
                title={`${c.displayName}: ${c.health?.detail ?? "actif"}`}
                data-ai={c.id}
              >
                {c.displayName.slice(0, 3)}
              </span>
            );
          })}
        </div>
      </div>

      <div className="cc-statusbar__divider" />

      <div className="cc-statusbar__section">
        <span className="cc-statusbar__label">Budget jour</span>
        <div className="cc-statusbar__budget">
          <div className="cc-statusbar__budget-bar">
            <div
              className={`cc-statusbar__budget-fill cc-statusbar__budget-fill--${budgetCls}`}
              style={{ width: `${budgetRatio * 100}%` }}
            />
          </div>
          <span className="cc-statusbar__budget-text">
            {dailyCost === null
              ? usageError ? "Indisponible" : "Chargement…"
              : formatEstimatedUsd(dailyCost)} {dailyBudget > 0 ? `/ ${formatEstimatedUsd(dailyBudget)}` : "· sans plafond"}
          </span>
          <button
            type="button"
            className="cc-statusbar__budget-btn"
            onClick={onSetBudget}
            title="Modifier la limite"
            aria-label="Modifier la limite de budget quotidien"
          >
            <span aria-hidden="true">⚙</span>
          </button>
        </div>
      </div>

      <div className="cc-statusbar__divider" />

      <div className="cc-statusbar__section">
        <span className="cc-statusbar__label">Session est.</span>
        <span className="cc-statusbar__value cc-statusbar__value--mono">
          {formatEstimatedUsd(sessionCost)}
        </span>
      </div>

      <div className="cc-statusbar__divider" />

      <div
        className="cc-statusbar__section"
        title={usageError ?? "Estimations persistées des 7 derniers jours UTC"}
      >
        <span className="cc-statusbar__label">7j est.</span>
        <svg className="cc-statusbar__spark" width="70" height="16">
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={sparklinePoints}
          />
        </svg>
      </div>

      <div className="cc-statusbar__divider" />

      <div className="cc-statusbar__section">
        <span className="cc-statusbar__label">WS</span>
        <span
          className={`cc-statusbar__dot cc-statusbar__dot--${wsConnected ? "live" : "offline"}`}
          title={wsConnected ? "WebSocket connecté" : "WebSocket hors-ligne"}
          role="status"
          aria-label={wsConnected ? "WebSocket connecté" : "WebSocket hors-ligne"}
        />
      </div>
    </footer>
  );
}
