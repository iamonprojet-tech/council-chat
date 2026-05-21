interface Props {
  costs: number[];
  budget: number;
  label?: string;
}

export function UsageChart({
  costs,
  budget,
  label = "Usage 7j",
}: Props): React.ReactElement {
  const max = Math.max(...costs, budget, 0.1);
  const width = 100;
  const height = 56;
  const barWidth = width / costs.length;
  const gap = 2;

  const labels = ["−6", "−5", "−4", "−3", "−2", "−1", "auj."];

  return (
    <div className="cc-card cc-card--usage">
      <div className="cc-card__header">
        <span className="cc-card__title">{label}</span>
        <span className="cc-card__count">
          ${costs.reduce((a, b) => a + b, 0).toFixed(2)}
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
        {costs.map((c, i) => {
          const h = (c / max) * height;
          const x = i * barWidth + gap / 2;
          const isToday = i === costs.length - 1;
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
