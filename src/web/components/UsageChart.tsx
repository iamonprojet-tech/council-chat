import { formatEstimatedUsd } from "../lib/pricing.ts";

interface Props {
  costs: number[] | null;
  budget: number;
  label?: string;
  error?: string | null;
}

export function UsageChart({
  costs,
  budget,
  label = "Usage estimé 7j",
  error = null,
}: Props): React.ReactElement {
  const safeCosts = costs ?? [];
  const max = Math.max(...safeCosts, budget, 0.1);
  const width = 100;
  const height = 56;
  const barWidth = width / Math.max(safeCosts.length, 1);
  const gap = 2;

  const labels = ["−6", "−5", "−4", "−3", "−2", "−1", "auj."];

  return (
    <div className="cc-card cc-card--usage">
      <div className="cc-card__header">
        <span className="cc-card__title">{label}</span>
        <span className="cc-card__count" title={error ?? undefined}>
          {costs === null
            ? error ? "Indisponible" : "Chargement…"
            : formatEstimatedUsd(safeCosts.reduce((a, b) => a + b, 0))}
        </span>
      </div>
      <svg
        className="cc-usage__chart"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
      >
        {/* Budget line */}
        <line
          x1="0"
          y1={height - (budget / max) * height}
          x2={width}
          y2={height - (budget / max) * height}
          stroke="rgba(248, 113, 113, 0.35)"
          strokeWidth="0.5"
          strokeDasharray="2 2"
        />
        {safeCosts.map((c, i) => {
          const h = (c / max) * height;
          const x = i * barWidth + gap / 2;
          const isToday = i === safeCosts.length - 1;
          const isOver = c >= budget;
          return (
            <rect
              key={i}
              x={x}
              y={height - h}
              width={barWidth - gap}
              height={h}
              rx="1"
              fill={
                isOver
                  ? "rgba(248, 113, 113, 0.7)"
                  : isToday
                    ? "var(--accent)"
                    : "rgba(129, 140, 248, 0.45)"
              }
            />
          );
        })}
      </svg>
      <div className="cc-usage__labels">
        {labels.map((l, i) => (
          <span key={i} className="cc-usage__label">
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}
